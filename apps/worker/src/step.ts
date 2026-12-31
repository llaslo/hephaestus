import {
  budgetHold,
  choosePlacement,
  ClaimLostError,
  committedForRunUsd,
  committedTodayUsd,
  eq,
  HEARTBEAT_SECONDS,
  pauseRun,
  recordHold,
  route,
  runHistory,
  schema,
  updateRun,
  type AgentRuntime,
  type ClaimedRun,
  type Config,
  type Db,
  type OutputName,
  type OutputTypes,
  type Persona,
  type PlacementPolicy,
  type RuntimeKind,
} from "@hephaestus/core";
import { runOperation, type OperationRequest } from "./operation.js";

export interface FlowDeps {
  db: Db;
  runtimes: Partial<Record<RuntimeKind, AgentRuntime>>;
  policy: PlacementPolicy;
  config: Config;
  log: (msg: string, extra?: Record<string, unknown>) => void;
}

/** Runtime crashes tolerated per step. They retry on the same model tier and never escalate. */
export const MAX_CRASHES = 3;
/**
 * Times one step may be refused by a rate-limiting or overloaded provider. Each refusal pauses the
 * run until the next poll, so with the default poll this is about half an hour of waiting.
 */
export const MAX_REFUSALS = 30;
/** Unexpected control-plane errors (GitHub, database) tolerated per run. */
export const MAX_ERRORS = 3;

/** Why a step cannot go on without a person. The flow words the question. */
export interface StepStop {
  type: "runtime_failure" | "escalation_cap" | "budget";
  findings: string[];
  operationId: string | null;
}

export type StepOutcome<T> =
  | { kind: "passed"; operationId: string; model: string; value: T }
  | { kind: "stopped"; stop: StepStop }
  /** Nothing is wrong, but no operation may start now. Pause the run and try again later. */
  | { kind: "wait"; reason: string };

export interface StepRequest<K extends OutputName>
  extends Pick<OperationRequest<K>, "persona" | "outputOptions" | "leakCheck" | "gate" | "record"> {
  run: ClaimedRun;
  /** Names the step within the run. Retries are counted against this name. */
  step: string;
  repo: string | null;
  storyRef: string;
  description: string;
  /** Builds the prompt input from the findings that rejected the previous attempt. */
  input: (feedback: string[]) => Record<string, string> | string;
}

/**
 * Run one agent until its output passes the gates: retry with findings, escalate the model after
 * repeated gate failures, and stop for a person when a limit is reached. Everything it needs to
 * know about earlier attempts comes from the ledger, so it continues correctly after a restart.
 */
export async function runStep<K extends OutputName>(deps: FlowDeps, req: StepRequest<K>): Promise<StepOutcome<OutputTypes[K]>> {
  const { db, config } = deps;
  const { run, step, persona, repo } = req;
  for (;;) {
    await updateRun(db, run); // still ours?
    const history = await runHistory(db, run.id, step);
    const stopped = (type: StepStop["type"], findings: string[]) =>
      ({ kind: "stopped", stop: { type, findings, operationId: history.lastOperationId } }) as const;

    if (history.crashes >= MAX_CRASHES) {
      return stopped("runtime_failure", [`The agent runtime crashed or timed out ${history.crashes} times.`]);
    }
    if (history.refusals >= MAX_REFUSALS) {
      return stopped("runtime_failure", [
        `The model provider refused the request ${history.refusals} times because it was rate limiting or overloaded.`,
      ]);
    }
    const decision = route({
      category: persona.category,
      attempt: history.gateFailures + 1,
      defaultTierOverride: persona.defaultTier,
    });
    if (decision.kind === "needs_decision") return stopped("escalation_cap", history.feedback);

    // Budgets are checked before every attempt, assuming it spends its whole allowance.
    const runSpend = await committedForRunUsd(db, run.id);
    if (exceeds(runSpend, persona.budgetUsd, config.HEPH_RUN_BUDGET_USD)) {
      return stopped("budget", [
        `Run budget: $${runSpend.toFixed(4)} committed of $${config.HEPH_RUN_BUDGET_USD}.`,
        ...history.feedback,
      ]);
    }
    // Every spending limit that applies: the installation's, the project's, the submitter's and the brief's.
    // Reaching one pauses the work without a question; it starts again when the period ends or the limit is raised.
    if (run.requestId) {
      const hold = await budgetHold(db, run.requestId, persona.budgetUsd, config.HEPH_DAILY_BUDGET_USD);
      await recordHold(db, run.requestId, hold);
      if (hold) return { kind: "wait", reason: `spending limit (${hold.subject}, ${hold.period}): $${hold.committedUsd.toFixed(4)} committed of $${hold.limitUsd}` };
    }
    const placement = await placeOrHold(deps, persona, repo);
    if (placement.kind === "wait") return placement;
    const runtime = deps.runtimes[placement.runtime];
    if (!runtime) throw new Error(`runtime ${placement.runtime} is not configured`);

    const outcome = await runOperation(deps, {
      persona,
      runtime,
      route: decision,
      input: req.input(history.feedback),
      ledger: {
        workflowRunId: run.id,
        storyRef: req.storyRef,
        repo,
        description: req.description,
        step,
        attempt: history.attempts + 1,
        parentOperationId: history.lastOperationId,
      },
      outputOptions: req.outputOptions,
      leakCheck: req.leakCheck,
      gate: req.gate,
      record: req.record,
    });
    if (outcome.kind === "passed") {
      return { kind: "passed", operationId: outcome.operationId, model: decision.model, value: outcome.value };
    }
    // Asking again at once would be refused again. The pause is the backoff; the limit is checked on resume.
    if (outcome.kind === "refused") return { kind: "wait", reason: `the model provider is busy: ${outcome.error.slice(0, 200)}` };
  }
}

