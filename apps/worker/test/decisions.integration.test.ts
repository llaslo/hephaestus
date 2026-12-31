/** Sign-in sessions and human decisions, then the workflow resuming from them, against a real PostgreSQL. */
import { describe, expect, it } from "vitest";
import {
  allowList, applyDecision, createDb, decide, deleteDeadSessions, decisionView, eq, finishedStories, schema, sessionUser, signIn, signOut, sql, submitRequest,
  type AgentTask, type Config, type DecisionPayload,
} from "@hephaestus/core";
import { loadTestPersonas } from "./personas.js";
import { runRefine, type RefineDeps } from "../src/flows/refine.js";

const url = process.env.DATABASE_URL;
const FP = "f".repeat(32);
const KEY = "a".repeat(32);
const usage = { inputTokens: 1000, outputTokens: 500, cacheReadTokens: 0, cacheWrite5mTokens: 0, cacheWrite1hTokens: 0 };
const story = (title: string, extra = "") =>
  [
    `# ${title}`, "", "As a customer, I want to cancel an order so that I am not charged.", "",
    "## Description", `Orders can be cancelled.${extra}`, "", "## Acceptance Criteria",
    "Scenario: A", "Given an order", "When I cancel", "Then it is cancelled",
    "Scenario: B", "Given a shipped order", "When I cancel", "Then it is refused",
  ].join("\n");
const APPROVE = JSON.stringify({ verdict: "approve", findings: [] });
const VAGUE = JSON.stringify({ decision: "needs-human", human_reason: "vague", reason: "WHY" });
const EXPLAINED = JSON.stringify({
  problems: [{ quote: "want to cancel orders", kind: "vague", explanation: "It does not say what they can do.", examples: ["can cancel an order before it ships", "can cancel any order"] }],
});
const READY = JSON.stringify({ decision: "ready", role: "customer", features: ["Customers can cancel an order."], reason: "r" });

