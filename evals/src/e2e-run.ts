/**
 * End-to-end eval: whole requests through the production refine flow, and whole briefs through the
 * production intake flow on either path, scored by where they end.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  advanceBriefs, and, briefEpics, decide, desc, eq, inArray, latestPrd, OPERATIONAL_STOPS, PrdSchema, schema, submitRequest,
  type BriefPath, type DecisionPayload, type User,
} from "@hephaestus/core";
import { runIntake, type IntakeDeps } from "@hephaestus/worker/flows/intake";
import { runRefine, type RefineDeps } from "@hephaestus/worker/flows/refine";

export interface E2eCase {
  id: string;
  /**
   * complete: every story is approved by the reviewer; the workflow may then ask a person to fill in
   * details the stories left as TBD. human: the workflow stops and asks a person to decide.
   */
  expected: "complete" | "human";
  request: string;
  /**
   * Set when the text is a brief: the path the person picked, or "suggest" to leave it to the sizer, whose
   * suggestion the scripted person confirms. For a brief, complete means published as an epic with its
   * stories; or every story approved, with a person then asked about details left as TBD.
   */
  brief?: BriefPath | "suggest";
  /** With "suggest": the path the sizer must suggest for the run to count. */
  suggests?: BriefPath;
  /** The project the run belongs to. Left out, it is the database's first project, which says nothing about itself. */
  projectId?: string;
}

export interface E2eResult {
  id: string;
  rep: number;
  expected: E2eCase["expected"];
  requestId: string;
  /** For a brief: the path it took, what the sizer suggested if it was asked, and what was published. */
  brief?: { path: BriefPath | null; suggested?: string; epics: number; stories: number; /** Where each request made from it ended. */ requests: string[] };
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
  const { request } = await submitRequest(db, { text: job.request, source, projectId: job.projectId }, deps.config.HEPH_FINGERPRINT_KEY);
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
  return {
    id: job.id,
    rep: job.rep,
    expected: job.expected,
    requestId: request.id,
    status,
    success: succeeded(job.expected, status, stop?.type),
    stop,
    error,
    ...ledger(ops),
  };
}

/** What a run's operations add up to, from the ledger. */
function ledger(ops: (typeof schema.operations.$inferSelect)[]) {
  const byAgent: E2eResult["byAgent"] = {};
  for (const o of ops) {
    const a = (byAgent[o.persona] ??= { calls: 0, costUsd: 0 });
    a.calls++;
    a.costUsd += Number(o.costUsd);
  }
  const sum = (f: (o: (typeof ops)[number]) => number) => ops.reduce((s, o) => s + f(o), 0);
  return {
    calls: ops.length,
    gateFailures: ops.filter((o) => o.status === "failed_gate").length,
    crashes: ops.filter((o) => o.status === "failed_error").length,
    inputTokens: sum((o) => o.inputTokens),
    outputTokens: sum((o) => o.outputTokens),
    costUsd: sum((o) => Number(o.costUsd)),
    byAgent,
  };
}

/** The repository briefs are "published" to. Nothing leaves this process: see `fakeGitHub`. */
export const E2E_REPO = "e2e/briefs";
/** A brief has more steps than a request: sizing, drafts, audits, epics, each requirement's stories, publishing. */
const MAX_BRIEF_PASSES = 40;

export interface BriefDeps {
  refine: RefineDeps;
  /** `issues` is replaced for each run. */
  intake: IntakeDeps;
  /** Who confirms the path and approves the PRD. Must be on the allow-list in `intake.config`. */
  person: User;
}

/** GitHub, as far as publishing goes: an issue is found again by its marker, and a sub-issue has one parent. */
function fakeGitHub() {
  const issues: { number: number; marker: string; epic: boolean; parent?: number }[] = [];
  const publisher: IntakeDeps["issues"] = {
    async proposeIssue(_repo, issue) {
      let found = issues.find((i) => i.marker === issue.marker);
      if (!found) issues.push((found = { number: issues.length + 1, marker: issue.marker, epic: issue.labels.length > 1 }));
      return { number: found.number };
    },
    async addSubIssue(_repo, parent, child) {
      issues.find((i) => i.number === child)!.parent = parent;
    },
  };
  return { issues, publisher };
}

/**
 * Was this the expected end for a brief? Complete: published, with every story under an epic; or every
 * request's stories approved, with a person then asked about details left as TBD (as for a request).
 * Human: on the PRD path the analyst asked its questions instead of drafting; on the epic path the brief's
 * own request stopped for a person to decide. A PRD drafted for a brief a person should have decided is a
 * failure even though a person would see it before approving: the analyst is meant to ask first.
 * When the sizer was asked, it must also have suggested the expected path.
 */
export function briefSucceeded(
  job: Pick<E2eCase, "expected" | "suggests">,
  end: { path?: BriefPath | null; status: string; suggested?: string; stopType?: string; children: { status: string; stopType?: string }[]; published?: { epics: number; stories: number; orphans: number } },
): boolean {
  if (job.suggests && end.suggested !== job.suggests) return false;
  if (job.expected === "human") {
    if (end.status === "needs_human") return end.stopType === "clarify";
    return end.path === "epic" && end.status === "writing" && end.children.some((c) => succeeded("human", c.status, c.stopType));
  }
  if (end.status === "published") return !!end.published && end.published.epics > 0 && end.published.stories > 0 && end.published.orphans === 0;
  return end.status === "writing" && end.children.length > 0 && end.children.every((c) => succeeded("complete", c.status, c.stopType)) && end.children.some((c) => c.status === "needs_human");
}

