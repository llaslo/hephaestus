/** From an approved PRD to proposed issues: one story request per requirement, G2, and publishing, against a real PostgreSQL. */
import { describe, expect, it } from "vitest";
import {
  advanceBriefs, allowList, briefEpics, briefStories, createDb, decide, eq, finishedStories, finishedStory, schema, signIn, storyMarker, submitRequest,
  type AgentTask, type Config, type DecisionPayload, type Prd,
} from "@hephaestus/core";
import { loadTestPersonas } from "./personas.js";
import { runIntake, type IntakeDeps } from "../src/flows/intake.js";
import { runRefine, type RefineDeps } from "../src/flows/refine.js";

const url = process.env.DATABASE_URL;
const FP = "f".repeat(32);
const KEY = "a".repeat(32);
const REPO = "acme/shop";
const usage = { inputTokens: 1000, outputTokens: 500, cacheReadTokens: 0, cacheWrite5mTokens: 0, cacheWrite1hTokens: 0 };

const R1 = "Customers can cancel an order before it ships.";
const R2 = "Customers can see why an order was cancelled.";
const PRD: Prd = {
  title: "Order cancellation", problem: "Customers cannot cancel.", users: ["customer"],
  requirements: [{ id: "R1", text: R1 }, { id: "R2", text: R2 }], out_of_scope: [], open_questions: [],
};
const story = (title: string) =>
  [
    `# ${title}`, "", "As a customer, I want to cancel an order so that I am not charged.", "",
    "## Description", "Orders can be cancelled.", "", "## Acceptance Criteria",
    "Scenario: A", "Given an order", "When I cancel", "Then it is cancelled",
    "Scenario: B", "Given a shipped order", "When I cancel", "Then it is refused",
  ].join("\n");
const ready = (feature: string) => JSON.stringify({ decision: "ready", role: "customer", features: [feature], reason: "One." });
const SPLIT = JSON.stringify({ decision: "split", role: "customer", features: ["Cancel from the order page.", "Cancel from the email."], reason: "Two." });
const VAGUE = JSON.stringify({ decision: "needs-human", human_reason: "vague", reason: "WHY" });
const APPROVE = JSON.stringify({ verdict: "approve", findings: [] });

