/**
 * From an approved PRD to proposed issues: epics, one story request per requirement, G2, and publishing.
 * And the epic path: a brief with no PRD, as one epic. Against a real PostgreSQL.
 */
import { describe, expect, it } from "vitest";
import {
  advanceBriefs, allowList, and, briefEpics, briefStories, briefView, createDb, decide, decisionView, epicMarker, eq, finishedStories, finishedStory, schema, signIn, storyMarker, submitRequest,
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
/** The explainer, pointing at these words of the person's text. */
const explained = (quote: string) => JSON.stringify({ problems: [{ quote, kind: "vague", explanation: "It does not say where.", examples: ["on the order page", "in the confirmation email"] }] });
const epic = (title: string, ...requirements: string[]) => ({ title, summary: `About ${title.toLowerCase()}.`, requirements });
/** One epic for both requirements, unless a test plans otherwise. */
const ONE_EPIC = [epic("Cancelling orders", "R1", "R2")];
/** The one epic of a brief that has no PRD. */
const THE_EPIC = epic("Cancel an order");
const BRIEF = "Let customers cancel an order before it ships, from the order page or from the confirmation email.";
/** For a test that publishes a brief many times over: far more database work than the default five seconds allows on a slow machine. */
const SLOW = 60_000;
const PROPOSED = ["factory:proposed"];
const EPIC = ["factory:proposed", "factory:epic"];

describe.skipIf(!url)("approved PRD to proposed issues (integration)", async () => {
  const db = createDb(url!);
  const all = await loadTestPersonas();
  let githubId = Math.floor(Math.random() * 1e9);
  const allowed = allowList(`${githubId}:alice`);
  const person = () => signIn(db, { id: githubId, login: "alice" }, allowed);

  /** A brief whose PRD a person has approved and whose epics are planned. With `path: "epic"`: a brief with no PRD, named as one epic. */
  async function setup(opts: { text?: string; epics?: ReturnType<typeof epic>[]; path?: "epic"; plans?: string[]; explainer?: boolean } = {}) {
    const replies: string[] = [];
    const calls: AgentTask[] = [];
    /** GitHub, as far as publishing goes: issues found again by their marker, and sub-issues attached once. */
    const github = {
      issues: [] as { number: number; title: string; body: string; labels: string[]; parent?: number }[],
      /** Calls that fail after doing their work, counted from the next one. */
      failAfterCreating: 0, failAfterAttaching: 0, failBeforeAttaching: 0,
      calls: 0, attached: 0,
      /** Each epic's number and title with its sub-issues' numbers, and any story left without a parent. */
      tree() {
        const parents = this.issues.filter((i) => i.labels.includes("factory:epic"));
        const orphans = this.issues.filter((i) => !parents.includes(i) && i.parent === undefined).map((i) => i.number);
        return [...parents.map((p) => [p.number, p.title, this.issues.filter((i) => i.parent === p.number).map((i) => i.number)]), ...(orphans.length ? [["no parent", orphans]] : [])];
      },
    };
    const base = {
      db,
      policy: { defaultRuntime: "messages" as const, byPersona: {}, byRepo: {}, pinnedRepos: [] },
      config: {
        HEPH_DAILY_BUDGET_USD: 1e6, HEPH_RUN_BUDGET_USD: 100, HEPH_MAX_LOCAL_WAIT_SECONDS: 0, HEPH_FINGERPRINT_KEY: FP, HEPH_APPROVAL_KEY: KEY,
        HEPH_ALLOWED_GITHUB_USERS: allowed, HEPH_REPOS: [REPO], HEPH_PROPOSED_LABEL: "factory:proposed", HEPH_APPROVED_LABEL: "factory:approved", HEPH_EPIC_LABEL: "factory:epic",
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
      personas: { analyst: all.get("intake-analyst"), auditor: all.get("requirements-auditor"), planner: all.get("epic-planner"), sizer: all.get("brief-sizer") } as IntakeDeps["personas"],
      issues: {
        async proposeIssue(repo, issue) {
          github.calls++;
          expect(repo).toBe(REPO);
          let found = github.issues.find((i) => i.body.includes(issue.marker));
          if (!found) github.issues.push((found = { number: 100 + github.issues.length, title: issue.title, body: issue.body, labels: issue.labels }));
          if (github.failAfterCreating-- > 0) throw new Error("connection lost after the issue was made");
          return { number: found.number };
        },
        async addSubIssue(repo, parent, child) {
          expect(repo).toBe(REPO);
          if (github.failBeforeAttaching-- > 0) throw new Error("connection lost before the sub-issue was attached");
          const found = github.issues.find((i) => i.number === child)!;
          expect(github.issues.find((i) => i.number === parent)!.labels).toContain("factory:epic");
          if (found.parent === undefined) github.attached++;
          else expect(found.parent).toBe(parent); // GitHub refuses a second parent
          found.parent = parent;
          if (github.failAfterAttaching-- > 0) throw new Error("connection lost after the sub-issue was attached");
        },
      },
    };
    const refine: RefineDeps = {
      ...base,
      personas: { triage: all.get("triage"), writer: all.get("story-writer"), reviewer: all.get("story-reviewer"), ...(opts.explainer ? { explainer: all.get("explainer") } : {}) } as RefineDeps["personas"],
    };

    const { request } = await submitRequest(db, { text: opts.text ?? "Customers want to cancel orders.", source: "test", workflow: "intake", repo: REPO, path: opts.path ?? "prd" }, FP);
    const id = request.id;
    const answerTo = async (requestId: string, payload: DecisionPayload) => {
      const ask = (await db.select().from(schema.decisionRequests).where(eq(schema.decisionRequests.requestId, requestId)).orderBy(schema.decisionRequests.createdAt)).at(-1)!;
      return decide(db, { decisionId: ask.id, user: (await person()).user, payload, key: KEY, allowed });
    };
    if (opts.path !== "epic") {
      replies.push(JSON.stringify({ action: "draft", prd: PRD }), APPROVE);
      await runIntake(intake, id);
      await answerTo(id, { action: "approve_prd", prd: PRD });
    }
    const planned = calls.length;
    replies.push(...(opts.plans ?? [JSON.stringify({ epics: opts.epics ?? (opts.path === "epic" ? [THE_EPIC] : ONE_EPIC) })]));
    await runIntake(intake, id);
    expect(replies).toEqual([]);
    const planning = calls.slice(planned);
    calls.length = 0;

    const children = async () =>
      opts.path === "epic" ? (await briefEpics(db, id)).flatMap((e) => e.items.map((i) => i.request!)) : (await briefStories(db, id)).map((i) => i.request!);
    return {
      id, calls, planning, github, intake, answerTo, children,
      status: async () => (await db.select().from(schema.requests).where(eq(schema.requests.id, id)))[0]!.status,
      ask: async () => (await db.select().from(schema.decisionRequests).where(eq(schema.decisionRequests.requestId, id)).orderBy(schema.decisionRequests.createdAt)).at(-1)!,
      /** Run one requirement's request through the story workflow with these agent replies. */
      write: async (index: number, ...agents: string[]) => {
        replies.push(...agents);
        await runRefine(refine, (await children())[index]!.id);
        expect(replies).toEqual([]);
      },
      /**
       * What the worker does on each poll: move approved briefs along, then run this one if it was reopened.
       * A person confirms the publish when asked, unless `confirm` is false.
       */
      poll: async (confirm = true) => {
        const reopened = (await advanceBriefs(db)).includes(id);
        await runIntake(intake, id);
        const [asked] = await db.select().from(schema.decisionRequests).where(and(eq(schema.decisionRequests.requestId, id), eq(schema.decisionRequests.type, "publish"), eq(schema.decisionRequests.status, "open")));
        if (asked && confirm) {
          await decide(db, { decisionId: asked.id, user: (await person()).user, payload: { action: "continue" }, key: KEY, allowed });
          await runIntake(intake, id);
        }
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
    // The epic first, then its stories, each attached to it.
    expect(t.github.issues.map((i) => [i.number, i.title, i.labels, i.parent])).toEqual([
      [100, "Cancelling orders", EPIC, undefined],
      [101, "Cancel on the page", PROPOSED, 100], [102, "Cancel by email", PROPOSED, 100], [103, "See the reason", PROPOSED, 100],
    ]);
    const [epics] = await briefEpics(db, t.id);
    expect(epics).toMatchObject({ epic: { title: "Cancelling orders" }, issue: { ref: `github:${REPO}#100`, kind: "epic", approved: false } });
    expect(t.github.issues[0]!.body).toBe(
      `About cancelling orders.\n\n## Requirements\n- **R1** ${R1}\n- **R2** ${R2}\n\n---\n` +
      'Proposed by Hephaestus from the PRD "Order cancellation". This is an epic: its stories are its sub-issues. Nothing is built from an epic, only from a story a person approves.\n' +
      epicMarker(epics!.epic.id),
    );
    const body = t.github.issues[2]!.body;
    expect(body.startsWith("As a customer, I want to cancel an order")).toBe(true);
    expect(body).toContain('Proposed by Hephaestus from requirement R1 of the PRD "Order cancellation", in the epic "Cancelling orders".');
    expect(body.endsWith(storyMarker(first!.id, 1))).toBe(true);
    expect(t.github.issues[3]!.body).toContain(`requirement R2 of`);
    expect(t.github.issues[3]!.body.endsWith(storyMarker(second!.id, 0))).toBe(true);

    const traced = await briefStories(db, t.id);
    expect(traced.map((i) => [i.requirement.ref, i.stories.map((s) => s.issue && [s.issue.ref, s.issue.kind, s.issue.approved, s.issue.labels])])).toEqual([
      ["R1", [[`github:${REPO}#101`, "story", false, PROPOSED], [`github:${REPO}#102`, "story", false, PROPOSED]]],
      ["R2", [[`github:${REPO}#103`, "story", false, PROPOSED]]],
    ]);
    expect((await mine()).map((f) => [f.source!.ref, f.issue?.number, f.epic?.title]).sort()).toEqual([["R1", 101, "Cancelling orders"], ["R1", 102, "Cancelling orders"], ["R2", 103, "Cancelling orders"]]);
    const one = (await mine()).find((f) => f.issue?.number === 103)!;
    expect(await finishedStory(db, one.story.id)).toMatchObject({ story: { id: one.story.id }, request: { body: R2 }, issue: { number: 103 }, approvedBy: null });
    expect(await finishedStory(db, "not-an-id")).toBeNull();
    expect(await t.poll()).toBe(false); // finished: nothing more is published
    expect([t.github.calls, t.github.attached]).toEqual([4, 3]);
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
    expect(t.github.issues.map((i) => i.title)).toEqual(["Cancelling orders", "One", "Two"]);
    expect((await briefStories(db, t.id)).flatMap((i) => i.stories.map((s) => s.issue?.number))).toEqual([101, 102]);
  });

  it("each epic is the parent of its own requirements' stories, in the epics' order", async () => {
    const t = await setup({ epics: [epic("Reasons", "R2"), epic("Cancelling", "R1")] });
    await t.write(0, SPLIT, story("Cancel on the page"), APPROVE, story("Cancel by email"), APPROVE);
    await t.write(1, ready(R2), story("See the reason"), APPROVE);
    await t.poll();
    expect(await t.status()).toBe("published");
    expect(t.github.tree()).toEqual([[100, "Reasons", [101]], [102, "Cancelling", [103, 104]]]);
    expect(t.github.issues[0]!.body).toContain(`## Requirements\n- **R2** ${R2}\n\n---`);
    expect(t.github.issues[3]!.body).toContain('from requirement R1 of the PRD "Order cancellation", in the epic "Cancelling".');
  });

  it("a failure at any point of publishing never makes a second epic, a second story or a second link", async () => {
    // Every call to GitHub fails once, before or after it did its work: 2 epics and 3 stories are 5 issues and 3 links.
    for (const point of ["failAfterCreating", "failBeforeAttaching", "failAfterAttaching"] as const) {
      for (let at = 0; at < (point === "failAfterCreating" ? 5 : 3); at++) {
        const t = await setup({ epics: [epic("Reasons", "R2"), epic("Cancelling", "R1")] });
        await t.write(0, SPLIT, story("Cancel on the page"), APPROVE, story("Cancel by email"), APPROVE);
        await t.write(1, ready(R2), story("See the reason"), APPROVE);
        // Let `at` calls through, then fail the next one.
        const real = t.intake.issues[point === "failAfterCreating" ? "proposeIssue" : "addSubIssue"].bind(t.intake.issues) as (...args: unknown[]) => Promise<unknown>;
        let seen = 0;
        (t.intake.issues as unknown as Record<string, unknown>)[point === "failAfterCreating" ? "proposeIssue" : "addSubIssue"] = (...args: unknown[]) => {
          if (seen++ === at) t.github[point] = 1;
          return real(...args);
        };
        await t.poll();
        expect(await t.status(), `${point} ${at}`).toBe("open");
        await t.poll();
        expect(await t.status(), `${point} ${at}`).toBe("published");
        expect(t.github.tree(), `${point} ${at}`).toEqual([[100, "Reasons", [101]], [102, "Cancelling", [103, 104]]]);
        expect(t.github.attached).toBe(3);
        const epics = await briefEpics(db, t.id);
        expect(epics.map((e) => [e.issue?.number, e.items.flatMap((i) => i.stories.map((s) => s.issue?.number))])).toEqual([[100, [101]], [102, [103, 104]]]);
      }
    }
  }, SLOW);

  it("an epic none of whose requirements has a story is not published, and an epic lists only the requirements that have one", async () => {
    const t = await setup({ epics: [epic("Reasons", "R2"), epic("Cancelling", "R1")] });
    await t.write(0, ready(R1), story("One"), APPROVE);
    await t.write(1, VAGUE);
    await t.answerTo((await t.children())[1]!.id, { action: "reject", note: "" });
    await t.poll(false);
    // The confirmation lists only the epic that will exist, and names the requirement left out.
    expect(await t.ask()).toMatchObject({ type: "publish", context: { plan: { epics: [{ title: "Cancelling", stories: ["One"] }], untraced: ["R2"] } } });
    await t.answerTo(t.id, { action: "continue" });
    await t.poll();
    expect(await t.status()).toBe("published");
    expect(t.github.tree()).toEqual([[100, "Cancelling", [101]]]);
    expect((await briefEpics(db, t.id)).map((e) => e.issue?.number)).toEqual([undefined, 100]);
  });

  it("two workers publishing together make one set of issues", async () => {
    const t = await setup();
    await t.write(0, ready(R1), story("One"), APPROVE);
    await t.write(1, ready(R2), story("Two"), APPROVE);
    await advanceBriefs(db);
    await runIntake(t.intake, t.id);
    await t.answerTo(t.id, { action: "continue" });
    await Promise.all([runIntake(t.intake, t.id), runIntake(t.intake, t.id), runIntake(t.intake, t.id)]);
    expect([t.github.calls, t.github.attached]).toEqual([3, 2]);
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
    expect(t.github.issues.map((i) => i.title)).toEqual(["Cancelling orders", "One", "Two"]);
  });

  it("rewording a requirement changes the PRD, which is approved again; then only that requirement is written again", async () => {
    const t = await setup({ explainer: true, epics: [epic("Cancelling", "R1"), epic("Reasons", "R2")] });
    await t.write(0, ready(R1), story("One"), APPROVE);
    await t.write(1, VAGUE, explained("see why an order was cancelled"));
    const [done, child] = await t.children();
    const NEW = "Customers can see the cancellation reason on the order page.";
    await t.answerTo(child!.id, { action: "reword", replacements: [{ problem: 0, text: "see the cancellation reason on the order page" }] });
    await t.write(1); // the worker applies the answer, and no agent runs

    // Nothing is rewritten yet: the brief asks for the changed PRD to be approved.
    expect((await t.children())[1]).toMatchObject({ status: "needs_human", body: R2, originalBody: null });
    expect(await t.status()).toBe("needs_human");
    const ask = await t.ask();
    expect(ask).toMatchObject({ type: "prd_change", status: "open", context: { prdVersion: 2, rerun: [child!.id] } });
    expect(ask.options.map((o) => o.key)).toEqual(["approve_prd", "reject"]);
    const view = (await decisionView(db, ask.id))!;
    expect(view.change).toEqual({ changes: [{ ref: "R2", before: R2, after: NEW }], editable: ["R2"], by: "alice" });
    expect(view.prd).toMatchObject({ version: 2, approvedAt: null, changedByUserId: expect.any(String) });
    const changed: Prd = { ...PRD, requirements: [{ id: "R1", text: R1 }, { id: "R2", text: NEW }] };
    expect(view.prd!.content).toEqual(changed);
    // The stories written so far still count, and the PRD in force is still the first.
    expect((await briefStories(db, t.id)).map((i) => [i.requirement.text, i.stories.length])).toEqual([[R1, 1], [R2, 0]]);
    expect((await briefView(db, t.id))!.inForce).toBe(true);

    // The other requirements are fixed: their stories stand.
    await expect(t.answerTo(t.id, { action: "approve_prd", prd: { ...changed, requirements: [...changed.requirements, { id: "R3", text: "Customers can undo it." }] } })).rejects.toThrow("cannot be added or removed");
    await expect(t.answerTo(t.id, { action: "approve_prd", prd: { ...changed, requirements: [{ id: "R1", text: "Anyone can cancel." }, changed.requirements[1]!] } })).rejects.toThrow("R1 cannot be changed here");
    await t.answerTo(t.id, { action: "approve_prd", prd: changed });
    expect(await t.poll()).toBe(false);
    expect(await t.status()).toBe("writing");
    const versions = await db.select().from(schema.prds).where(eq(schema.prds.requestId, t.id)).orderBy(schema.prds.version);
    expect(versions.map((v) => [v.version, v.approvedAt !== null, v.supersededAt !== null])).toEqual([[1, true, true], [2, true, false]]);

    // Each request follows its requirement, in the epic it was grouped into. Only the reworded one starts again.
    const items = await briefStories(db, t.id);
    expect(items.map((i) => [i.requirement.text, i.request!.id, i.request!.status, i.stories.length])).toEqual([[R1, done!.id, "stories_ready", 1], [NEW, child!.id, "open", 0]]);
    expect(items[1]!.request).toMatchObject({ body: NEW, originalBody: R2 });
    expect((await briefEpics(db, t.id)).map((e) => [e.epic.title, e.items.map((i) => i.requirement!.ref)])).toEqual([["Cancelling", ["R1"]], ["Reasons", ["R2"]]]);
    expect(t.planning).toHaveLength(1);
    t.calls.length = 0;
    await t.write(1, ready(NEW), story("Two"), APPROVE);
    expect(t.calls.map((c) => c.persona)).toEqual(["triage", "story-writer", "story-reviewer"]);
    expect(t.calls[0]!.prompt).toContain(NEW);
    expect(await t.poll()).toBe(true);
    expect(await t.status()).toBe("published");
    expect(t.github.tree()).toEqual([[100, "Cancelling", [101]], [102, "Reasons", [103]]]);
    expect(t.github.issues[2]!.body).toContain(`**R2** ${NEW}`);
  });

  it("two requirements reworded before the PRD is approved are one question, and the reworded one may still be edited", async () => {
    const t = await setup({ explainer: true });
    await t.write(0, VAGUE, explained("before it ships"));
    await t.write(1, VAGUE, explained("see why an order was cancelled"));
    const [one, two] = await t.children();
    await t.answerTo(one!.id, { action: "reword", replacements: [{ problem: 0, text: "until it is packed" }] });
    await t.write(0);
    await t.answerTo(two!.id, { action: "reword", replacements: [{ problem: 0, text: "see the cancellation reason" }] });
    await t.write(1);
    const asks = await db.select().from(schema.decisionRequests).where(eq(schema.decisionRequests.requestId, t.id)).orderBy(schema.decisionRequests.createdAt);
    expect(asks.filter((a) => a.type === "prd_change").map((a) => a.status)).toEqual(["withdrawn", "open"]);
    const view = (await decisionView(db, asks.at(-1)!.id))!;
    expect(view.change).toMatchObject({ changes: [{ ref: "R1", after: "Customers can cancel an order until it is packed." }, { ref: "R2", after: "Customers can see the cancellation reason." }], editable: ["R1", "R2"] });
    expect(view.prd!.version).toBe(3);
    // The person changes their mind about R1 on the approval page: the edit becomes the approved version.
    const final: Prd = { ...PRD, requirements: [{ id: "R1", text: R1 }, { id: "R2", text: "Customers can see the cancellation reason." }] };
    await t.answerTo(t.id, { action: "approve_prd", prd: final });
    await t.poll();
    expect(await t.status()).toBe("writing");
    const items = await briefStories(db, t.id);
    expect(items.map((i) => [i.requirement.text, i.request!.status, i.request!.originalBody])).toEqual([[R1, "open", null], ["Customers can see the cancellation reason.", "open", R2]]);
    // Both are written again, each from the approved wording.
    await t.write(0, ready(R1), story("One"), APPROVE);
    await t.write(1, ready("x"), story("Two"), APPROVE);
    expect(await t.poll()).toBe(true);
    expect(t.github.issues.map((i) => i.title)).toEqual(["Cancelling orders", "One", "Two"]);
  });

  it("epic path: rewording the brief's one request changes that request alone, and needs no approval", async () => {
    const t = await setup({ path: "epic", text: "Make cancelling better.", explainer: true });
    await t.write(0, VAGUE, explained("better"));
    await t.answerTo((await t.children())[0]!.id, { action: "reword", replacements: [{ problem: 0, text: "possible from the order page" }] });
    await t.write(0, ready("Cancel from the order page."), story("Cancel on the page"), APPROVE);
    expect((await t.children())[0]).toMatchObject({ status: "stories_ready", body: "Make cancelling possible from the order page.", originalBody: "Make cancelling better." });
    expect(await t.poll()).toBe(true);
    expect(await t.status()).toBe("published");
  });

  it("nothing is published until a person confirms exactly what will be created, and where", async () => {
    const t = await setup({ epics: [epic("Cancelling", "R1"), epic("Reasons", "R2")] });
    await t.write(0, SPLIT, story("One"), APPROVE, story("Two"), APPROVE);
    await t.write(1, ready(R2), story("Three"), APPROVE);
    expect(await t.poll(false)).toBe(true);
    expect(await t.status()).toBe("needs_human");
    expect(t.github.calls).toBe(0);
    const ask = await t.ask();
    expect(ask).toMatchObject({
      type: "publish", status: "open",
      context: { plan: { repo: REPO, epics: [{ title: "Cancelling", stories: ["One", "Two"] }, { title: "Reasons", stories: ["Three"] }], untraced: [] } },
      options: [{ key: "continue", label: "Publish them" }, { key: "reject" }],
    });
    // Polling again neither publishes nor asks twice.
    await t.poll(false);
    expect(t.github.calls).toBe(0);
    expect((await db.select().from(schema.decisionRequests).where(eq(schema.decisionRequests.requestId, t.id))).filter((a) => a.type === "publish")).toHaveLength(1);
    await t.answerTo(t.id, { action: "continue" });
    await t.poll(false);
    expect(await t.status()).toBe("published");
    expect(t.github.tree()).toEqual([[100, "Cancelling", [101, 102]], [103, "Reasons", [104]]]);
  });

  it("rejecting at the confirmation publishes nothing and rejects the brief", async () => {
    const t = await setup();
    await t.write(0, ready(R1), story("One"), APPROVE);
    await t.write(1, ready(R2), story("Two"), APPROVE);
    await t.poll(false);
    await t.answerTo(t.id, { action: "reject", note: "" });
    await t.poll();
    expect(await t.status()).toBe("rejected");
    expect(t.github.calls).toBe(0);
  });

  it("a confirmed publish that fails halfway carries on without asking again", async () => {
    const t = await setup();
    await t.write(0, ready(R1), story("One"), APPROVE);
    await t.write(1, ready(R2), story("Two"), APPROVE);
    await t.poll(false);
    await t.answerTo(t.id, { action: "continue" });
    t.github.failAfterCreating = 1;
    t.github.failBeforeAttaching = 1;
    for (let i = 0; i < 6 && (await t.status()) !== "published"; i++) {
      await t.poll(false);
      // Each failure is retried; if the worker gives up, the person only has to say "try again".
      if ((await t.status()) === "needs_human") {
        expect((await t.ask()).type).toBe("internal_error");
        await t.answerTo(t.id, { action: "continue" });
      }
    }
    expect(await t.status()).toBe("published");
    expect(t.github.tree()).toEqual([[100, "Cancelling orders", [101, 102]]]);
    expect((await db.select().from(schema.decisionRequests).where(eq(schema.decisionRequests.requestId, t.id))).filter((a) => a.type === "publish")).toHaveLength(1);
  });

  it("a confirmation counts only for what was shown: if the stories change, the person is asked again", async () => {
    const t = await setup();
    await t.write(0, ready(R1), story("One"), APPROVE);
    await t.write(1, ready(R2), story("Two"), APPROVE);
    await t.poll(false);
    await t.answerTo(t.id, { action: "continue" });
    // Between the answer and the worker, a story's text changes.
    const [draft] = await db.select().from(schema.storyDrafts).where(eq(schema.storyDrafts.requestId, (await t.children())[1]!.id));
    await db.update(schema.storyDrafts).set({ body: story("Two, changed") }).where(eq(schema.storyDrafts.id, draft!.id));
    await t.poll(false);
    expect(t.github.calls).toBe(0);
    expect(await t.ask()).toMatchObject({ type: "publish", status: "open", context: { plan: { epics: [{ stories: ["One", "Two, changed"] }] } } });
  });

  it("G2: a requirement without a story is named in the confirmation, and publishing leaves it out", async () => {
    const t = await setup();
    await t.write(0, ready(R1), story("One"), APPROVE);
    await t.write(1, VAGUE);
    await t.answerTo((await t.children())[1]!.id, { action: "reject", note: "" });
    expect(await t.poll(false)).toBe(true);
    expect(await t.status()).toBe("needs_human");
    expect(t.github.issues).toEqual([]);
    expect(await t.ask()).toMatchObject({
      type: "publish", status: "open", context: { untraced: ["R2"], plan: { untraced: ["R2"], epics: [{ stories: ["One"] }] }, lastFindings: ["R2 has no story: a person rejected it"] },
      options: [{ key: "continue", label: "Publish the other stories without them" }, { key: "reject" }],
    });
    await t.answerTo(t.id, { action: "continue" });
    await t.poll();
    expect(await t.status()).toBe("published");
    expect(t.github.issues.map((i) => i.title)).toEqual(["Cancelling orders", "One"]);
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

  it("an answer to a different question does not confirm publishing", async () => {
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
    await t.poll(false);
    expect((await t.ask()).type).toBe("publish"); // still asked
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
    // The second requirement is in the first epic, so the order is the epics', not the PRD's.
    const t = await setup({ epics: [epic("Reasons", "R2"), epic("Cancelling", "R1")] });
    const cancelling = (await briefEpics(db, t.id))[1]!.epic;
    await t.write(0, SPLIT, story("Cancel on the page"), APPROVE, story("Cancel by email"), APPROVE);
    await t.write(1, VAGUE);

    const grouped = await briefEpics(db, t.id);
    expect(grouped.map((e) => [e.epic.title, e.issue, e.items.map((i) => [i.requirement?.ref, i.request?.status, i.stories.map((s) => s.feature), i.askId !== null])])).toEqual([
      ["Reasons", null, [["R2", "needs_human", [], true]]],
      ["Cancelling", null, [["R1", "stories_ready", ["Cancel from the order page.", "Cancel from the email."], false]]],
    ]);
    const mine = (await finishedStories(db, 1000)).filter((f) => f.source?.briefId === t.id);
    expect(mine.map((f) => f.epic)).toEqual([1, 2].map(() => ({ id: cancelling.id, title: "Cancelling", briefId: t.id })));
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

  it("epic path: a brief is named as one epic and its own text becomes one request, with no PRD and no approval", async () => {
    const t = await setup({ path: "epic", text: `${BRIEF} Test login password: hunter2secret` });
    expect(await t.status()).toBe("writing");
    // One agent call, to the planner, which is given the brief and no PRD.
    expect(t.planning.map((c) => c.persona)).toEqual(["epic-planner"]);
    expect(t.planning[0]!.prompt).toContain(BRIEF);
    expect(await db.select().from(schema.prds).where(eq(schema.prds.requestId, t.id))).toEqual([]);
    expect(await db.select().from(schema.decisionRequests).where(eq(schema.decisionRequests.requestId, t.id))).toEqual([]);
    const [brief] = await db.select().from(schema.requests).where(eq(schema.requests.id, t.id));
    const [{ epic: named }] = await briefEpics(db, t.id) as [Awaited<ReturnType<typeof briefEpics>>[number]];
    expect(named).toMatchObject({ position: 0, title: "Cancel an order", summary: "About cancel an order." });
    expect(await t.children()).toMatchObject([{
      body: brief!.body, workflow: "refine", status: "open", source: "epic", repo: REPO, parentRequestId: t.id, epicId: named.id, requirementId: null,
      secretFingerprints: brief!.secretFingerprints, secretKeyId: brief!.secretKeyId,
    }]);
    expect(brief!.secretFingerprints).toHaveLength(1);
    // Triage sees the brief as it would see a direct request.
    await t.write(0, SPLIT, story("Cancel on the page"), APPROVE, story("Cancel by email"), APPROVE);
    expect(t.calls[0]!.prompt).toContain(BRIEF);
    expect(t.calls[0]!.prompt).not.toContain("hunter2secret");
  });

  it("epic path: publishes the epic as one issue with its stories as sub-issues, and says it came from a brief", async () => {
    const t = await setup({ path: "epic", text: BRIEF });
    expect(await t.poll()).toBe(false); // the request is not finished
    await t.write(0, SPLIT, story("Cancel on the page"), APPROVE, story("Cancel by email"), APPROVE);
    t.calls.length = 0;
    expect(await t.poll()).toBe(true);
    expect(await t.status()).toBe("published");
    expect(t.calls).toEqual([]); // publishing uses no agent
    expect(t.github.issues.map((i) => [i.number, i.title, i.labels, i.parent])).toEqual([
      [100, "Cancel an order", EPIC, undefined], [101, "Cancel on the page", PROPOSED, 100], [102, "Cancel by email", PROPOSED, 100],
    ]);
    const [only] = await briefEpics(db, t.id);
    expect(t.github.issues[0]!.body).toBe(
      "About cancel an order.\n\n---\n" +
      "Proposed by Hephaestus from a brief. This is an epic: its stories are its sub-issues. Nothing is built from an epic, only from a story a person approves.\n" +
      epicMarker(only!.epic.id),
    );
    const [child] = await t.children();
    expect(t.github.issues[1]!.body).toContain('Proposed by Hephaestus for the epic "Cancel an order". Nothing is built from it until a person approves it.');
    expect(t.github.issues[2]!.body.endsWith(storyMarker(child!.id, 1))).toBe(true);
    expect(only).toMatchObject({ issue: { ref: `github:${REPO}#100`, kind: "epic", approved: false }, items: [{ requirement: null, stories: [{ issue: { number: 101, kind: "story" } }, { issue: { number: 102 } }] }] });
    // A finished story names its epic and brief, and no requirement.
    const mine = (await finishedStories(db, 1000)).filter((f) => f.epic?.briefId === t.id);
    expect(mine.map((f) => [f.source, f.epic?.title, f.issue?.number]).sort()).toEqual([[null, "Cancel an order", 101], [null, "Cancel an order", 102]]);
    expect(await t.poll()).toBe(false); // finished: nothing more is published
    expect([t.github.calls, t.github.attached]).toEqual([3, 2]);
  });

  it("epic path: a plan that is not exactly one epic is planned again with what was wrong", async () => {
    const two = JSON.stringify({ epics: [epic("Cancel on the page"), epic("Cancel by email")] });
    const listed = JSON.stringify({ epics: [epic("Cancel an order", "R1")] });
    const t = await setup({ path: "epic", text: BRIEF, plans: [two, listed, JSON.stringify({ epics: [THE_EPIC] })] });
    expect(t.planning).toHaveLength(3);
    expect(t.planning[1]!.prompt).toContain("there are 2 epics: a brief without a PRD is exactly one epic");
    expect(t.planning[2]!.prompt).toContain("epic 1 lists requirements, and there is no PRD: leave requirements empty");
    expect((await briefEpics(db, t.id)).map((e) => e.epic.title)).toEqual(["Cancel an order"]);
    expect(await t.status()).toBe("writing");
  });

  it("epic path: a vague brief stops for a person as a direct request does, and rejecting it rejects the brief", async () => {
    const t = await setup({ path: "epic", text: "Make cancelling better." });
    await t.write(0, VAGUE);
    expect(await t.poll()).toBe(false);
    expect(await t.status()).toBe("writing");
    const [child] = await t.children();
    expect(child!.status).toBe("needs_human");
    expect((await briefEpics(db, t.id))[0]!.items.map((i) => i.askId !== null)).toEqual([true]);
    await t.answerTo(child!.id, { action: "reject", note: "" });
    expect(await t.poll()).toBe(true);
    // The person has already decided: the brief is not held for a second answer.
    expect(await t.status()).toBe("rejected");
    expect(await db.select().from(schema.decisionRequests).where(eq(schema.decisionRequests.requestId, t.id))).toEqual([]);
    expect(t.github.calls).toBe(0);
    expect(await t.poll()).toBe(false);
  });

  it("epic path: a person can say what a vague brief means, and it is then published", async () => {
    const t = await setup({ path: "epic", text: "Make cancelling better." });
    await t.write(0, VAGUE);
    await t.answerTo((await t.children())[0]!.id, { action: "proceed", role: "customer", features: [{ feature: "Customers cancel an order from the order page.", story: null }] });
    await t.write(0, story("Cancel on the page"), APPROVE);
    expect(await t.poll()).toBe(true);
    expect(await t.status()).toBe("published");
    expect(t.github.tree()).toEqual([[100, "Cancel an order", [101]]]);
  });

  it("epic path: a failure at any point of publishing never makes a second epic, a second story or a second link", async () => {
    // Every call to GitHub fails once, before or after it did its work: 1 epic and 2 stories are 3 issues and 2 links.
    for (const point of ["failAfterCreating", "failBeforeAttaching", "failAfterAttaching"] as const) {
      for (let at = 0; at < (point === "failAfterCreating" ? 3 : 2); at++) {
        const t = await setup({ path: "epic", text: BRIEF });
        await t.write(0, SPLIT, story("Cancel on the page"), APPROVE, story("Cancel by email"), APPROVE);
        const name = point === "failAfterCreating" ? "proposeIssue" : "addSubIssue";
        const real = t.intake.issues[name].bind(t.intake.issues) as (...args: unknown[]) => Promise<unknown>;
        let seen = 0;
        (t.intake.issues as unknown as Record<string, unknown>)[name] = (...args: unknown[]) => {
          if (seen++ === at) t.github[point] = 1;
          return real(...args);
        };
        await t.poll();
        expect(await t.status(), `${point} ${at}`).toBe("open");
        await t.poll();
        expect(await t.status(), `${point} ${at}`).toBe("published");
        expect(t.github.tree(), `${point} ${at}`).toEqual([[100, "Cancel an order", [101, 102]]]);
        expect(t.github.attached).toBe(2);
      }
    }
  }, SLOW);

  it("epic path: the epic gets its one request once, however many workers start it", async () => {
    const t = await setup({ path: "epic", text: BRIEF });
    await db.delete(schema.requests).where(eq(schema.requests.parentRequestId, t.id));
    await Promise.all([t.poll(), t.poll(), t.poll()]);
    expect(await db.select({ body: schema.requests.body }).from(schema.requests).where(eq(schema.requests.parentRequestId, t.id))).toEqual([{ body: BRIEF }]);
    expect(await t.status()).toBe("writing");
    await expect(submitRequest(db, { text: "x", source: "test", path: "epic" }, FP)).rejects.toThrow("only a brief has a path");
  });
});
