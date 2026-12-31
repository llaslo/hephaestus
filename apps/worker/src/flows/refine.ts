import {
  and,
  applyDecision,
  asc,
  claimRun,
  isNull,
  isNotNull,
  openQuestions,
  OPERATIONAL_STOPS,
  eq,
  latestDraft,
  pauseRun,
  projectContext,
  requestLeakCheck,
  schema,
  sql,
  updateRun,
  type ClaimedRun,
  type Db,
  type Persona,
  type ProjectContext,
  type Request,
  type StoryReview,
  type Triage,
} from "@hephaestus/core";
import { explain, type ExplainedStop, type Explainer } from "../explain.js";
import { recoverRun, runStep, whileOwned, type FlowDeps, type StepOutcome } from "../step.js";

export interface RefineDeps extends FlowDeps {
  personas: {
    triage: Persona & { output: "triage" };
    writer: Persona & { output: "story" };
    reviewer: Persona & { output: "story_review" };
    /** Explains a stop to the person. Optional: without it a stop is shown with its fixed wording. */
    explainer?: Explainer;
  };
}

/** Drafts per story. A "revise" is normal editing, so it has its own limit and never escalates the model. */
export const MAX_ROUNDS = 3;

/** What a run must remember between workers. Drafts and reviews are rows; retry counts are in the ledger. */
interface Checkpoint extends Record<string, unknown> {
  errors?: number;
  /** A person's answer can replace triage, so the operation is null then. */
  triage?: Triage & { operationId: string | null };
  /** The answer this run started from, if any. */
  decisionId?: string;
  /** The explanation of the stop this run ended at, once the explainer has given it. */
  explained?: ExplainedStop;
}

/** Why the workflow needs a person, worded for the person who must act. */
const QUESTIONS = {
  vague: "This request does not say clearly enough what should be built. What exactly do you want, and how would someone check that it works?",
  conflict: "This request contains rules that contradict each other. Which one is right?",
  security: "This request would weaken security or expose personal data. Should it be built at all?",
  "out-of-scope": "This does not read as something new to build: it looks like a bug report or a question. Can you reword it as a feature, or should it be handled somewhere else?",
  judgment: "A decision is needed that only you can make before this story can be finished. What should it be?",
  open_questions: "The stories are written, but they needed details the request did not give. Can you fill them in?",
  draft_cap: `${MAX_ROUNDS} attempts at this story each had problems, so the request is probably missing something. Can you add what is missing?`,
  escalation_cap: "The agents could not produce a usable result for this, even after trying a stronger model. Can you reword the request?",
  runtime_failure: "The AI service kept failing, so this work paused. Nothing is wrong with your request. Should it try again?",
  budget: "The next step could go over the spending limit for one piece of work. Should it continue with a fresh limit, or should the request be made smaller?",
  internal_error: "Hephaestus itself kept failing on this. Nothing is wrong with your request. Should it try again?",
} as const;

interface Stop {
  type: keyof typeof QUESTIONS;
  findings: string[];
  operationId: string | null;
  /** The story in question, when there is one. */
  feature?: { index: number; draftId?: string };
}

/** A stop or a wait ends the run from any depth. */
class Halt extends Error {
  constructor(readonly outcome: { kind: "stopped"; stop: Stop } | { kind: "wait"; reason: string }) {
    super(outcome.kind);
  }
}

/** Turn one request into reviewed stories, or stop and ask a person. */
export async function runRefine(deps: RefineDeps, requestId: string): Promise<void> {
  const { db, log } = deps;
  const seenAt = new Date();
  const [first] = await db.select().from(schema.requests).where(eq(schema.requests.id, requestId));
  if (!first || first.status !== "open" || first.workflow !== "refine") return;
  // A person's answer becomes a fresh queued run, which the claim below picks up.
  const applied = await applyDecision(db, requestId, deps.config.HEPH_APPROVAL_KEY, deps.config.HEPH_ALLOWED_GITHUB_USERS);
  if (applied === "refused") {
    log("decision refused: its signature or content is not valid, or its author is not on the allow-list, so the question was asked again", { storyRef: `request:${requestId}` });
    return;
  }
  if (applied === "applied") log("decision applied", { storyRef: `request:${requestId}` });
  // An answer can reword the request, or leave it waiting for its PRD to be approved again.
  const [request] = applied === "applied" ? await db.select().from(schema.requests).where(eq(schema.requests.id, requestId)) : [first];
  if (!request || request.status !== "open") return;
  const run = await claimRun(db, { requestId, workflow: "refine", stage: "triage", seenAt });
  if (!run) return;
  const ref = `request:${requestId}`;
  const checkpoint: Checkpoint = { ...run.checkpoint };

  await whileOwned(
    deps,
    run,
    ref,
    async () => {
      try {
        await refine(deps, request, run, checkpoint, ref);
      } catch (err) {
        if (!(err instanceof Halt)) throw err;
        if (err.outcome.kind === "stopped") return askPerson(deps, request, run, checkpoint, err.outcome.stop);
        log("run paused", { storyRef: ref, reason: err.outcome.reason });
        await pauseRun(db, run, checkpoint);
      }
    },
    (err) =>
      recoverRun<Checkpoint>(deps, run, ref, err, (saved, findings) => askPerson(deps, request, run, saved, { type: "internal_error", findings, operationId: null })),
  );
}

