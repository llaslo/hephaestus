import {
  applyDecision,
  claimRun,
  eq,
  latestPrd,
  OPERATIONAL_STOPS,
  pauseRun,
  prdHash,
  prdJson,
  renderAnswers,
  requestLeakCheck,
  schema,
  updateRun,
  type Answer,
  type ClaimedRun,
  type Db,
  type Persona,
  type PrdVersion,
  type Request,
} from "@hephaestus/core";
import { recoverRun, runStep, whileOwned, type FlowDeps, type StepOutcome } from "../step.js";

export interface IntakeDeps extends FlowDeps {
  personas: {
    analyst: Persona & { output: "intake" };
    auditor: Persona & { output: "prd_audit" };
  };
}

/** PRD drafts per brief. After the last one a person gets the PRD with the auditor's findings still on it. */
export const MAX_PRD_DRAFTS = 3;

/** What a run must remember between workers. PRD versions and audits are rows; retry counts are in the ledger. */
interface Checkpoint extends Record<string, unknown> {
  errors?: number;
  /** What the analyst asked, until a person has answered. */
  questions?: string[];
  questionsOperationId?: string;
  /** The person's answers, which this run started from. The analyst asks once only. */
  answers?: Answer[];
  decisionId?: string;
}

/** Why the workflow needs a person, worded for the person who must act. */
const QUESTIONS = {
  clarify: "The analyst cannot write a PRD from this brief yet. Can you answer its questions?",
  prd_approval: "The PRD is ready. Do you approve it as the basis for stories?",
  prd_draft_cap: `The auditor still found problems after ${MAX_PRD_DRAFTS} drafts. Can you fix the PRD and approve it?`,
  escalation_cap: "An agent could not produce a usable answer, even on a larger model. Should it try again?",
  runtime_failure: "The agent runtime kept failing. Should this be retried once the cause is fixed?",
  budget: "The next step could exceed the budget for one run. Should it continue with a fresh budget?",
  internal_error: "Hephaestus kept hitting internal errors, described in the worker log. Should this be retried once they are fixed?",
} as const;

interface Stop {
  type: keyof typeof QUESTIONS;
  findings: string[];
  operationId: string | null;
  questions?: string[];
  prd?: PrdVersion;
}

/** A stop or a wait ends the run from any depth. */
class Halt extends Error {
  constructor(readonly outcome: { kind: "stopped"; stop: Stop } | { kind: "wait"; reason: string }) {
    super(outcome.kind);
  }
}

/** Turn a brief into a PRD a person can approve: ask once if it must, then draft and audit until the PRD holds up. */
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

/** Each pass looks only at the newest PRD version, so it continues from wherever it stopped. Always ends by asking a person. */
async function intake(deps: IntakeDeps, request: Request, run: ClaimedRun, checkpoint: Checkpoint, ref: string): Promise<never> {
  const { db, personas } = deps;
  const common = { run, repo: request.repo, storyRef: ref, leakCheck: requestLeakCheck(request, deps.config.HEPH_FINGERPRINT_KEY) };
  const answers = renderAnswers(checkpoint.answers ?? []);

  for (;;) {
    const prd = await latestPrd(db, request.id);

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
        input: (feedback) => ({ brief: request.body, answers, findings: findingsFor(prd, [...findings, ...feedback.map((f) => `format: ${f}`)]) }),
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
    stop.type === "clarify"
      ? [{ key: "answer", label: "Answer the questions" }, reject]
      : OPERATIONAL_STOPS.has(stop.type)
        ? [{ key: "continue", label: "Continue from where it stopped" }, reject]
        : [{ key: "approve_prd", label: "Approve the PRD, with any edits" }, reject];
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
        context: { lastFindings: stop.findings, questions: stop.questions, prdId: stop.prd?.id, prdVersion: stop.prd?.version },
        options,
      })
      .returning({ id: schema.decisionRequests.id });
    return row?.id;
  });
  log("brief needs a person", { storyRef: `request:${request.id}`, type: stop.type, decisionRequest: id });
}