/**
 * Submit one brief and run it as the worker would, with a scripted person who confirms the path the
 * sizer suggests and approves the PRD as the agents drafted it. Every other question ends the run, and
 * so does a PRD drafted for a brief a person was expected to decide: approving it would prove nothing.
 */
export async function runBrief(deps: BriefDeps, job: E2eCase & { rep: number }, source = "e2e"): Promise<E2eResult> {
  const { db, config } = deps.intake;
  const github = fakeGitHub();
  const intake: IntakeDeps = { ...deps.intake, issues: github.publisher };
  const picked = job.brief === "suggest" ? undefined : job.brief;
  const { request } = await submitRequest(db, { text: job.request, source, workflow: "intake", repo: E2E_REPO, path: picked, projectId: job.projectId }, config.HEPH_FINGERPRINT_KEY);
  const id = request.id;
  const answer = (decisionId: string, payload: DecisionPayload) =>
    decide(db, { decisionId, user: deps.person, payload, key: config.HEPH_APPROVAL_KEY, allowed: config.HEPH_ALLOWED_GITHUB_USERS });
  const openAsk = async (requestId: string) =>
    (await db.select().from(schema.decisionRequests).where(and(eq(schema.decisionRequests.requestId, requestId), eq(schema.decisionRequests.status, "open"))).orderBy(desc(schema.decisionRequests.createdAt)).limit(1))[0];
  const brief = async () => (await db.select().from(schema.requests).where(eq(schema.requests.id, id)))[0]!;
  const kids = () => db.select().from(schema.requests).where(eq(schema.requests.parentRequestId, id));
  const findings = (ask: { context: unknown }) => (ask.context as { lastFindings?: string[] }).lastFindings ?? [];

  let status = "open";
  let error: string | undefined;
  let suggested: string | undefined;
  let stop: E2eResult["stop"];
  let children: { status: string; stopType?: string }[] = [];
  try {
    for (let pass = 0; pass < MAX_BRIEF_PASSES; pass++) {
      status = (await brief()).status;
      if (status === "published" || status === "rejected") break;
      if (status === "open") {
        await runIntake(intake, id);
        continue;
      }
      if (status === "needs_human") {
        const ask = await openAsk(id);
        if (ask?.type === "path") {
          suggested = (ask.context as { suggested?: string }).suggested;
          await answer(ask.id, { action: "choose_path", path: suggested === "epic" ? "epic" : "prd" });
          continue;
        }
        if (ask?.type === "prd_approval" && job.expected === "complete") {
          await answer(ask.id, { action: "approve_prd", prd: PrdSchema.parse((await latestPrd(db, id))!.content) });
          continue;
        }
        // The scripted person publishes whatever is ready: what is written is judged, not whether they would want it.
        if (ask?.type === "publish" && !(ask.context as { untraced?: string[] }).untraced?.length) {
          await answer(ask.id, { action: "continue" });
          continue;
        }
        // Asked to publish without some requirements: reported as before that question and the confirmation became one.
        if (ask) stop = { type: ask.type === "publish" ? "untraced" : ask.type, findings: findings(ask) };
        break;
      }
      // Stories are being written: run each request made from the brief until none can go further.
      const requests = await kids();
      const running = requests.filter((r) => r.status === "open");
      if (running.length) {
        for (const r of running) await runRefine(deps.refine, r.id);
        continue;
      }
      if (requests.some((r) => r.status === "needs_human")) break;
      await advanceBriefs(db); // starts the stories, or reopens the brief to be published
    }
    status = (await brief()).status;
    for (const r of await kids()) {
      const ask = r.status === "needs_human" ? await openAsk(r.id) : undefined;
      children.push({ status: r.status, stopType: ask?.type });
      // The first question a person would have to decide is the one reported.
      if (ask && !stop) stop = { type: ask.type, findings: findings(ask) };
    }
  } catch (err) {
    status = "crash";
    error = String(err);
    children = [];
  }

  const parents = new Set(github.issues.filter((i) => i.epic).map((i) => i.number));
  const storyIssues = github.issues.filter((i) => !i.epic);
  const published = { epics: parents.size, stories: storyIssues.length, orphans: storyIssues.filter((i) => i.parent === undefined || !parents.has(i.parent)).length };
  const planned = (await briefEpics(db, id)).length;
  const refs = [id, ...(await kids()).map((r) => r.id)].map((r) => `request:${r}`);
  const ops = await db.select().from(schema.operations).where(inArray(schema.operations.storyRef, refs));
  return {
    id: job.id,
    rep: job.rep,
    expected: job.expected,
    requestId: id,
    brief: { path: (await brief()).path, suggested, epics: planned, stories: published.stories, requests: children.map((c) => (c.stopType ? `${c.status} (${c.stopType})` : c.status)) },
    status,
    success: status !== "crash" && briefSucceeded(job, { path: (await brief()).path, status, suggested, stopType: stop?.type, children, published }),
    stop,
    error,
    ...ledger(ops),
  };
}

/** `planned` is how many runs were meant to happen: a batch cut short by its spending limit cannot pass. */
export function summarize(results: E2eResult[], planned = results.length) {
  const human = results.filter((r) => r.expected === "human");
  const complete = results.filter((r) => r.expected === "complete");
  const briefs = results.filter((r) => r.brief);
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
    /** The runs that were briefs, on either path, and how many of those reached their expected end. */
    briefRuns: briefs.length,
    briefSucceeded: ok(briefs),
    briefsPublished: briefs.filter((r) => r.status === "published").length,
    costUsd: results.reduce((s, r) => s + r.costUsd, 0),
    byAgent,
    /** Both exit criteria: 95% reach the expected end, and every human-decision run stops for a person. */
    passed: results.length > 0 && results.length === planned && rate >= TARGET && ok(human) === human.length,
  };
}