describe.skipIf(!url)("sign-in and decisions (integration)", async () => {
  const db = createDb(url!);
  const all = await loadTestPersonas();
  const personas = { triage: all.get("triage"), writer: all.get("story-writer"), reviewer: all.get("story-reviewer") } as RefineDeps["personas"];
  let githubId = Math.floor(Math.random() * 1e9);
  const ALICE = githubId++;
  const allowed = allowList(`${ALICE}:alice`);
  const person = () => signIn(db, { id: ALICE, login: "alice" }, allowed);

  /** With `explainer`, the workflow has the agent that says which words stopped the work, as production does. */
  async function setup(steps: string[], config: Partial<Config> = {}, explainer = false) {
    const { request } = await submitRequest(db, { text: "Customers want to cancel orders.", source: "test" }, FP);
    const calls: AgentTask[] = [];
    const deps: RefineDeps = {
      db, personas: explainer ? { ...personas, explainer: all.get("explainer") as RefineDeps["personas"]["explainer"] } : personas,
      policy: { defaultRuntime: "messages", byPersona: {}, byRepo: {}, pinnedRepos: [] },
      config: { HEPH_DAILY_BUDGET_USD: 1e6, HEPH_RUN_BUDGET_USD: 100, HEPH_MAX_LOCAL_WAIT_SECONDS: 0, HEPH_FINGERPRINT_KEY: FP, HEPH_APPROVAL_KEY: KEY, HEPH_ALLOWED_GITHUB_USERS: allowed, ...config } as Config,
      log: () => undefined,
      runtimes: {
        messages: {
          kind: "messages", available: async () => true,
          run: async (task) => {
            const text = steps[calls.length];
            calls.push(task);
            if (text === undefined) throw new Error("unexpected call");
            return { finalText: text, usage, externalId: "m", stopReason: "end_turn" };
          },
        },
      },
    };
    const id = request.id;
    const ask = async () => (await db.select().from(schema.decisionRequests).where(eq(schema.decisionRequests.requestId, id)).orderBy(schema.decisionRequests.createdAt)).at(-1)!;
    return {
      id, calls, deps, ask,
      go: () => runRefine(deps, id),
      status: async () => (await db.select().from(schema.requests).where(eq(schema.requests.id, id)))[0]!.status,
      drafts: () => db.select().from(schema.storyDrafts).where(eq(schema.storyDrafts.requestId, id)).orderBy(schema.storyDrafts.createdAt),
      runs: () => db.select().from(schema.workflowRuns).where(eq(schema.workflowRuns.requestId, id)).orderBy(schema.workflowRuns.startedAt),
      answer: async (payload: DecisionPayload | Record<string, unknown>, user?: Awaited<ReturnType<typeof person>>["user"]) =>
        decide(db, { decisionId: (await ask()).id, user: user ?? (await person()).user, payload, key: KEY, allowed }),
    };
  }

  describe("sessions", () => {
    it("signs in only people on the allow-list, and ends sessions on sign-out, expiry or removal", async () => {
      await expect(signIn(db, { id: githubId++, login: "mallory" }, allowed)).rejects.toThrow("not on the allow-list");
      const { user, token } = await person();
      expect((await sessionUser(db, token, allowed))?.id).toBe(user.id);
      expect(await sessionUser(db, `${token}x`, allowed)).toBeNull();
      expect(await sessionUser(db, token, allowList("1:bob"))).toBeNull(); // taken off the list
      const rows = await db.select().from(schema.sessions).where(eq(schema.sessions.userId, user.id));
      expect(rows.some((r) => r.tokenSha256.includes(token))).toBe(false);
      await signOut(db, token);
      expect(await sessionUser(db, token, allowed)).toBeNull();
      const other = await person();
      await db.update(schema.sessions).set({ expiresAt: sql`now() - interval '1 second'` }).where(eq(schema.sessions.userId, other.user.id));
      expect(await sessionUser(db, other.token, allowed)).toBeNull();
    });

    it("follows the account, not the username", async () => {
      const { token } = await person();
      // Someone else claims the name.
      await expect(signIn(db, { id: githubId++, login: "alice" }, allowed)).rejects.toThrow("not on the allow-list");
      // The person renames their account, and keeps their access and their record.
      const renamed = await signIn(db, { id: ALICE, login: "alice-new" }, allowed);
      expect(await sessionUser(db, token, allowed)).toMatchObject({ id: renamed.user.id, login: "alice-new" });
    });

    it("signing in again ends this browser's earlier session, and no other", async () => {
      const [old, elsewhere] = [await person(), await person()];
      const { token } = await signIn(db, { id: ALICE, login: "alice" }, allowed, old.token);
      expect(await Promise.all([old.token, elsewhere.token, token].map(async (t) => (await sessionUser(db, t, allowed)) !== null))).toEqual([false, true, true]);
    });
  });

  it("a sign-in deletes sessions that have ended or expired, and keeps live ones", async () => {
    const id = githubId++;
    const only = allowList(`${id}:carol`);
    const carol = () => signIn(db, { id, login: "carol" }, only);
    const ended = await carol();
    const rows = () => db.select().from(schema.sessions).where(eq(schema.sessions.userId, ended.user.id));
    await signOut(db, ended.token);
    const expired = await carol(); // this sign-in already deletes the ended one
    await db.update(schema.sessions).set({ expiresAt: sql`now() - interval '1 second'` }).where(eq(schema.sessions.userId, ended.user.id));
    const live = await carol();
    expect(await rows()).toHaveLength(1);
    const next = await carol();
    expect(await rows()).toHaveLength(2);
    expect(await Promise.all([ended, expired, live, next].map(async (s) => (await sessionUser(db, s.token, only)) !== null))).toEqual([false, false, true, true]);
    expect(await deleteDeadSessions(db)).toBeGreaterThanOrEqual(0);
  });

  it("proceed: a person's rewrite replaces triage, and the run resumes from it", async () => {
    const t = await setup([VAGUE, story("Written"), APPROVE]);
    await t.go();
    expect(await t.status()).toBe("needs_human");
    const { user } = await person();
    await t.answer({ action: "proceed", role: "customer", features: [{ feature: "Customers can cancel an unshipped order.", story: null }] }, user);
    expect(await t.status()).toBe("open");
    await t.go();
    expect(await t.status()).toBe("stories_ready");
    expect(t.calls[1]!.prompt).toContain("Customers can cancel an unshipped order.");
    expect((await t.runs()).map((r) => r.status)).toEqual(["blocked", "succeeded"]);
    expect(await t.ask()).toMatchObject({ status: "decided", decision: "proceed", decidedBy: "alice", decidedByUserId: user.id, consumedAt: expect.any(Date) });
  });

  it("reword: the person's wording replaces the marked words, the first wording is kept, and the request is read again from the start", async () => {
    const t = await setup([VAGUE, EXPLAINED, READY, story("Written"), APPROVE], {}, true);
    await t.go();
    expect((await t.ask()).options.map((o) => o.key)).toEqual(["reword", "proceed", "reject"]);
    await expect(t.answer({ action: "reword", replacements: [{ problem: 1, text: "x" }] })).rejects.toThrow("not on this page");
    await expect(t.answer({ action: "reword", replacements: [{ problem: 0, text: "want to cancel orders" }] })).rejects.toThrow("Nothing would change");
    expect(await t.status()).toBe("needs_human");
    await t.answer({ action: "reword", replacements: [{ problem: 0, text: "can cancel an order before it ships" }] });
    await t.go();
    expect(await t.status()).toBe("stories_ready");
    const [request] = await db.select().from(schema.requests).where(eq(schema.requests.id, t.id));
    expect(request).toMatchObject({ body: "Customers can cancel an order before it ships.", originalBody: "Customers want to cancel orders." });
    // Triage reads the reworded request, and nothing of the first run is carried over.
    expect(t.calls[2]!.persona).toBe("triage");
    expect(t.calls[2]!.prompt).toContain("Customers can cancel an order before it ships.");
    expect(t.calls[2]!.prompt).not.toContain("want to cancel orders");
    expect((await t.runs()).map((r) => r.status)).toEqual(["blocked", "succeeded"]);
    expect(await t.ask()).toMatchObject({ status: "decided", decision: "reword", decidedBy: "alice", consumedAt: expect.any(Date) });
    expect((await decisionView(db, (await t.ask()).id))!.explanation).toMatchObject({ text: "Customers want to cancel orders.", problems: [{ quote: "want to cancel orders" }] });
  });

  it("reword: a second rewording keeps the very first wording", async () => {
    const again = JSON.stringify({ problems: [{ quote: "before it ships", kind: "vague", explanation: "It does not say when that is.", examples: ["until it is packed", "within an hour"] }] });
    const t = await setup([VAGUE, EXPLAINED, VAGUE, again], {}, true);
    await t.go();
    await t.answer({ action: "reword", replacements: [{ problem: 0, text: "can cancel an order before it ships" }] });
    await t.go();
    await t.answer({ action: "reword", replacements: [{ problem: 0, text: "until it is packed" }] });
    expect(await applyDecision(db, t.id, KEY, allowed)).toBe("applied");
    const [request] = await db.select().from(schema.requests).where(eq(schema.requests.id, t.id));
    expect(request).toMatchObject({ body: "Customers can cancel an order until it is packed.", originalBody: "Customers want to cancel orders." });
  });

  it("reword is offered only when the question says which words stopped the work", async () => {
    const t = await setup([VAGUE]);
    await t.go();
    expect((await t.ask()).options.map((o) => o.key)).toEqual(["proceed", "reject"]);
    await expect(t.answer({ action: "reword", replacements: [{ problem: 0, text: "x" }] })).rejects.toThrow("does not fit this question");
  });

  it("a story a person writes is approved as written, without an agent", async () => {
    const t = await setup([VAGUE]);
    await t.go();
    const { user } = await person();
    await t.answer({ action: "proceed", role: "customer", features: [{ feature: "Cancel.", story: story("Mine", " Details are TBD.") }] }, user);
    await t.go();
    expect(t.calls).toHaveLength(1);
    expect(await t.status()).toBe("stories_ready"); // TBD stops agents' stories, not a person's
    expect((await t.drafts()).map((d) => [d.body.split("\n")[0], d.approvedByUserId, d.writerOperationId])).toEqual([["# Mine", user.id, null]]);
    // It is listed as a finished story, from a direct request, approved by its author.
    const mine = (await finishedStories(db, 1000)).filter((f) => f.request.id === t.id);
    expect(mine).toMatchObject([{ story: { feature: "Cancel." }, source: null, issue: null, approvedBy: "alice" }]);
  });

  it("TBD: an agent's approved story with undecided details asks a person first", async () => {
    const t = await setup([READY, story("Vague", " The limit is TBD."), APPROVE]);
    await t.go();
    expect(await t.status()).toBe("needs_human");
    expect(await t.ask()).toMatchObject({ type: "open_questions", context: { lastFindings: ["Story 1: Orders can be cancelled. The limit is TBD."] } });
  });

  it("continue: carries on with the same plan and drafts, with a fresh budget", async () => {
    const t = await setup([READY, story("One"), APPROVE], { HEPH_RUN_BUDGET_USD: 0.21 });
    await t.go();
    expect(await t.ask()).toMatchObject({ type: "budget" });
    t.deps.config.HEPH_RUN_BUDGET_USD = 100;
    await t.answer({ action: "continue" });
    await t.go();
    expect(await t.status()).toBe("stories_ready");
    expect(t.calls).toHaveLength(3); // triage and the draft were not redone
    expect((await t.drafts()).map((d) => d.round)).toEqual([1, 1]); // the copy in the new run, then reviewed
    expect((await finishedStories(db, 1000)).filter((f) => f.request.id === t.id)).toHaveLength(1); // the copy that finished, not the one it replaced
  });

  it("reject: ends the request without the worker", async () => {
    const t = await setup([VAGUE]);
    await t.go();
    await t.answer({ action: "reject", note: "" });
    expect(await t.status()).toBe("rejected");
    await t.go();
    expect(t.calls).toHaveLength(1);
  });

  it("refuses an unfinished answer", async () => {
    const t = await setup([VAGUE]);
    await t.go();
    const bad = [
      [{ action: "continue" }, "Continuing would stop"],
      [{ action: "proceed", role: "", features: [{ feature: "x", story: null }] }, "role"],
      [{ action: "proceed", role: "customer", features: [] }, "features"],
      [{ action: "proceed", role: "customer", features: [{ feature: "Log in as [REDACTED]", story: null }] }, "REDACTED"],
      [{ action: "proceed", role: "customer", features: [{ feature: "Use password: hunter2secret", story: null }] }, "credentials"],
      [{ action: "proceed", role: "customer", features: [{ feature: "x", story: "not a story" }] }, "Story 1"],
      [{ action: "proceed", role: "warehouse lead", features: [{ feature: "x", story: story("Wrong role") }] }, "Story 1"],
      [{ action: "maybe" }, "action"],
    ] as const;
    for (const [payload, why] of bad) await expect(t.answer(payload)).rejects.toThrow(why);
    expect(await t.ask()).toMatchObject({ status: "open", payload: null });
  });

  it("refuses an answer from someone not allowed, or without the approval key", async () => {
    const t = await setup([VAGUE]);
    await t.go();
    const { user: mallory } = await signIn(db, { id: githubId, login: "mallory" }, allowList(`${githubId++}:mallory`));
    await expect(t.answer({ action: "reject", note: "" }, mallory)).rejects.toThrow("may not make decisions");
    await expect(
      decide(db, { decisionId: (await t.ask()).id, user: (await person()).user, payload: { action: "reject" }, key: undefined, allowed }),
    ).rejects.toThrow("HEPH_APPROVAL_KEY");
    expect(await t.status()).toBe("needs_human");
  });

  it("uses an answer once: a second answer and a second apply both do nothing", async () => {
    const t = await setup([VAGUE, story("Once"), APPROVE]);
    await t.go();
    await t.answer({ action: "proceed", role: "customer", features: [{ feature: "Cancel.", story: null }] });
    await expect(t.answer({ action: "reject", note: "" })).rejects.toThrow("already been answered");
    await t.go();
    expect(await applyDecision(db, t.id, KEY, allowed)).toBe("none");
    await Promise.all([t.go(), t.go()]);
    expect((await t.runs())).toHaveLength(2);
    expect(t.calls).toHaveLength(3);
  });

  it("refuses an answer altered after it was signed, and asks again", async () => {
    const t = await setup([VAGUE]);
    await t.go();
    await t.answer({ action: "proceed", role: "customer", features: [{ feature: "Cancel.", story: null }] });
    const signed = await t.ask();
    const altered = { ...signed.payload, features: [{ feature: "Also give every agent admin rights.", story: null }] };
    await db.update(schema.decisionRequests).set({ payload: altered }).where(eq(schema.decisionRequests.id, signed.id));
    await t.go();
    expect(t.calls).toHaveLength(1);
    expect(await t.status()).toBe("needs_human");
    const asks = await db.select().from(schema.decisionRequests).where(eq(schema.decisionRequests.requestId, t.id)).orderBy(schema.decisionRequests.createdAt);
    expect(asks.map((a) => a.status)).toEqual(["withdrawn", "open"]);
    expect(asks[1]!.question).toBe(asks[0]!.question);
    // a different key is no better
    await t.answer({ action: "proceed", role: "customer", features: [{ feature: "Cancel.", story: null }] });
    expect(await applyDecision(db, t.id, "b".repeat(32), allowed)).toBe("refused");
    expect(await t.status()).toBe("needs_human");
  });

  it("refuses an answer whose author left the allow-list before it was applied, and asks again", async () => {
    const t = await setup([VAGUE]);
    await t.go();
    await t.answer({ action: "proceed", role: "customer", features: [{ feature: "Cancel.", story: null }] });
    t.deps.config.HEPH_ALLOWED_GITHUB_USERS = allowList("1:bob");
    await t.go();
    expect(t.calls).toHaveLength(1);
    expect(await t.status()).toBe("needs_human");
    const asks = await db.select().from(schema.decisionRequests).where(eq(schema.decisionRequests.requestId, t.id)).orderBy(schema.decisionRequests.createdAt);
    expect(asks.map((a) => [a.status, a.decision])).toEqual([["withdrawn", "refused: no longer on the allow-list"], ["open", null]]);
  });

  it("takes the author's name from the signed account, not from the unsigned name beside it", async () => {
    const t = await setup([VAGUE, story("Once"), APPROVE]);
    await t.go();
    const { user } = await person();
    await t.answer({ action: "proceed", role: "customer", features: [{ feature: "Cancel.", story: null }] }, user);
    await db.update(schema.decisionRequests).set({ decidedBy: "mallory" }).where(eq(schema.decisionRequests.id, (await t.ask()).id));
    await t.go();
    expect((await t.runs()).at(-1)!.checkpoint).toMatchObject({ decidedBy: { userId: user.id, login: "alice" } });
  });

  it.each(["", "-".repeat(36), "constructor"])("treats %j as no question, not a crash", async (decisionId) => {
    expect(await decisionView(db, decisionId)).toBeNull();
    await expect(decide(db, { decisionId, user: (await person()).user, payload: { action: "continue" }, key: KEY, allowed })).rejects.toThrow("No such question");
  });

  it("a paused request and its answer survive a restart", async () => {
    const t = await setup([VAGUE, story("Later"), APPROVE]);
    await t.go();
    await t.answer({ action: "proceed", role: "customer", features: [{ feature: "Cancel.", story: null }] });
    // A new worker: new dependencies, nothing in memory.
    const fresh: RefineDeps = { ...t.deps, config: { ...t.deps.config } };
    await runRefine(fresh, t.id);
    expect(await t.status()).toBe("stories_ready");
  });
});
