/** The request-to-story workflow with scripted agents, against a real PostgreSQL. */
import { describe, expect, it } from "vitest";
import {
  createDb, desc, eq, providerBusy, reapStaleRuns, RuntimeFailure, schema, sql, submitRequest,
  type AgentRunResult, type AgentTask, type Config, type StoryReview,
} from "@hephaestus/core";
import { loadTestPersonas } from "./personas.js";
import { MAX_ROUNDS, runRefine, type RefineDeps } from "../src/flows/refine.js";
import { MAX_REFUSALS } from "../src/step.js";

const url = process.env.DATABASE_URL;
const KEY = "k".repeat(32);
const usage = { inputTokens: 1000, outputTokens: 500, cacheReadTokens: 0, cacheWrite5mTokens: 0, cacheWrite1hTokens: 0 }; // $0.007 on Sonnet

const READY = JSON.stringify({ decision: "ready", role: "customer", features: ["Customers can cancel an order."], reason: "One capability." });
const SPLIT = JSON.stringify({ decision: "split", role: "customer", features: ["FEATURE-ONE", "FEATURE-TWO"], reason: "Two." });
const story = (title: string) =>
  [
    `# ${title}`, "", "As a customer, I want to cancel an order so that I am not charged.", "",
    "## Description", "Orders can be cancelled.", "", "## Acceptance Criteria",
    "Scenario: A", "Given an order", "When I cancel", "Then it is cancelled",
    "Scenario: B", "Given a shipped order", "When I cancel", "Then it is refused",
  ].join("\n");
const review = (verdict: StoryReview["verdict"], type = "invention") =>
  JSON.stringify({ verdict, findings: verdict === "approve" ? [] : [{ type, detail: `DETAIL-${verdict}` }] });
const APPROVE = review("approve");

type Step = string | Error | Partial<AgentRunResult> | "HANG";