async function refine(deps: RefineDeps, request: Request, run: ClaimedRun, checkpoint: Checkpoint, ref: string): Promise<void> {
  const { db, personas, log } = deps;
  const common = { run, repo: request.repo, storyRef: ref, leakCheck: requestLeakCheck(request, deps.config.HEPH_FINGERPRINT_KEY) };
  // What the project says about its product: background for every agent, and the only sources a story may name.
  const context = await projectContext(db, request.projectId);

  if (!checkpoint.triage) {
    passed(
      await runStep(deps, {
        ...common,
        step: "triage",
        persona: personas.triage,
        description: "triage: route the request",
        // The evaluated prompt has no place for findings, so a retry asks again unchanged.
        input: () => ({ request: request.body, context: context.block }),
        record: async (tx, { operationId }, triage) => {
          checkpoint.triage = { ...triage, operationId };
          await updateRun(tx, run, { stage: "stories", checkpoint });
        },
      }),
    );
  }

  const triage = checkpoint.triage!;
  if (triage.decision === "needs-human") {
    const { human_reason: type, reason, operationId } = triage;
    throw new Halt({ kind: "stopped", stop: { type, findings: [reason], operationId } });
  }
  const { role, features } = triage;
  for (const [index, feature] of features.entries()) await writeStory(deps, request, run, common, context, { index, feature, role });

  // Approved is not finished while details are undecided. A person's own story is taken as written.
  const approved = await db
    .select()
    .from(schema.storyDrafts)
    .where(and(eq(schema.storyDrafts.workflowRunId, run.id), isNotNull(schema.storyDrafts.approvedAt), isNull(schema.storyDrafts.approvedByUserId)))
    .orderBy(asc(schema.storyDrafts.featureIndex));
  const questions = openQuestions(approved);
  if (questions.length) {
    const first = approved.find((d) => /\bTBD\b/.test(d.body))!;
    throw new Halt({
      kind: "stopped",
      stop: { type: "open_questions", findings: questions, operationId: first.reviewOperationId, feature: { index: first.featureIndex, draftId: first.id } },
    });
  }

  await db.transaction(async (tx) => {
    await updateRun(tx as unknown as Db, run, { status: "succeeded", stage: "stories_ready", endedAt: new Date() });
    await tx.update(schema.requests).set({ status: "stories_ready", updatedAt: new Date() }).where(eq(schema.requests.id, request.id));
  });
  log("request refined", { storyRef: ref, stories: features.length });
}