describe.skipIf(!url)("approved PRD to proposed issues (integration)", async () => {
  const db = createDb(url!);
  const all = await loadTestPersonas();
  let githubId = Math.floor(Math.random() * 1e9);
  const allowed = allowList(`${githubId}:alice`);
  const person = () => signIn(db, { id: githubId, login: "alice" }, allowed);

  /** A brief whose PRD a person has approved. `agents` are the replies each requirement's request will get, in order. */
  async function setup(opts: { text?: string } = {}) {
    const replies: string[] = [];
    const calls: AgentTask[] = [];
    /** GitHub, as far as publishing goes: issues found again by their marker. */
    const github = { issues: [] as { number: number; title: string; body: string; label: string }[], failAfterCreating: 0, calls: 0 };
    const base = {
      db,
      policy: { defaultRuntime: "messages" as const, byPersona: {}, byRepo: {}, pinnedRepos: [] },
      config: {
        HEPH_DAILY_BUDGET_USD: 1e6, HEPH_RUN_BUDGET_USD: 100, HEPH_MAX_LOCAL_WAIT_SECONDS: 0, HEPH_FINGERPRINT_KEY: FP, HEPH_APPROVAL_KEY: KEY,
        HEPH_ALLOWED_GITHUB_USERS: allowed, HEPH_REPOS: [REPO], HEPH_PROPOSED_LABEL: "factory:proposed", HEPH_APPROVED_LABEL: "factory:approved",
      } as Config,
      log: () => undefined,
      runtimes: {
        messages: {
          kind: "messages" as const, available: async () => true,
          run: async (task: AgentTask) => {
            calls.push(task);
            const finalText = replies.shift();
            if (finalText === undefined) throw new Error(`unexpected call to ${task.persona}`);
            return { finalText, usage, externalId: "m", stopReason: "end_turn" };
          },
        },
      },
    };
    const intake: IntakeDeps = {
      ...base,
      personas: { analyst: all.get("intake-analyst"), auditor: all.get("requirements-auditor") } as IntakeDeps["personas"],
      issues: {
        async proposeIssue(repo, issue) {
          github.calls++;
          expect(repo).toBe(REPO);
          let found = github.issues.find((i) => i.body.includes(issue.marker));
          if (!found) github.issues.push((found = { number: 100 + github.issues.length, title: issue.title, body: issue.body, label: issue.label }));
          if (github.failAfterCreating-- > 0) throw new Error("connection lost after the issue was made");
          return { number: found.number };
        },
      },
    };
    const refine: RefineDeps = { ...base, personas: { triage: all.get("triage"), writer: all.get("story-writer"), reviewer: all.get("story-reviewer") } as RefineDeps["personas"] };

    const { request } = await submitRequest(db, { text: opts.text ?? "Customers want to cancel orders.", source: "test", workflow: "intake", repo: REPO }, FP);
    const id = request.id;
    const answerTo = async (requestId: string, payload: DecisionPayload) => {
      const ask = (await db.select().from(schema.decisionRequests).where(eq(schema.decisionRequests.requestId, requestId)).orderBy(schema.decisionRequests.createdAt)).at(-1)!;
      return decide(db, { decisionId: ask.id, user: (await person()).user, payload, key: KEY, allowed });
    };
    replies.push(JSON.stringify({ action: "draft", prd: PRD }), APPROVE);
    await runIntake(intake, id);
    await answerTo(id, { action: "approve_prd", prd: PRD });
    await runIntake(intake, id);
    calls.length = 0;

    const children = async () => (await briefStories(db, id)).map((i) => i.request!);
    return {
      id, calls, github, intake, answerTo, children,
      status: async () => (await db.select().from(schema.requests).where(eq(schema.requests.id, id)))[0]!.status,
      ask: async () => (await db.select().from(schema.decisionRequests).where(eq(schema.decisionRequests.requestId, id)).orderBy(schema.decisionRequests.createdAt)).at(-1)!,
      /** Run one requirement's request through the story workflow with these agent replies. */
      write: async (index: number, ...agents: string[]) => {
        replies.push(...agents);
        await runRefine(refine, (await children())[index]!.id);
        expect(replies).toEqual([]);
      },
      /** What the worker does on each poll: move approved briefs along, then run this one if it was reopened. */
      poll: async () => {
        const reopened = (await advanceBriefs(db)).includes(id);
        await runIntake(intake, id);
        return reopened;
      },
    };
  }

  it("approval gives each requirement a request of its own, carrying the brief's repository and removed credentials", async () => {
    const t = await setup({ text: "Customers want to cancel orders. Test login password: hunter2secret" });
    expect(await t.status()).toBe("writing");
    const [brief] = await db.select().from(schema.requests).where(eq(schema.requests.id, t.id));
    expect(await t.children()).toMatchObject([R1, R2].map((body) => ({
      body, workflow: "refine", status: "open", source: "prd", repo: REPO, parentRequestId: t.id,
      secretFingerprints: brief!.secretFingerprints, secretKeyId: brief!.secretKeyId,
    })));
    expect(brief!.secretFingerprints).toHaveLength(1);
    // The story agents see the requirement alone.
    await t.write(0, ready(R1), story("Cancel"), APPROVE);
    expect(t.calls[0]!.prompt).toContain(R1);
    expect(t.calls[0]!.prompt).not.toContain(R2);
    expect(t.calls[0]!.prompt).not.toContain("Customers want to cancel orders.");
  });

  it("publishes every story as a proposed issue once all requirements have theirs, and traces each back", async () => {
    const t = await setup();
    await t.write(0, SPLIT, story("Cancel on the page"), APPROVE, story("Cancel by email"), APPROVE);
    expect(await t.poll()).toBe(false); // R2 is not finished
    expect(t.github.issues).toEqual([]);
    // R1's stories are finished and can be read before anything is published.
    const mine = async () => (await finishedStories(db, 1000)).filter((f) => f.source?.briefId === t.id).reverse();
    expect((await mine()).map((f) => [f.source!.ref, f.source!.prdTitle, f.story.feature, f.issue])).toEqual([
      ["R1", "Order cancellation", "Cancel from the order page.", null], ["R1", "Order cancellation", "Cancel from the email.", null],
    ]);
    await t.write(1, ready(R2), story("See the reason"), APPROVE);
    t.calls.length = 0;
    expect(await t.poll()).toBe(true);

    expect(await t.status()).toBe("published");
    expect(t.calls).toEqual([]); // publishing uses no agent
    const [first, second] = await t.children();
    expect(t.github.issues.map((i) => [i.number, i.title, i.label])).toEqual([
      [100, "Cancel on the page", "factory:proposed"], [101, "Cancel by email", "factory:proposed"], [102, "See the reason", "factory:proposed"],
    ]);
    const body = t.github.issues[1]!.body;
    expect(body.startsWith("As a customer, I want to cancel an order")).toBe(true);
    expect(body).toContain('Proposed by Hephaestus from requirement R1 of the PRD "Order cancellation".');
    expect(body.endsWith(storyMarker(first!.id, 1))).toBe(true);
    expect(t.github.issues[2]!.body).toContain(`requirement R2 of`);
    expect(t.github.issues[2]!.body.endsWith(storyMarker(second!.id, 0))).toBe(true);

    const traced = await briefStories(db, t.id);
    expect(traced.map((i) => [i.requirement.ref, i.stories.map((s) => s.issue && [s.issue.ref, s.issue.approved, s.issue.labels])])).toEqual([
      ["R1", [[`github:${REPO}#100`, false, ["factory:proposed"]], [`github:${REPO}#101`, false, ["factory:proposed"]]]],
      ["R2", [[`github:${REPO}#102`, false, ["factory:proposed"]]]],
    ]);
    expect((await mine()).map((f) => [f.source!.ref, f.issue?.number]).sort()).toEqual([["R1", 100], ["R1", 101], ["R2", 102]]);
    const one = (await mine()).find((f) => f.issue?.number === 102)!;
    expect(await finishedStory(db, one.story.id)).toMatchObject({ story: { id: one.story.id }, request: { body: R2 }, issue: { number: 102 }, approvedBy: null });
    expect(await finishedStory(db, "not-an-id")).toBeNull();
    expect(await t.poll()).toBe(false); // finished: nothing more is published
    expect(t.github.calls).toBe(3);
  });

  it("a failure halfway never makes a second issue, even when GitHub made the issue before failing", async () => {
    const t = await setup();
    await t.write(0, ready(R1), story("One"), APPROVE);
    await t.write(1, ready(R2), story("Two"), APPROVE);
    t.github.failAfterCreating = 1;
    await t.poll();
    expect(await t.status()).toBe("open"); // paused, to be tried again
    expect(t.github.issues).toHaveLength(1);
    await t.poll();
    expect(await t.status()).toBe("published");
    expect(t.github.issues.map((i) => i.title)).toEqual(["One", "Two"]);
    expect((await briefStories(db, t.id)).flatMap((i) => i.stories.map((s) => s.issue?.number))).toEqual([100, 101]);
  });

  it("two workers publishing together make one set of issues", async () => {
    const t = await setup();
    await t.write(0, ready(R1), story("One"), APPROVE);
    await t.write(1, ready(R2), story("Two"), APPROVE);
    await advanceBriefs(db);
    await Promise.all([runIntake(t.intake, t.id), runIntake(t.intake, t.id), runIntake(t.intake, t.id)]);
    expect(t.github.calls).toBe(2);
    expect(await t.status()).toBe("published");
  });

  it("waits while a requirement's request needs a person", async () => {
    const t = await setup();
    await t.write(0, ready(R1), story("One"), APPROVE);
    await t.write(1, VAGUE);
    expect(await t.poll()).toBe(false);
    expect(await t.status()).toBe("writing");
    expect((await briefStories(db, t.id)).map((i) => i.askId !== null)).toEqual([false, true]);
    // The person rewrites it, and the brief then publishes both.
    await t.answerTo((await t.children())[1]!.id, { action: "proceed", role: "customer", features: [{ feature: "Customers see the cancellation reason on the order page.", story: null }] });
    await t.write(1, story("Two"), APPROVE);
    expect(await t.poll()).toBe(true);
    expect(t.github.issues.map((i) => i.title)).toEqual(["One", "Two"]);
  });

  it("G2: a requirement without a story stops publishing until a person says to publish without it", async () => {
    const t = await setup();
    await t.write(0, ready(R1), story("One"), APPROVE);
    await t.write(1, VAGUE);
    await t.answerTo((await t.children())[1]!.id, { action: "reject", note: "" });
    expect(await t.poll()).toBe(true);
    expect(await t.status()).toBe("needs_human");
    expect(t.github.issues).toEqual([]);
    expect(await t.ask()).toMatchObject({
      type: "untraced", status: "open", context: { untraced: ["R2"], lastFindings: ["R2 has no story: a person rejected it"] },
      options: [{ key: "continue", label: "Publish the other stories without them" }, { key: "reject" }],
    });
    await t.answerTo(t.id, { action: "continue" });
    await t.poll();
    expect(await t.status()).toBe("published");
    expect(t.github.issues.map((i) => i.title)).toEqual(["One"]);
  });

  it("G2: with no story at all there is nothing to publish, and the only answer is to reject", async () => {
    const t = await setup();
    for (const index of [0, 1]) {
      await t.write(index, VAGUE);
      await t.answerTo((await t.children())[index]!.id, { action: "reject", note: "" });
    }
    await t.poll();
    expect(await t.ask()).toMatchObject({ type: "no_stories", options: [{ key: "reject" }], context: { untraced: ["R1", "R2"] } });
    await expect(t.answerTo(t.id, { action: "continue" })).rejects.toThrow("Continuing would stop");
    await t.answerTo(t.id, { action: "reject", note: "" });
    expect(await t.status()).toBe("rejected");
    expect(t.github.calls).toBe(0);
  });

  it("an answer to a different question does not waive G2", async () => {
    const t = await setup();
    await t.write(0, ready(R1), story("One"), APPROVE);
    await t.write(1, VAGUE);
    await t.answerTo((await t.children())[1]!.id, { action: "reject", note: "" });
    await advanceBriefs(db);
    // The run fails three times before it reaches G2, so the brief stops for an internal error.
    const broken = { ...t.intake, config: { ...t.intake.config, HEPH_FINGERPRINT_KEY: undefined } as Config };
    await db.update(schema.requests).set({ secretFingerprints: [{ kind: "password", hmac: "x", length: 1 }] as never, secretKeyId: "other" }).where(eq(schema.requests.id, t.id));
    for (let i = 0; i < 3; i++) await runIntake(broken, t.id);
    expect((await t.ask()).type).toBe("internal_error");
    await db.update(schema.requests).set({ secretFingerprints: [], secretKeyId: null }).where(eq(schema.requests.id, t.id));
    await t.answerTo(t.id, { action: "continue" });
    await t.poll();
    expect((await t.ask()).type).toBe("untraced"); // still asked
    expect(t.github.calls).toBe(0);
  });

  it("an approved brief from before this step gets its story requests on the next poll, once", async () => {
    const t = await setup();
    await db.delete(schema.requests).where(eq(schema.requests.parentRequestId, t.id));
    expect((await t.children()).map((c) => c)).toEqual([null, null]);
    await Promise.all([t.poll(), t.poll()]);
    await t.poll();
    expect(await db.select({ body: schema.requests.body }).from(schema.requests).where(eq(schema.requests.parentRequestId, t.id)).orderBy(schema.requests.body)).toEqual([{ body: R1 }, { body: R2 }]);
    expect(await t.status()).toBe("writing");
  });

  it("recorded epics group a PRD's requirements and their stories, in the epics' order", async () => {
    const t = await setup();
    expect(await briefEpics(db, t.id)).toEqual([]); // nothing plans epics yet
    const reqs = (await briefStories(db, t.id)).map((i) => i.requirement);
    // The second requirement is in the first epic, so the order is the epics', not the PRD's.
    const [reasons, cancelling] = await db
      .insert(schema.epics)
      .values([{ requestId: t.id, position: 0, title: "Reasons", summary: "Why an order went." }, { requestId: t.id, position: 1, title: "Cancelling", summary: "Cancel an order." }])
      .returning();
    await db.update(schema.requirements).set({ epicId: reasons!.id }).where(eq(schema.requirements.id, reqs[1]!.id));
    await db.update(schema.requirements).set({ epicId: cancelling!.id }).where(eq(schema.requirements.id, reqs[0]!.id));
    await t.write(0, SPLIT, story("Cancel on the page"), APPROVE, story("Cancel by email"), APPROVE);
    await t.write(1, VAGUE);

    const grouped = await briefEpics(db, t.id);
    expect(grouped.map((e) => [e.epic.title, e.issue, e.items.map((i) => [i.requirement?.ref, i.request?.status, i.stories.map((s) => s.feature), i.askId !== null])])).toEqual([
      ["Reasons", null, [["R2", "needs_human", [], true]]],
      ["Cancelling", null, [["R1", "stories_ready", ["Cancel from the order page.", "Cancel from the email."], false]]],
    ]);
    const mine = (await finishedStories(db, 1000)).filter((f) => f.source?.briefId === t.id);
    expect(mine.map((f) => f.epic)).toEqual([1, 2].map(() => ({ id: cancelling!.id, title: "Cancelling", briefId: t.id })));
    await expect(db.insert(schema.epics).values({ requestId: t.id, position: 1, title: "Again", summary: "s" })).rejects.toThrow();
  });

  it("an epic with no PRD behind it has one request of its own, and never a second", async () => {
    const { request: brief } = await submitRequest(db, { text: "Let customers cancel an order.", source: "test", workflow: "intake", repo: REPO }, FP);
    const [epic] = await db.insert(schema.epics).values({ requestId: brief.id, position: 0, title: "Cancel an order", summary: "Customers can cancel." }).returning();
    expect((await briefEpics(db, brief.id)).map((e) => e.items)).toEqual([[{ requirement: null, request: null, stories: [], askId: null }]]);
    const child = { body: brief.body, source: "epic", repo: REPO, workflow: "refine" as const, parentRequestId: brief.id, epicId: epic!.id };
    const [made] = await db.insert(schema.requests).values(child).returning();
    expect(await briefEpics(db, brief.id)).toMatchObject([{ epic: { id: epic!.id }, items: [{ requirement: null, request: { id: made!.id }, stories: [] }] }]);
    await expect(db.insert(schema.requests).values(child)).rejects.toThrow();
    expect(await briefStories(db, brief.id)).toEqual([]); // no PRD, so no requirements to trace
    await expect(db.update(schema.requests).set({ path: "other" as never }).where(eq(schema.requests.id, brief.id))).rejects.toThrow();
    await db.update(schema.requests).set({ path: "epic" }).where(eq(schema.requests.id, brief.id));
  });
});