describe.skipIf(!url)("request-to-story workflow (integration)", async () => {
  const db = createDb(url!);
  const all = await loadTestPersonas();
  const personas = { triage: all.get("triage"), writer: all.get("story-writer"), reviewer: all.get("story-reviewer") } as RefineDeps["personas"];

  /** With `explainer`, the workflow has the agent that explains a stop to the person, as production does. */
  async function setup(steps: Step[], opts: { text?: string; config?: Partial<Config>; explainer?: boolean } = {}) {
    const { request } = await submitRequest(db, { text: opts.text ?? "Customers want to cancel orders.", source: "test" }, KEY);
    const calls: AgentTask[] = [];
    const logs: string[] = [];
    let hung = () => {};
    const hanging = new Promise<void>((r) => (hung = r));
    let release = (_: string) => {};
    const deps: RefineDeps = {
      db, personas: opts.explainer ? { ...personas, explainer: all.get("explainer") as RefineDeps["personas"]["explainer"] } : personas,
      policy: { defaultRuntime: "managed", byPersona: { triage: "messages", "story-writer": "messages", "story-reviewer": "messages", explainer: "messages" }, byRepo: {}, pinnedRepos: [] },
      config: { HEPH_DAILY_BUDGET_USD: 1_000_000, HEPH_RUN_BUDGET_USD: 100, HEPH_MAX_LOCAL_WAIT_SECONDS: 0, HEPH_FINGERPRINT_KEY: KEY, ...opts.config } as Config,
      log: (msg, extra) => void logs.push(`${msg} ${JSON.stringify(extra)}`),
      runtimes: {
        messages: {
          kind: "messages",
          available: async () => true,
          run: async (task) => {
            const step = steps[calls.length];
            calls.push(task);
            const base = { usage, externalId: "msg", stopReason: "end_turn" };
            if (step === undefined) throw new Error("unexpected call");
            if (step === "HANG") {
              hung();
              return { ...base, finalText: await new Promise<string>((r) => (release = r)) };
            }
            if (step instanceof Error) throw step;
            return typeof step === "string" ? { ...base, finalText: step } : { ...base, finalText: "", ...step };
          },
        },
      },
    };
    const id = request.id;
    return {
      id, calls, logs, deps, steps, hanging, release: (text: string) => release(text),
      go: () => runRefine(deps, id),
      status: async () => (await db.select().from(schema.requests).where(eq(schema.requests.id, id)))[0]!.status,
      ops: () => db.select().from(schema.operations).where(eq(schema.operations.storyRef, `request:${id}`)).orderBy(schema.operations.startedAt),
      drafts: () => db.select().from(schema.storyDrafts).where(eq(schema.storyDrafts.requestId, id)).orderBy(schema.storyDrafts.featureIndex, schema.storyDrafts.round),
      runs: () => db.select().from(schema.workflowRuns).where(eq(schema.workflowRuns.requestId, id)).orderBy(desc(schema.workflowRuns.startedAt)),
      asks: () => db.select().from(schema.decisionRequests).where(eq(schema.decisionRequests.requestId, id)),
    };
  }

  it("ready: one request becomes one approved story", async () => {
    const t = await setup([READY, story("Cancel"), APPROVE]);
    await t.go();
    expect(await t.status()).toBe("stories_ready");
    expect(await t.drafts()).toMatchObject([
      { featureIndex: 0, round: 1, role: "customer", feature: "Customers can cancel an order.", body: story("Cancel"), approvedAt: expect.any(Date) },
    ]);
    const ops = await t.ops();
    expect(ops.map((o) => [o.step, o.persona, o.status, o.costUsd])).toEqual([
      ["triage", "triage", "succeeded", "0.007000"],
      ["f1-write-1", "story-writer", "succeeded", "0.007000"],
      ["f1-review-1", "story-reviewer", "succeeded", "0.007000"],
    ]);
    expect((await t.drafts())[0]).toMatchObject({ writerOperationId: ops[1]!.id, reviewOperationId: ops[2]!.id });
    expect((await t.runs()).map((r) => r.status)).toEqual(["succeeded"]);
    // Each agent sees the standalone feature, not the original request.
    expect(t.calls[1]!.prompt).toContain("Customers can cancel an order.");
    expect(t.calls[1]!.prompt).not.toContain("Customers want to cancel orders.");
    await t.go(); // a duplicate job does nothing
    expect(t.calls).toHaveLength(3);
  });

  it("split: writes one story per feature", async () => {
    const t = await setup([SPLIT, story("One"), APPROVE, story("Two"), APPROVE]);
    await t.go();
    expect((await t.drafts()).map((d) => [d.featureIndex, d.feature, d.body.split("\n")[0], d.approvedAt !== null])).toEqual([
      [0, "FEATURE-ONE", "# One", true],
      [1, "FEATURE-TWO", "# Two", true],
    ]);
    expect(t.calls[3]!.prompt).toContain("FEATURE-TWO");
    expect(t.calls[3]!.prompt).not.toContain("FEATURE-ONE");
  });

  it.each(["vague", "conflict", "security", "out-of-scope"])("needs-human/%s: stops before any story is written", async (reason) => {
    const t = await setup([JSON.stringify({ decision: "needs-human", human_reason: reason, reason: "WHY" })]);
    await t.go();
    expect(await t.status()).toBe("needs_human");
    expect(await t.drafts()).toEqual([]);
    expect(await t.asks()).toMatchObject([
      { type: reason, storyRef: null, status: "open", raisedByOperationId: (await t.ops())[0]!.id, context: { lastFindings: ["WHY"] }, options: [{ key: "proceed" }, { key: "reject" }] },
    ]);
  });

  it("revise: sends the findings back on the same model, and keeps both drafts", async () => {
    const t = await setup([READY, story("First"), review("revise"), story("Second"), APPROVE]);
    await t.go();
    expect(t.calls[1]!.prompt).not.toContain("DETAIL");
    expect(t.calls[3]!.prompt).toContain(`[{"type":"invention","detail":"DETAIL-revise"}]`);
    expect(new Set(t.calls.map((c) => c.model))).toEqual(new Set(["claude-sonnet-5-5"]));
    expect((await t.drafts()).map((d) => [d.round, d.review?.verdict, d.approvedAt !== null])).toEqual([[1, "revise", false], [2, "approve", true]]);
  });

  describe("explaining a stop", () => {
    const TEXT = "Customers want to cancel orders. It should be fast.";
    const VAGUE = JSON.stringify({ decision: "needs-human", human_reason: "vague", reason: "Fast cannot be tested." });
    const explained = (quote: string, explanation = "Nobody could test fast.") =>
      JSON.stringify({ problems: [{ quote, kind: "unmeasurable", explanation, examples: ["Cancelling takes at most 2 seconds.", "Cancelling takes one click."] }] });
    const GOOD = explained("It should be fast.");

    it("says what is wrong in the person's own words, and keeps it with the question", async () => {
      const t = await setup([VAGUE, GOOD], { text: TEXT, explainer: true });
      await t.go();
      expect(await t.status()).toBe("needs_human");
      const [ask] = await t.asks();
      expect(ask).toMatchObject({
        type: "vague",
        context: { lastFindings: ["Fast cannot be tested."], explanation: { text: TEXT, problems: [{ quote: "It should be fast.", kind: "unmeasurable", examples: ["Cancelling takes at most 2 seconds.", "Cancelling takes one click."] }] } },
      });
      expect((await t.ops()).map((o) => [o.persona, o.status])).toEqual([["triage", "succeeded"], ["explainer", "succeeded"]]);
      // The explainer is told why it stopped, what the person wrote and what was found.
      expect(t.calls[1]!.prompt).toContain("Why the work stopped: vague");
      expect(t.calls[1]!.prompt).toContain(TEXT);
      expect(t.calls[1]!.prompt).toContain("Fast cannot be tested.");
      // Kept with the run too, so a worker that dies before the question is saved does not pay again.
      expect((await t.runs())[0]!.checkpoint).toMatchObject({ explained: { key: `vague:${(await t.ops())[0]!.id}` } });
    });

    it("gets the story that was rejected, and explains from the request as the person wrote it", async () => {
      const t = await setup([READY, story("One"), review("escalate", "judgment"), explained("")], { text: TEXT, explainer: true });
      await t.go();
      const [ask] = await t.asks();
      expect(ask).toMatchObject({ type: "judgment", context: { explanation: { text: TEXT, problems: [{ quote: "" }] } } });
      expect(t.calls[3]!.prompt).toContain("judgment: DETAIL-escalate");
      expect(t.calls[3]!.prompt).toContain(story("One"));
    });

    it("never blocks a stop: an explainer that cannot get it right is given up on, and the question is asked anyway", async () => {
      const wrong = explained("It must be quick."); // not what the person wrote
      const t = await setup([VAGUE, ...Array.from({ length: 12 }, () => wrong)], { text: TEXT, explainer: true });
      await t.go();
      expect(await t.status()).toBe("needs_human");
      const [ask] = await t.asks();
      expect(ask).toMatchObject({ type: "vague", status: "open", context: { lastFindings: ["Fast cannot be tested."] } });
      expect(ask!.context).not.toHaveProperty("explanation");
      // It was retried with what was wrong, a bounded number of times, and none of it was kept.
      const tries = (await t.ops()).filter((o) => o.persona === "explainer");
      expect(tries.length).toBeGreaterThan(1);
      expect(tries.length).toBeLessThan(12);
      expect(tries.every((o) => o.status === "failed_gate")).toBe(true);
      expect(t.logs.join()).toContain("no explanation for this stop");
    });

    it("never blocks a stop: an explainer that crashes, or uses the factory's words, leaves the question as it was", async () => {
      const crash = await setup([VAGUE, new Error("boom"), new Error("boom"), new Error("boom")], { text: TEXT, explainer: true });
      await crash.go();
      expect((await crash.asks())[0]).toMatchObject({ type: "vague", status: "open" });
      expect((await crash.asks())[0]!.context).not.toHaveProperty("explanation");

      const jargon = await setup([VAGUE, explained("It should be fast.", "The reviewer rejected the draft."), GOOD], { text: TEXT, explainer: true });
      await jargon.go();
      // Refused once for its wording, then accepted.
      expect((await jargon.ops()).map((o) => [o.persona, o.status])).toEqual([["triage", "succeeded"], ["explainer", "failed_gate"], ["explainer", "succeeded"]]);
      expect((await jargon.asks())[0]!.context).toHaveProperty("explanation");
    });

    it("is not asked about a stop that is not about what the person wrote", async () => {
      const t = await setup([new Error("boom"), new Error("boom"), new Error("boom")], { text: TEXT, explainer: true });
      await t.go();
      expect((await t.asks())[0]).toMatchObject({ type: "runtime_failure" });
      expect(t.calls).toHaveLength(3);
    });
  });

  it("asks a person when the last draft is still not right", async () => {
    const t = await setup([READY, ...Array.from({ length: MAX_ROUNDS }, (_, i) => [story(`D${i}`), review("revise")]).flat()]);
    await t.go();
    expect(t.calls).toHaveLength(1 + 2 * MAX_ROUNDS);
    const [draft] = (await t.drafts()).slice(-1);
    expect(await t.asks()).toMatchObject([{ type: "draft_cap", context: { draftId: draft!.id, featureIndex: 0, role: "customer", lastFindings: ["invention: DETAIL-revise"] } }]);
  });

  it("escalate: asks a person at once, keeping stories already approved", async () => {
    const t = await setup([SPLIT, story("One"), APPROVE, story("Two"), review("escalate", "judgment")]);
    await t.go();
    expect(await t.status()).toBe("needs_human");
    expect(await t.asks()).toMatchObject([{ type: "judgment", context: { featureIndex: 1, lastFindings: ["judgment: DETAIL-escalate"] } }]);
    expect((await t.drafts()).map((d) => d.approvedAt !== null)).toEqual([true, false]);
  });

  it("a badly formed draft is retried with findings, then on a larger model, without using up a round", async () => {
    const t = await setup([READY, "not a story", "still not", story("Good"), APPROVE]);
    await t.go();
    expect(t.calls.slice(1, 4).map((c) => c.model)).toEqual(["claude-sonnet-5-5", "claude-sonnet-5-5", "claude-opus-5-5"]);
    expect(t.calls[2]!.prompt).toContain('"type":"format"');
    expect((await t.drafts()).map((d) => d.round)).toEqual([1]);
    expect(t.calls[4]!.model).toBe("claude-sonnet-5-5"); // the next step starts cheap again
  });

  it("a story for the wrong role is rejected", async () => {
    const t = await setup([READY.replace('"customer"', '"warehouse lead"'), story("Wrong"), story("Wrong"), story("Wrong"), story("Wrong")]);
    await t.go();
    expect(await t.asks()).toMatchObject([{ type: "escalation_cap" }]);
    expect(await t.drafts()).toEqual([]);
  });

  it("leak: credentials reach no agent, table or log, and an output that repeats one is never saved", async () => {
    const secret = "hunter2secret";
    const leaky = `${story("Leak")}\nUse ${secret} to log in.`;
    const t = await setup([READY, leaky, leaky, leaky, leaky], { text: `Customers want to cancel. Login password: ${secret}, mail bob@corp.example` });
    await t.go();
    expect((await t.ops()).slice(1).map((o) => o.gate)).toEqual(Array(4).fill("secret-leak"));
    expect(await t.status()).toBe("needs_human");
    const [request] = await db.select().from(schema.requests).where(eq(schema.requests.id, t.id));
    const everything = JSON.stringify([request, await t.ops(), await t.drafts(), await t.runs(), await t.asks(), t.calls, t.logs]);
    expect(everything).not.toContain(secret);
    expect(everything).not.toContain("bob@corp.example");
    expect(t.calls[0]!.prompt).toContain("[REDACTED]");
  });

  it("refuses to work on a request whose credentials it could no longer recognise", async () => {
    const t = await setup([READY], { text: "Cancel orders. password: hunter2secret", config: { HEPH_FINGERPRINT_KEY: "z".repeat(32) } });
    for (let i = 0; i < 3; i++) await t.go();
    expect(t.calls).toEqual([]);
    expect(await t.asks()).toMatchObject([{ type: "internal_error", options: [{ key: "continue" }, { key: "proceed" }, { key: "reject" }] }]);
    await expect(submitRequest(db, { text: "password: hunter2secret", source: "test" }, undefined)).rejects.toThrow("HEPH_FINGERPRINT_KEY");
  });

  it("budget stop: asks before a step that could pass the run's cap", async () => {
    const t = await setup([READY, story("One"), APPROVE], { config: { HEPH_RUN_BUDGET_USD: 0.21 } }); // each step may spend $0.20
    await t.go();
    expect(t.calls).toHaveLength(2); // $0.014 spent, so a third could reach $0.214
    expect(await t.asks()).toMatchObject([{ type: "budget" }]);
    expect(await t.drafts()).toHaveLength(1);
  });

  it("daily budget: waits without asking anyone, then carries on", async () => {
    const t = await setup([READY, story("One"), APPROVE], { config: { HEPH_DAILY_BUDGET_USD: 0.01 } });
    await t.go();
    expect([t.calls.length, await t.status(), (await t.runs())[0]!.status]).toEqual([0, "open", "queued"]);
    t.deps.config.HEPH_DAILY_BUDGET_USD = 1_000_000;
    await t.go();
    expect(await t.status()).toBe("stories_ready");
    expect(await t.runs()).toHaveLength(1);
  });

  it("crashes retry on the same model, and three on one step ask a person", async () => {
    const boom = () => new RuntimeFailure("boom", { usage });
    const ok = await setup([READY, boom(), boom(), story("One"), boom(), APPROVE]);
    await ok.go();
    expect(await ok.status()).toBe("stories_ready");
    expect(new Set(ok.calls.map((c) => c.model)).size).toBe(1);
    const bad = await setup([READY, boom(), boom(), boom()]);
    await bad.go();
    expect(await bad.asks()).toMatchObject([{ type: "runtime_failure" }]);
  });

  it("a busy provider pauses the run, costs nothing and is not a crash", async () => {
    const busy = () => providerBusy("Messages API error 429: rate limited");
    const boom = () => new RuntimeFailure("boom", { usage });
    // Four refusals and two crashes on one step: more failures than the crash limit, but only two are crashes.
    const t = await setup([READY, busy(), busy(), boom(), busy(), boom(), busy(), story("One"), APPROVE]);
    await t.go();
    expect(await t.status()).toBe("open");
    expect((await t.runs()).map((r) => r.status)).toEqual(["queued"]);
    expect(await t.asks()).toEqual([]);
    expect(t.calls).toHaveLength(2); // it did not ask again at once
    expect(t.logs.some((l) => l.startsWith("run paused") && l.includes("429"))).toBe(true);
    for (let i = 0; i < 4; i++) await t.go(); // later polls: a crash retries at once, a refusal waits
    expect(await t.status()).toBe("stories_ready");
    expect(await t.runs()).toHaveLength(1);
    const refused = (await t.ops()).filter((o) => o.status === "cancelled");
    expect(refused.map((o) => [o.step, o.costUsd, o.costSource === "unknown"])).toEqual(Array(4).fill(["f1-write-1", "0.000000", false]));
    expect(refused[0]!.error).toContain("429");
  });

  it("a provider that stays busy asks a person in the end", async () => {
    const t = await setup(Array.from({ length: MAX_REFUSALS }, () => providerBusy("Messages API error 529: overloaded")));
    for (let i = 0; i < MAX_REFUSALS; i++) await t.go();
    expect(await t.status()).toBe("open");
    await t.go();
    expect(t.calls).toHaveLength(MAX_REFUSALS);
    expect(await t.asks()).toMatchObject([{ type: "runtime_failure", context: { lastFindings: [expect.stringContaining(`refused the request ${MAX_REFUSALS} times`)] } }]);
  });

  // triage, write 1, review 1 (revise), write 2, review 2
  it.each([0, 1, 2, 3, 4])("a worker that dies during step %i loses nothing and repeats only that step", async (dead) => {
    const script = [READY, story("First"), review("revise"), story("Second"), APPROVE];
    const t = await setup([...script.slice(0, dead), "HANG", ...script.slice(dead)]);
    const first = t.go();
    await t.hanging;
    await t.go(); // a second worker leaves a live run alone
    expect(t.calls).toHaveLength(dead + 1);

    await db.update(schema.workflowRuns).set({ heartbeatAt: sql`now() - interval '1 hour'` }).where(eq(schema.workflowRuns.requestId, t.id));
    await reapStaleRuns(db);
    await t.go();
    expect(await t.status()).toBe("stories_ready");
    expect(t.calls).toHaveLength(script.length + 1);
    const before = await t.drafts();
    expect(before.map((d) => [d.round, d.body.split("\n")[0], d.review?.verdict])).toEqual([[1, "# First", "revise"], [2, "# Second", "approve"]]);

    t.release(script[dead]!); // the first worker wakes up late: it must change nothing
    await first;
    expect(await t.drafts()).toEqual(before);
    expect(await t.status()).toBe("stories_ready");
    expect(await t.asks()).toEqual([]);
    expect((await t.ops()).filter((o) => o.status === "failed_error").map((o) => o.costUsd)).toEqual(["0.007000"]); // but its cost counts
  });

  it("two workers starting together produce one run", async () => {
    const t = await setup([READY, story("One"), APPROVE]);
    await Promise.all([t.go(), t.go(), t.go()]);
    expect(await t.runs()).toHaveLength(1);
    expect(t.calls).toHaveLength(3);
  });

  it("accepts only a sensible request", async () => {
    await expect(submitRequest(db, { text: "  ", source: "test" }, KEY)).rejects.toThrow("empty");
    await expect(submitRequest(db, { text: "x".repeat(20_001), source: "test" }, KEY)).rejects.toThrow("longer");
  });
});
