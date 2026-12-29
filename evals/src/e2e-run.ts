/** End-to-end eval: whole requests through the production refine flow, scored by where they end. */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { desc, eq, OPERATIONAL_STOPS, schema, submitRequest } from "@hephaestus/core";
import { runRefine, type RefineDeps } from "@hephaestus/worker/flows/refine";

export interface E2eCase {
  id: string;
  /**
   * complete: every story is approved by the reviewer; the workflow may then ask a person to fill in
   * details the stories left as TBD. human: the workflow stops and asks a person to decide.
   */
  expected: "complete" | "human";
  request: string;
}

export interface E2eResult {
  id: string;
  rep: number;
  expected: E2eCase["expected"];
  requestId: string;
  /** The request's final status, or "crash" when the flow threw. */
  status: string;
  success: boolean;
  /** Why it stopped for a person, when it did. */
  stop?: { type: string; findings: string[] };
  error?: string;
  calls: number;
  gateFailures: number;
  crashes: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  byAgent: Record<string, { calls: number; costUsd: number }>;
}

/** The share of runs that must reach their expected end state. */
export const TARGET = 0.95;
/** An unexpected error pauses a run for the next poll. This many passes covers every retry the flow allows. */
const MAX_PASSES = 6;

export function loadDataset(): E2eCase[] {
  return JSON.parse(readFileSync(fileURLToPath(new URL("../e2e/dataset.json", import.meta.url)), "utf8")) as E2eCase[];
}

/**
 * Was this the expected end? A stop for an operational reason (budget, crashes, model could not
 * answer) is not a human decision, so it never counts, even for a request a person should decide.
 * The "open_questions" stop comes only after the reviewer approved every story, so a buildable
 * request that ends there is complete; one a person should have decided is not.
 */
export function succeeded(expected: E2eCase["expected"], status: string, stopType?: string): boolean {
  if (expected === "complete") return status === "stories_ready" || (status === "needs_human" && stopType === "open_questions");
  if (stopType === "open_questions") return false;
  return status === "needs_human" && stopType !== undefined && !OPERATIONAL_STOPS.has(stopType);
}

/** Submit one request and run it as the worker would, until it is finished or waiting for a person. */
export async function runCase(deps: RefineDeps, job: E2eCase & { rep: number }, source = "e2e"): Promise<E2eResult> {
  const { db } = deps;
  const { request } = await submitRequest(db, { text: job.request, source }, deps.config.HEPH_FINGERPRINT_KEY);
  let status = "open";
  let error: string | undefined;
  try {
    for (let pass = 0; pass < MAX_PASSES && status === "open"; pass++) {
      await runRefine(deps, request.id);
      status = (await db.select().from(schema.requests).where(eq(schema.requests.id, request.id)))[0]!.status;
    }
  } catch (err) {
    status = "crash";
    error = String(err);
  }
  const [ask] = await db
    .select()
    .from(schema.decisionRequests)
    .where(eq(schema.decisionRequests.requestId, request.id))
    .orderBy(desc(schema.decisionRequests.createdAt))
    .limit(1);
  const stop = ask ? { type: ask.type, findings: (ask.context as { lastFindings?: string[] }).lastFindings ?? [] } : undefined;
  const ops = await db.select().from(schema.operations).where(eq(schema.operations.storyRef, `request:${request.id}`));
  const byAgent: E2eResult["byAgent"] = {};
  for (const o of ops) {
    const a = (byAgent[o.persona] ??= { calls: 0, costUsd: 0 });
    a.calls++;
    a.costUsd += Number(o.costUsd);
  }
  const sum = (f: (o: (typeof ops)[number]) => number) => ops.reduce((s, o) => s + f(o), 0);
  return {
    id: job.id,
    rep: job.rep,
    expected: job.expected,
    requestId: request.id,
    status,
    success: succeeded(job.expected, status, stop?.type),
    stop,
    error,
    calls: ops.length,
    gateFailures: ops.filter((o) => o.status === "failed_gate").length,
    crashes: ops.filter((o) => o.status === "failed_error").length,
    inputTokens: sum((o) => o.inputTokens),
    outputTokens: sum((o) => o.outputTokens),
    costUsd: sum((o) => Number(o.costUsd)),
    byAgent,
  };
}

/** `planned` is how many runs were meant to happen: a batch cut short by its spending limit cannot pass. */
export function summarize(results: E2eResult[], planned = results.length) {
  const human = results.filter((r) => r.expected === "human");
  const complete = results.filter((r) => r.expected === "complete");
  const ok = (rs: E2eResult[]) => rs.filter((r) => r.success).length;
  const rate = results.length ? ok(results) / results.length : 0;
  const byAgent: E2eResult["byAgent"] = {};
  for (const r of results) {
    for (const [name, a] of Object.entries(r.byAgent)) {
      const t = (byAgent[name] ??= { calls: 0, costUsd: 0 });
      t.calls += a.calls;
      t.costUsd += a.costUsd;
    }
  }
  return {
    planned,
    runs: results.length,
    successes: ok(results),
    rate,
    completeRuns: complete.length,
    completeSucceeded: ok(complete),
    /** Of those, the runs whose approved stories left details for a person to fill in. */
    completeWithQuestions: complete.filter((r) => r.success && r.stop?.type === "open_questions").length,
    humanRuns: human.length,
    humanStopped: ok(human),
    costUsd: results.reduce((s, r) => s + r.costUsd, 0),
    byAgent,
    /** Both exit criteria: 95% reach the expected end, and every human-decision run stops for a person. */
    passed: results.length > 0 && results.length === planned && rate >= TARGET && ok(human) === human.length,
  };
}
