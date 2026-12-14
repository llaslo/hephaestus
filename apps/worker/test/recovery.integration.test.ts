/** Crash recovery, budgets and placement for the hello flow, against a real PostgreSQL. */
import { describe, expect, it } from "vitest";
import {
  claimRun,
  ClaimLostError,
  committedForRunUsd,
  committedTodayUsd,
  createDb,
  desc,
  eq,
  reapStaleRuns,
  RuntimeFailure,
  schema,
  sql,
  updateRun,
  type AgentRunResult,
  type AgentTask,
  type Config,
  type Persona,
} from "@hephaestus/core";
import { runHello, type HelloDeps } from "../src/flows/hello.js";
import type { GitHubAdapter, Issue } from "../src/github.js";

const url = process.env.DATABASE_URL;
const usage = { inputTokens: 2000, outputTokens: 500, cacheReadTokens: 0, cacheWrite5mTokens: 0, cacheWrite1hTokens: 0 };
const GOOD = '```json\n{"summary":"s","files":[{"path":"HELLO.md","content":"hi"}],"claims":{"filesChanged":["HELLO.md"]}}\n```';

type Step = string | Error | Partial<AgentRunResult>;

describe.skipIf(!url)("hello flow recovery (integration)", () => {
  const db = createDb(url!);

  function setup(steps: Step[], opts: { config?: Partial<Config>; persona?: Partial<Persona>; pinned?: boolean; failCommits?: number } = {}) {
    const number = Math.floor(Math.random() * 1e9);
    const issue: Issue = { number, title: "t", body: "b", labels: [], htmlUrl: "" };
    const repo = "test/recovery";
    const ref = `github:${repo}#${number}`;
    const calls: AgentTask[] = [];
    const events: string[] = [];
    const labels = new Set<string>();
    let failCommits = opts.failCommits ?? 0;
    const github = {
      async repoContext() {
        return { defaultBranch: "main", readme: "", files: [] };
      },
      async setLabels(_r: string, _n: number, add: string[], remove: string[] = []) {
        add.forEach((l) => labels.add(l));
        remove.forEach((l) => labels.delete(l));
      },
      async comment(_r: string, _n: number, body: string) {
        events.push(`comment ${body}`);
      },
      async commitToBranch() {
        if (failCommits-- > 0) throw new Error("secret-internal-detail");
        events.push("commit");
        return "abc";
      },
      async openDraftPr() {
        events.push("pr");
        return { number: 7, url: "u" };
      },
    } as unknown as GitHubAdapter;
    const deps: HelloDeps = {
      db,
      github,
      runtimes: {
        managed: {
          kind: "managed",
          available: async () => true,
          run: async (task) => {
            const step = steps[calls.length] ?? "no json";
            calls.push(task);
            if (step instanceof Error) throw step;
            const base = { finalText: "", usage, providerCostUsd: 0.01, externalId: "s", stopReason: "end_turn" };
            return typeof step === "string" ? { ...base, finalText: step } : { ...base, ...step };
          },
        },
      },
      persona: {
        name: "hello", version: 1, category: "code_generation", maxTurns: 4, budgetUsd: 0.25,
        timeoutSeconds: 60, tools: [], system: "test", output: "change_proposal", ...opts.persona,
      },
      policy: { defaultRuntime: "managed", byPersona: {}, byRepo: {}, pinnedRepos: opts.pinned ? [repo] : [] },
      config: { HEPH_DAILY_BUDGET_USD: 1_000_000, HEPH_RUN_BUDGET_USD: 100, HEPH_MAX_LOCAL_WAIT_SECONDS: 0, ...opts.config } as Config,
      log: () => undefined,
    };
    const ops = async () =>
      (await db.select().from(schema.operations).where(eq(schema.operations.storyRef, ref))).sort((a, b) => a.attempt - b.attempt);
    const runs = async () =>
      (
        await db
          .select({ run: schema.workflowRuns })
          .from(schema.workflowRuns)
          .innerJoin(schema.stories, eq(schema.stories.id, schema.workflowRuns.storyId))
          .where(eq(schema.stories.ref, ref))
          .orderBy(desc(schema.workflowRuns.startedAt))
      ).map((r) => r.run);
    const decisions = () => db.select().from(schema.decisionRequests).where(eq(schema.decisionRequests.storyRef, ref));
    return { issue, repo, calls, events, labels, deps, ops, runs, decisions, go: (seenAt?: string) => runHello(deps, { repo, issue, seenAt }) };
  }

  it("retries a crash on the same tier and records its cost as unknown", async () => {
    const t = setup([new Error("boom"), new Error("boom"), "no json", GOOD]);
    await t.go();
    expect(t.calls.map((c) => c.model)).toEqual(Array(4).fill("claude-haiku-5-5"));
    const ops = await t.ops();
    expect(ops.map((o) => [o.status, o.costSource])).toEqual([
      ["failed_error", "unknown"],
      ["failed_error", "unknown"],
      ["failed_gate", "provider"],
      ["succeeded", "provider"],
    ]);
    expect(t.events.join()).toContain("+ unknown");
  });

  it("keeps the known cost of a crash, and treats a timeout as a crash", async () => {
    const t = setup([new RuntimeFailure("lost stream", { usage, providerCostUsd: 0.07 }), { stopReason: "timeout" }, GOOD]);
    await t.go();
    const ops = await t.ops();
    expect(ops.map((o) => [o.status, Number(o.costUsd), o.escalationLevel])).toEqual([
      ["failed_error", 0.07, 0],
      ["failed_error", 0.01, 0],
      ["succeeded", 0.01, 0],
    ]);
  });

  it("counts an operation the provider rounds down to $0.00 against the run budget", async () => {
    const cheap = {
      usage: { inputTokens: 4, outputTokens: 499, cacheReadTokens: 0, cacheWrite5mTokens: 3606, cacheWrite1hTokens: 0 },
      providerCostUsd: 0,
      sessionRuntimeMs: 3032,
    };
    const t = setup([{ ...cheap, finalText: GOOD }]);
    await t.go();
    const [op] = await t.ops();
    // $0.000701 of tokens plus $0.000067 of session time.
    expect(op).toMatchObject({ status: "succeeded", costUsd: "0.000768", computedCostUsd: "0.000701", costSource: "computed" });
    expect(await committedForRunUsd(db, op!.workflowRunId!)).toBeCloseTo(0.000768, 6);
    expect(t.events.join()).toContain("$0.0008");
  });

  it("asks a human after three crashes instead of escalating", async () => {
    const t = setup([new Error("a"), new Error("b"), new Error("c"), GOOD]);
    await t.go();
    expect(t.calls).toHaveLength(3);
    expect((await t.decisions()).map((d) => d.type)).toEqual(["runtime_failure"]);
    expect([...t.labels]).toEqual(["factory:blocked"]);
    expect((await t.runs())[0]).toMatchObject({ status: "blocked" });
  });

  it("stops at the run budget, counting lost costs at their full allowance", async () => {
    const t = setup([new Error("a"), "no json", GOOD], { config: { HEPH_RUN_BUDGET_USD: 0.5 } });
    await t.go();
    expect(t.calls).toHaveLength(2); // 0.25 reserved + 0.01 spent + 0.25 next > 0.50
    expect((await t.decisions()).map((d) => d.type)).toEqual(["budget"]);
  });

  it("pauses at the daily budget between attempts, then resumes with its history", async () => {
    const t = setup(["no json", GOOD], { config: { HEPH_DAILY_BUDGET_USD: (await committedTodayUsd(db)) + 0.255 } });
    await t.go();
    expect(t.calls).toHaveLength(1);
    expect([...t.labels]).toEqual([]);
    expect((await t.runs()).map((r) => r.status)).toEqual(["queued"]);

    t.deps.config.HEPH_DAILY_BUDGET_USD = 1_000_000;
    await t.go();
    expect(t.calls[1]?.prompt).toContain("no parseable json block");
    expect((await t.ops()).map((o) => o.attempt)).toEqual([1, 2]);
    expect((await t.runs()).map((r) => r.status)).toEqual(["succeeded"]);
  });

  it("holds a pinned repo without creating a run or touching labels", async () => {
    const t = setup([GOOD], { pinned: true });
    await t.go();
    expect(t.calls).toHaveLength(0);
    expect(await t.runs()).toEqual([]);
    expect([...t.labels]).toEqual([]);
  });

  it("republishes accepted work after a GitHub failure without paying again", async () => {
    const t = setup([GOOD], { failCommits: 1 });
    await t.go();
    expect((await t.runs())[0]).toMatchObject({ status: "queued", stage: "publish" });
    expect([...t.labels]).toEqual([]);
    await t.go();
    expect(t.calls).toHaveLength(1);
    expect(t.events.filter((e) => e === "pr")).toHaveLength(1);
    expect([...t.labels]).toEqual(["factory:done"]);
  });

  it("asks a human when internal errors persist, without leaking the error text", async () => {
    const t = setup([GOOD], { failCommits: 99 });
    for (let i = 0; i < 3; i++) await t.go();
    expect((await t.decisions()).map((d) => d.type)).toEqual(["internal_error"]);
    expect(t.events.join()).not.toContain("secret-internal-detail");
  });

  it("recovers a run whose worker died mid-operation", async () => {
    const t = setup([GOOD]);
    // A worker that claims the run, starts an operation, and then disappears.
    t.deps.runtimes.managed!.run = () => new Promise(() => undefined);
    void t.go();
    await expect.poll(async () => (await t.ops()).length).toBe(1);
    const [dead] = await t.runs();
    expect(await reapStaleRuns(db)).not.toContain(dead!.id); // still fresh
    await db.update(schema.workflowRuns).set({ heartbeatAt: sql`now() - interval '1 hour'` }).where(eq(schema.workflowRuns.id, dead!.id));
    expect(await reapStaleRuns(db)).toContain(dead!.id);
    expect(await t.ops()).toMatchObject([{ status: "failed_error", costSource: "unknown" }]);
    await expect(updateRun(db, { id: dead!.id, claimId: dead!.claimId! })).rejects.toThrow(ClaimLostError);

    const next = setup([GOOD]);
    await runHello({ ...t.deps, runtimes: next.deps.runtimes }, { repo: t.repo, issue: t.issue });
    expect((await t.runs()).map((r) => r.status)).toEqual(["succeeded"]);
    expect((await t.ops()).map((o) => o.status)).toEqual(["failed_error", "succeeded"]);
  });

  it("never runs one issue twice at once, or again from an out-of-date job", async () => {
    const t = setup([GOOD, GOOD]);
    const seenAt = new Date().toISOString();
    await Promise.all([t.go(seenAt), t.go(seenAt)]);
    await t.go(seenAt);
    expect(t.calls).toHaveLength(1);
    expect(await t.runs()).toHaveLength(1);
  });

  it("lets only one of two workers claim a story", async () => {
    const [story] = await db
      .insert(schema.stories)
      .values({ ref: `claim-${Math.random()}`, repo: "r", number: 1, title: "t" })
      .returning();
    const args = { storyId: story!.id, workflow: "hello", stage: "build" };
    const claims = await Promise.all([1, 2, 3, 4].map(() => claimRun(db, args)));
    expect(claims.filter(Boolean)).toHaveLength(1);
  });
});