/** Write, review, revise. Each pass looks only at the newest draft, so it continues from wherever it stopped. */
async function writeStory(
  deps: RefineDeps,
  request: Request,
  run: ClaimedRun,
  common: Pick<Parameters<typeof runStep>[1], "run" | "repo" | "storyRef" | "leakCheck">,
  context: ProjectContext,
  { index, feature, role }: { index: number; feature: string; role: string },
): Promise<void> {
  const { db, personas } = deps;
  const label = `f${index + 1}`;
  for (;;) {
    const draft = await latestDraft(db, run.id, index);
    if (draft?.approvedAt) return; // by the reviewer, or by a person

    if (draft && !draft.review) {
      passed(
        await runStep(deps, {
          ...common,
          step: `${label}-review-${draft.round}`,
          persona: personas.reviewer,
          description: `review: story ${index + 1}, draft ${draft.round}`,
          input: () => ({ request: feature, story: draft.body, context: context.block }),
          record: async (tx, { operationId }, review) => {
            await updateRun(tx, run); // never record for a run we no longer own
            await tx
              .update(schema.storyDrafts)
              .set({ review, reviewOperationId: operationId, approvedAt: review.verdict === "approve" ? sql`now()` : null })
              .where(eq(schema.storyDrafts.id, draft.id));
          },
        }),
        { index, draftId: draft.id },
      );
      continue;
    }

    const findings: StoryReview["findings"] = draft?.review?.findings ?? [];
    if (draft && (draft.review?.verdict === "escalate" || draft.round >= MAX_ROUNDS)) {
      // As certified: a decision left open on the last draft is a question, not a writing problem.
      const judgment = draft.review?.verdict === "escalate" || findings.some((f) => f.type === "judgment");
      throw new Halt({
        kind: "stopped",
        stop: {
          type: judgment ? "judgment" : "draft_cap",
          findings: findings.map((f) => `${f.type}: ${f.detail}`),
          operationId: draft.reviewOperationId,
          feature: { index, draftId: draft.id },
        },
      });
    }

    const round = (draft?.round ?? 0) + 1;
    passed(
      await runStep(deps, {
        ...common,
        step: `${label}-write-${round}`,
        persona: personas.writer,
        description: `write: story ${index + 1}, draft ${round}`,
        outputOptions: { role, sources: context.sources.map((s) => s.name) },
        input: (feedback) => {
          const all = feedback.length ? [...findings, { type: "format", detail: feedback.join("; ") }] : findings;
          return { request: feature, findings: all.length ? JSON.stringify(all) : "", context: context.block };
        },
        record: async (tx, { operationId }, body) => {
          await updateRun(tx, run);
          await tx.insert(schema.storyDrafts).values({
            requestId: request.id,
            workflowRunId: run.id,
            featureIndex: index,
            round,
            role,
            feature,
            body,
            writerOperationId: operationId,
          });
        },
      }),
      { index, draftId: draft?.id },
    );
  }
}

/** The result of a step that passed. Anything else ends the run. */
function passed<T>(outcome: StepOutcome<T>, feature?: Stop["feature"]): Extract<StepOutcome<T>, { kind: "passed" }> {
  if (outcome.kind === "passed") return outcome;
  throw new Halt(outcome.kind === "wait" ? outcome : { kind: "stopped", stop: { ...outcome.stop, feature } });
}

/** Stop spending and record the question. Answering it and resuming comes with the Decision Inbox. */
async function askPerson(deps: RefineDeps, request: Request, run: ClaimedRun, checkpoint: Checkpoint, stop: Stop): Promise<void> {
  const { db, log } = deps;
  const { role, features } = checkpoint.triage && checkpoint.triage.decision !== "needs-human" ? checkpoint.triage : {};
  // What the person wrote: the request, or the feature as they worded it when their answer replaced triage.
  const own = checkpoint.triage?.operationId === null && stop.feature ? features?.[stop.feature.index] : undefined;
  const [draft] = stop.feature?.draftId ? await db.select().from(schema.storyDrafts).where(eq(schema.storyDrafts.id, stop.feature.draftId)) : [];
  const explanation = await explain(deps, {
    persona: deps.personas.explainer,
    run,
    checkpoint,
    repo: request.repo,
    storyRef: `request:${request.id}`,
    leakCheck: () => requestLeakCheck(request, deps.config.HEPH_FINGERPRINT_KEY),
    stop,
    text: own ?? request.body,
    findings: stop.findings,
    story: draft?.body,
  });
  const id = await db.transaction(async (tx) => {
    await updateRun(tx as unknown as Db, run, { status: "blocked", checkpoint, endedAt: new Date() });
    await tx.update(schema.requests).set({ status: "needs_human", updatedAt: new Date() }).where(eq(schema.requests.id, request.id));
    const [row] = await tx
      .insert(schema.decisionRequests)
      .values({
        requestId: request.id,
        workflowRunId: run.id,
        raisedByOperationId: stop.operationId,
        type: stop.type,
        question: QUESTIONS[stop.type],
        context: { lastFindings: stop.findings, role, features, featureIndex: stop.feature?.index, draftId: stop.feature?.draftId, ...(explanation ? { explanation } : {}) },
        options: [
          ...(OPERATIONAL_STOPS.has(stop.type) ? [{ key: "continue", label: "Continue from where it stopped" }] : []),
          // Rewording changes the request's own text, so it is offered only when that is the text the problems were found in.
          ...(explanation && explanation.text === request.body ? [{ key: "reword", label: "Reword what stopped the work" }] : []),
          { key: "proceed", label: "Correct the features or stories, then continue" },
          { key: "reject", label: "Reject the request" },
        ],
      })
      .returning({ id: schema.decisionRequests.id });
    return row?.id;
  });
  log("request needs a person", { storyRef: `request:${request.id}`, type: stop.type, decisionRequest: id });
}
