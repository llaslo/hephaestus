import {
  and,
  applyDecision,
  briefEpics,
  briefStories,
  claimRun,
  epicIssue,
  eq,
  inArray,
  latestPrd,
  OPERATIONAL_STOPS,
  pauseRun,
  projectContext,
  prdHash,
  publishConfirmed,
  publishPlan,
  prdJson,
  renderAnswers,
  requestLeakCheck,
  schema,
  startStories,
  storyIssue,
  traceGate,
  updateRun,
  type Answer,
  type BriefItem,
  type ClaimedRun,
  type Db,
  type Persona,
  type PrdVersion,
  type PublishPlan,
  type Request,
  type Sizing,
} from "@hephaestus/core";
import { explain, type ExplainedStop, type Explainer } from "../explain.js";
import { recoverRun, runStep, whileOwned, type FlowDeps, type StepOutcome, type StepRequest } from "../step.js";

/** What this workflow does on GitHub. Agents never hold its credentials. */
export interface IssuePublisher {
  /** The issue whose body carries `marker`, or a new one. Calling it again must not make a second issue. */
  proposeIssue(repo: string, issue: { title: string; body: string; marker: string; labels: string[] }): Promise<{ number: number }>;
  /** Make issue `child` a sub-issue of issue `parent`. Calling it again must change nothing. */
  addSubIssue(repo: string, parent: number, child: number): Promise<void>;
}

export interface IntakeDeps extends FlowDeps {
  personas: {
    analyst: Persona & { output: "intake" };
    auditor: Persona & { output: "prd_audit" };
    planner: Persona & { output: "epics" };
    sizer: Persona & { output: "sizing" };
    /** Explains the analyst's questions to the person. Optional: without it they are shown as asked. */
    explainer?: Explainer;
  };
  issues: IssuePublisher;
}

/** PRD drafts per brief. After the last one a person gets the PRD with the auditor's findings still on it. */
export const MAX_PRD_DRAFTS = 3;

/** What a run must remember between workers. PRD versions and audits are rows; retry counts are in the ledger. */
interface Checkpoint extends Record<string, unknown> {
  errors?: number;
  /** The explanation of the stop this run ended at, once the explainer has given it. */
  explained?: ExplainedStop;
  /** What the analyst asked, until a person has answered. */
  questions?: string[];
  questionsOperationId?: string;
  /** The person's answers, which this run started from. The analyst asks once only. */
  answers?: Answer[];
  decisionId?: string;
  /** The path the sizer suggested, until a person has chosen one. It is asked once. */
  sizing?: Sizing & { operationId: string };
}

/** Why the workflow needs a person, worded for the person who must act. */
const QUESTIONS = {
  path: "Should this brief get a PRD first, or is it small enough to be one epic?",
  clarify: "A few things in this brief need settling before a PRD can be written. Can you answer these questions?",
  prd_approval: "The PRD is ready. Do you approve it as the basis for stories?",
  prd_draft_cap: `${MAX_PRD_DRAFTS} drafts of the PRD each had problems. Can you fix what is listed and approve it?`,
  escalation_cap: "The agents could not produce a usable result for this, even after trying a stronger model. Should they try again?",
  runtime_failure: "The AI service kept failing, so this work paused. Nothing is wrong with your brief. Should it try again?",
  budget: "The next step could go over the spending limit for one piece of work. Should it continue with a fresh limit?",
  internal_error: "Hephaestus itself kept failing on this. Nothing is wrong with your brief. Should it try again?",
  publish: "The stories are written. Do you want to publish them as proposed issues?",
  no_stories: "No requirement ended up with a story, so there is nothing to publish. Should the brief be rejected?",
} as const;

interface Stop {
  type: keyof typeof QUESTIONS;
  findings: string[];
  operationId: string | null;
  questions?: string[];
  prd?: PrdVersion;
  /** The requirements without a story, which publishing leaves out. */
  untraced?: string[];
  /** The path an agent suggests, with its reason, for a person to confirm or switch. */
  sizing?: Sizing;
  /** What publishing will create, for a person to confirm. */
  plan?: PublishPlan;
}

/** A stop or a wait ends the run from any depth. */
class Halt extends Error {
  constructor(readonly outcome: { kind: "stopped"; stop: Stop } | { kind: "wait"; reason: string }) {
    super(outcome.kind);
  }
}