/** Where this persona may run now, or why no new operation may start. */
export async function placeOrHold(deps: FlowDeps, persona: Persona, repo: string | null) {
  const { db, config } = deps;
  const today = await committedTodayUsd(db);
  if (exceeds(today, persona.budgetUsd, config.HEPH_DAILY_BUDGET_USD)) {
    return { kind: "wait" as const, reason: `daily budget: $${today.toFixed(4)} committed of $${config.HEPH_DAILY_BUDGET_USD}` };
  }
  const local = deps.runtimes.local;
  return choosePlacement(
    deps.policy,
    { persona: persona.name, repo: repo ?? "" },
    {
      localAvailable: local ? await local.available() : false,
      // There is no re-queue for a local slot yet; a full fallback wait is configured but treated as elapsed.
      waitedSeconds: config.HEPH_MAX_LOCAL_WAIT_SECONDS,
      maxLocalWaitSeconds: config.HEPH_MAX_LOCAL_WAIT_SECONDS,
      configured: Object.keys(deps.runtimes) as RuntimeKind[],
    },
  );
}

function exceeds(committed: number, next: number, limit: number): boolean {
  return committed + next > limit + 1e-9;
}

/** Keep a claimed run alive while `work` runs. `onError` decides what an unexpected error does to it. */
export async function whileOwned(
  { db, log }: FlowDeps,
  run: ClaimedRun,
  storyRef: string,
  work: () => Promise<void>,
  onError: (err: unknown) => Promise<void>,
): Promise<void> {
  const heartbeat = setInterval(() => {
    updateRun(db, run).catch((err) => log("heartbeat failed", { storyRef, err: String(err) }));
  }, HEARTBEAT_SECONDS * 1000);
  try {
    await work();
  } catch (err) {
    if (err instanceof ClaimLostError) log("run taken over by another worker", { storyRef, runId: run.id });
    else await onError(err);
  } finally {
    clearInterval(heartbeat);
  }
}

/**
 * An unexpected error: pause and let the next poll resume, or have `ask` put it to a person once it
 * keeps happening. `ask` gets the checkpoint as last saved.
 */
export async function recoverRun<C extends { errors?: number }>(
  { db, log }: FlowDeps,
  run: ClaimedRun,
  storyRef: string,
  err: unknown,
  ask: (saved: C, findings: string[]) => Promise<void>,
): Promise<void> {
  log("run failed unexpectedly", { storyRef, err: String(err) });
  try {
    // From the database: the failure may have undone a checkpoint that memory says was saved.
    const [row] = await db.select().from(schema.workflowRuns).where(eq(schema.workflowRuns.id, run.id));
    const saved = { ...row?.checkpoint } as C & Record<string, unknown>;
    saved.errors = (saved.errors ?? 0) + 1;
    if (saved.errors < MAX_ERRORS) return await pauseRun(db, run, saved);
    await ask(saved, [`${saved.errors} internal errors. See the worker log for details.`]);
  } catch (again) {
    // The database is down. The heartbeat stops with us, so the run is reaped and resumed later.
    log("could not record the failure; the run will be recovered once stale", { storyRef, err: String(again) });
  }
}