/**
 * Turn a brief into a PRD a person can approve: ask once if it must, then draft and audit until the PRD holds up.
 * Once the PRD is approved, group its requirements into epics and start their stories. Once those are
 * written, check traceability and publish the epics and their stories.
 *
 * A brief on the epic path gets no PRD and no approval: it is named as one epic, and its own text goes to
 * the story workflow as one request, which stops for a person whenever a direct request would.
 *
 * A brief submitted without a path stops once before either: an agent suggests the path, and a person
 * confirms or switches it.
 */
export async function runIntake(deps: IntakeDeps, requestId: string): Promise<void> {
  const { db, log } = deps;
  const seenAt = new Date();
  const ref = `request:${requestId}`;
  const open = async () => {
    const [request] = await db.select().from(schema.requests).where(eq(schema.requests.id, requestId));
    return request?.status === "open" && request.workflow === "intake" ? request : null;
  };
  if (!(await open())) return;
  // Answers become a fresh queued run, which the claim below picks up. An approval ends the request here.
  const applied = await applyDecision(db, requestId, deps.config.HEPH_APPROVAL_KEY, deps.config.HEPH_ALLOWED_GITHUB_USERS);
  if (applied === "refused") {
    log("decision refused: its signature or content is not valid, or its author is not on the allow-list, so the question was asked again", { storyRef: ref });
    return;
  }
  if (applied === "applied") log("decision applied", { storyRef: ref });
  const request = await open();
  if (!request) return;
  const run = await claimRun(db, { requestId, workflow: "intake", stage: "intake", seenAt });
  if (!run) return;
  const checkpoint: Checkpoint = { ...run.checkpoint };

  await whileOwned(
    deps,
    run,
    ref,
    async () => {
      try {
        await intake(deps, request, run, checkpoint, ref);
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

/** Each pass looks only at the newest PRD version, so it continues from wherever it stopped. Ends by asking a person, or by publishing. */
async function intake(deps: IntakeDeps, request: Request, run: ClaimedRun, checkpoint: Checkpoint, ref: string): Promise<void> {
  const { db, personas } = deps;
  const common = { run, repo: request.repo, storyRef: ref, leakCheck: requestLeakCheck(request, deps.config.HEPH_FINGERPRINT_KEY) };
  const answers = renderAnswers(checkpoint.answers ?? []);
  // Background for every agent. It is never part of the brief.
  const context = (await projectContext(db, request.projectId)).block;

  if (!request.path) {
    if (!checkpoint.sizing) {
      passed(
        await runStep(deps, {
          ...common,
          step: "size",
          persona: personas.sizer,
          description: "size: suggest the path",
          input: () => ({ brief: request.body, context }),
          record: async (tx, { operationId }, sizing) => {
            checkpoint.sizing = { ...sizing, operationId };
            await updateRun(tx, run, { stage: "path", checkpoint });
          },
        }),
      );
    }
    const { operationId, ...sizing } = checkpoint.sizing!;
    throw new Halt({ kind: "stopped", stop: { type: "path", findings: [], sizing, operationId } });
  }

  for (;;) {
    const prd = request.path === "epic" ? undefined : await latestPrd(db, request.id);
    if (request.path === "epic" || prd?.approvedAt) {
      const [planned] = await db.select({ id: schema.epics.id }).from(schema.epics).where(eq(schema.epics.requestId, request.id)).limit(1);
      if (!planned) await planEpics(deps, request, run, common, prd ?? null, context);
      const [started] = await db.select({ id: schema.requests.id }).from(schema.requests).where(eq(schema.requests.parentRequestId, request.id)).limit(1);
      if (started) return publish(deps, request, run, prd ?? null);
      // Each requirement, or the brief itself when it has no PRD, goes to the story workflow as a request
      // of its own. This run is done: the brief is opened again when they have all finished.
      await db.transaction(async (tx) => {
        await updateRun(tx as unknown as Db, run, { status: "succeeded", stage: "writing", endedAt: new Date() });
        const [brief] = await tx.update(schema.requests).set({ status: "writing", updatedAt: new Date() }).where(eq(schema.requests.id, request.id)).returning();
        await startStories(tx, brief!);
      });
      return deps.log("epics planned, stories started", { storyRef: ref });
    }

    if (!prd && checkpoint.questions) {
      const { questions, questionsOperationId } = checkpoint;
      throw new Halt({ kind: "stopped", stop: { type: "clarify", findings: [], questions, operationId: questionsOperationId ?? null } });
    }

    if (prd && !prd.audit) {
      passed(
        await runStep(deps, {
          ...common,
          step: `audit-${prd.version}`,
          persona: personas.auditor,
          description: `audit: PRD draft ${prd.version}`,
          // As evaluated: the answers are part of the brief, and the PRD is JSON. A retry asks again unchanged.
          input: () => ({
            brief: answers ? `${request.body}\n\nAnswers to clarifying questions:\n${answers}` : request.body,
            prd: prdJson(prd.content),
            context,
          }),
          record: async (tx, { operationId }, audit) => {
            await updateRun(tx, run); // never record for a run we no longer own
            await tx.update(schema.prds).set({ audit, auditOperationId: operationId }).where(eq(schema.prds.id, prd.id));
          },
        }),
      );
      continue;
    }

    const findings = prd?.audit?.findings.map((f) => `${f.type}: ${f.detail}`) ?? [];
    if (prd && (prd.audit?.verdict === "approve" || prd.version >= MAX_PRD_DRAFTS)) {
      const type = prd.audit?.verdict === "approve" ? "prd_approval" : "prd_draft_cap";
      throw new Halt({ kind: "stopped", stop: { type, findings, prd, operationId: prd.auditOperationId } });
    }

    const version = (prd?.version ?? 0) + 1;
    passed(
      await runStep(deps, {
        ...common,
        step: `draft-${version}`,
        persona: personas.analyst,
        description: `intake: PRD draft ${version}`,
        // One round of questions, and only before the first draft.
        outputOptions: { mayAsk: !prd && !checkpoint.answers },
        input: (feedback) => ({ brief: request.body, answers, findings: findingsFor(prd, [...findings, ...feedback.map((f) => `format: ${f}`)]), context }),
        record: async (tx, { operationId }, result) => {
          if (result.action === "ask") {
            checkpoint.questions = result.questions;
            checkpoint.questionsOperationId = operationId;
            return updateRun(tx, run, { checkpoint });
          }
          await updateRun(tx, run, { stage: "audit" });
          await tx.insert(schema.prds).values({
            requestId: request.id,
            workflowRunId: run.id,
            version,
            content: result.prd,
            contentSha256: prdHash(result.prd),
            writerOperationId: operationId,
          });
        },
      }),
    );
  }
}

/**
 * Group the approved PRD's requirements into epics; or, for a brief with no PRD, name its one epic.
 * The plan is checked by code (every requirement in exactly one epic, or exactly one epic), and a plan
 * that fails is planned again with the findings. No person approves it: with a PRD, that is already
 * approved and the grouping only decides how the issues are organised; without one, a person sees the
 * epic with its stories, and nothing is built until they approve a story.
 */
async function planEpics(
  deps: IntakeDeps,
  request: Request,
  run: ClaimedRun,
  common: Pick<StepRequest<"epics">, "run" | "repo" | "storyRef" | "leakCheck">,
  prd: PrdVersion | null,
  context: string,
): Promise<void> {
  passed(
    await runStep(deps, {
      ...common,
      step: "epics",
      persona: deps.personas.planner,
      description: "plan: epics",
      outputOptions: { epicSource: prd ? { path: "prd", requirements: prd.content.requirements.map((r) => r.id) } : { path: "epic" } },
      // As evaluated: exactly one of the PRD and the brief is given, and the other is empty.
      input: (feedback) => ({ prd: prd ? prdJson(prd.content) : "", brief: prd ? "" : request.body, findings: feedback.map((f) => `- ${f}`).join("\n"), context }),
      // The epics and each requirement's epic are recorded together, or not at all.
      record: async (tx, { operationId }, plan) => {
        await updateRun(tx, run, { stage: "epics" });
        const rows = await tx
          .insert(schema.epics)
          .values(plan.epics.map((e, position) => ({ requestId: request.id, position, title: e.title, summary: e.summary, plannerOperationId: operationId })))
          .returning({ id: schema.epics.id, position: schema.epics.position });
        if (!prd) return; // one epic, and no requirements to place in it
        for (const { id, position } of rows) {
          await tx
            .update(schema.requirements)
            .set({ epicId: id })
            .where(and(eq(schema.requirements.prdId, prd.id), inArray(schema.requirements.ref, plan.epics[position]!.requirements)));
        }
      },
    }),
  );
}

/**
 * G2, then publishing. Every requirement must trace to a story; when some do not, only a person can
 * decide to publish without them. A brief with no PRD has no requirements to trace: its one request
 * has stories, or a person rejected it, which rejects the brief. Each epic becomes one proposed issue and each story another, attached
 * to its epic as a sub-issue, however often this runs: an issue is found again by its marker, attaching
 * twice changes nothing, and a story is recorded as published only once it is attached.
 */
async function publish(deps: IntakeDeps, request: Request, run: ClaimedRun, prd: PrdVersion | null): Promise<void> {
  const { db, config, log } = deps;
  const epics = await briefEpics(db, request.id);
  const items: BriefItem[] = prd ? await briefStories(db, request.id) : epics.flatMap((e) => e.items);
  if (items.some((i) => i.request?.status !== "stories_ready" && i.request?.status !== "rejected")) {
    throw new Halt({ kind: "wait", reason: "stories are still being written" });
  }
  if (!prd && !items.some((i) => i.stories.length)) {
    // Only a person rejects a request, so this is their decision about the whole brief: it is not asked twice.
    if (!items.every((i) => i.request?.status === "rejected")) throw new Error(`brief ${request.id} finished without a story and without being rejected`);
    await db.transaction(async (tx) => {
      await updateRun(tx as unknown as Db, run, { status: "succeeded", stage: "rejected", endedAt: new Date() });
      await tx.update(schema.requests).set({ status: "rejected", updatedAt: new Date() }).where(eq(schema.requests.id, request.id));
    });
    return log("brief rejected: a person rejected its request", { storyRef: `request:${request.id}` });
  }
  const trace = traceGate(items.flatMap((i) => (i.requirement ? [{ ref: i.requirement.ref, stories: i.stories.length, why: i.request?.status === "rejected" ? "a person rejected it" : undefined }] : [])));
  const untraced = items.flatMap((i) => (i.requirement && !i.stories.length ? [i.requirement.ref] : []));
  const repo = request.repo ?? (config.HEPH_REPOS.length === 1 ? config.HEPH_REPOS[0]! : undefined);
  if (!repo || !config.HEPH_REPOS.includes(repo)) throw new Error(`brief ${request.id} names no repository in HEPH_REPOS to publish to`);
  // Nothing is sent until a person has seen exactly what will be created, and where, and said yes to that.
  // Their answer is looked up, not remembered by the run: publishing that fails halfway carries on without asking again.
  const plan = publishPlan(epics, repo, untraced);
  const confirmed = await publishConfirmed(db, request.id, plan.key);
  // G2: with no story at all there is nothing to publish. With some, the plan lists the requirements it leaves
  // out, so confirming it is also the decision to publish without them: one question, not two.
  if (!trace.passed && untraced.length === items.length) throw new Halt({ kind: "stopped", stop: { type: "no_stories", findings: trace.findings, untraced, operationId: null } });
  if (!confirmed) throw new Halt({ kind: "stopped", stop: { type: "publish", findings: trace.findings, untraced, plan, operationId: null } });

  const proposed = config.HEPH_PROPOSED_LABEL;
  const prdTitle = prd?.content.title;
  /** Mirror a proposed issue, and return its row's id. */
  const mirror = async (tx: Pick<Db, "insert">, kind: "story" | "epic", number: number, issue: { title: string; body: string }, labels: string[]) => {
    const [row] = await tx
      .insert(schema.stories)
      .values({ ref: `github:${repo}#${number}`, repo, number, kind, title: issue.title, body: issue.body, labels, approved: false })
      .onConflictDoUpdate({ target: schema.stories.ref, set: { kind, title: issue.title, body: issue.body, updatedAt: new Date() } })
      .returning({ id: schema.stories.id });
    return row!.id;
  };
  let published = 0;
  for (const { epic, issue: epicRow, items: covered } of epics) {
    // An epic none of whose requirements has a story would be a parent of nothing: it is not published.
    const withStories = covered.filter((i) => i.stories.length);
    if (!withStories.length) continue;
    let parent = epicRow?.number;
    if (parent === undefined) {
      await updateRun(db, run); // still ours? Two workers must not both publish.
      const issue = epicIssue(epic, prdTitle === undefined ? null : { prdTitle, requirements: withStories.flatMap((i) => (i.requirement ? [i.requirement] : [])) });
      const labels = [proposed, config.HEPH_EPIC_LABEL];
      const { number } = await deps.issues.proposeIssue(repo, { ...issue, labels });
      await db.transaction(async (tx) => {
        await tx.update(schema.epics).set({ storyId: await mirror(tx, "epic", number, issue, labels) }).where(eq(schema.epics.id, epic.id));
      });
      parent = number;
    }
    for (const { requirement, stories } of withStories) {
      for (const story of stories) {
        if (story.storyId) continue;
        await updateRun(db, run);
        const issue = storyIssue(story, requirement && prdTitle !== undefined ? { prdTitle, ref: requirement.ref, epicTitle: epic.title } : { epicTitle: epic.title });
        const { number } = await deps.issues.proposeIssue(repo, { ...issue, labels: [proposed] });
        await deps.issues.addSubIssue(repo, parent, number);
        await db.transaction(async (tx) => {
          await tx.update(schema.storyDrafts).set({ storyId: await mirror(tx, "story", number, issue, [proposed]) }).where(eq(schema.storyDrafts.id, story.id));
        });
        published++;
      }
    }
  }
  await db.transaction(async (tx) => {
    await updateRun(tx as unknown as Db, run, { status: "succeeded", stage: "published", endedAt: new Date() });
    await tx.update(schema.requests).set({ status: "published", updatedAt: new Date() }).where(eq(schema.requests.id, request.id));
  });
  log("brief published", { storyRef: `request:${request.id}`, repo, issues: published, withoutRequirements: untraced });
}

/** What the analyst is told to fix: its previous PRD, when there is one, and everything found wrong with it. */
function findingsFor(prd: PrdVersion | undefined, findings: string[]): string {
  if (!findings.length) return "";
  const list = `Findings:\n${findings.map((f) => `- ${f}`).join("\n")}`;
  return prd ? `Previous PRD:\n${prdJson(prd.content)}\n\n${list}` : list;
}

/** The result of a step that passed. Anything else ends the run. */
function passed<T>(outcome: StepOutcome<T>): Extract<StepOutcome<T>, { kind: "passed" }> {
  if (outcome.kind === "passed") return outcome;
  throw new Halt(outcome.kind === "wait" ? outcome : { kind: "stopped", stop: outcome.stop });
}

/** Stop spending and record the question, with the answers it can take. */
async function askPerson(deps: IntakeDeps, request: Request, run: ClaimedRun, checkpoint: Checkpoint, stop: Stop): Promise<void> {
  const { db, log } = deps;
  const reject = { key: "reject", label: "Reject the brief" };
  const options =
    stop.type === "path"
      ? [{ key: "choose_path", label: "Choose the path" }, reject]
      : stop.type === "clarify"
      ? [{ key: "answer", label: "Answer the questions" }, reject]
        : stop.type === "publish"
          ? [{ key: "continue", label: stop.untraced?.length ? "Publish the other stories without them" : "Publish them" }, reject]
        : stop.type === "no_stories"
          ? [reject]
          : OPERATIONAL_STOPS.has(stop.type)
        ? [{ key: "continue", label: "Continue from where it stopped" }, reject]
        : [{ key: "approve_prd", label: "Approve the PRD, with any edits" }, reject];
  const explanation = await explain(deps, {
    persona: deps.personas.explainer,
    run,
    checkpoint,
    repo: request.repo,
    storyRef: `request:${request.id}`,
    leakCheck: () => requestLeakCheck(request, deps.config.HEPH_FINGERPRINT_KEY),
    stop,
    text: request.body,
    questions: stop.questions,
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
        context: { lastFindings: stop.findings, questions: stop.questions, prdId: stop.prd?.id, prdVersion: stop.prd?.version, untraced: stop.untraced, suggested: stop.sizing?.path, reason: stop.sizing?.reason, plan: stop.plan, ...(explanation ? { explanation } : {}) },
        options,
      })
      .returning({ id: schema.decisionRequests.id });
    return row?.id;
  });
  log("brief needs a person", { storyRef: `request:${request.id}`, type: stop.type, decisionRequest: id });
}
