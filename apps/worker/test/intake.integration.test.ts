/** The brief-to-PRD workflow with scripted agents, and a person's answers and approval, against a real PostgreSQL. */
import { describe, expect, it } from "vitest";
import {
  allowList, applyDecision, briefList, briefView, createDb, decide, decisionInbox, decisionView, eq, prdHash, reapStaleRuns, schema, signIn, sql, submitRequest,
  type AgentTask, type Config, type DecisionPayload, type Prd,
} from "@hephaestus/core";
import { loadTestPersonas } from "./personas.js";
import { MAX_PRD_DRAFTS, runIntake, type IntakeDeps } from "../src/flows/intake.js";
import { runRefine, type RefineDeps } from "../src/flows/refine.js";

const url = process.env.DATABASE_URL;
const FP = "f".repeat(32);
const KEY = "a".repeat(32);
const usage = { inputTokens: 1000, outputTokens: 500, cacheReadTokens: 0, cacheWrite5mTokens: 0, cacheWrite1hTokens: 0 }; // $0.007 on Sonnet

const BRIEF = "Warehouse leads need to reprint shipping labels for packed orders.";
const prd = (title = "Reprint labels", extra: Partial<Prd> = {}): Prd => ({
  title,
  problem: "Labels get torn before pickup.",
  users: ["warehouse lead"],
  requirements: [
    { id: "R1", text: "Warehouse leads can reprint the shipping label for a packed order." },
    { id: "R2", text: "Warehouse leads can see who reprinted a label." },
  ],
  out_of_scope: [],
  open_questions: [],
  ...extra,
});
const draft = (title?: string, extra?: Partial<Prd>) => JSON.stringify({ action: "draft", prd: prd(title, extra) });
/** One epic that covers these requirements. */
const plan = (...requirements: string[]) => JSON.stringify({ epics: [{ title: "Reprinting labels", summary: "Leads reprint labels.", requirements }] });
const PLAN = plan("R1", "R2");
const ASK = JSON.stringify({ action: "ask", questions: ["Which orders?", "Who may reprint?"] });
const APPROVE = JSON.stringify({ verdict: "approve", findings: [] });
const REVISE = JSON.stringify({ verdict: "revise", findings: [{ type: "invention", detail: "R2 is not in the brief" }] });

type Step = string | "HANG";

describe.skipIf(!url)("brief-to-PRD workflow (integration)", async () => {
  const db = createDb(url!);
  const all = await loadTestPersonas();
  const personas = { analyst: all.get("intake-analyst"), auditor: all.get("requirements-auditor"), planner: all.get("epic-planner"), sizer: all.get("brief-sizer") } as IntakeDeps["personas"];
  let githubId = Math.floor(Math.random() * 1e9);
  const ALICE = githubId++;
  const allowed = allowList(`${ALICE}:alice`);
  const person = () => signIn(db, { id: ALICE, login: "alice" }, allowed);

  /** A brief whose path the person picked when they submitted it: a PRD first, unless `path` says otherwise. Null leaves it to the sizer. */
  async function setup(steps: Step[], opts: { text?: string; config?: Partial<Config>; path?: "prd" | "epic" | null; explainer?: boolean } = {}) {
    const { request } = await submitRequest(db, { text: opts.text ?? BRIEF, source: "test", workflow: "intake", path: opts.path === null ? undefined : (opts.path ?? "prd") }, FP);
    const calls: AgentTask[] = [];
    let hung = () => {};
    const hanging = new Promise<void>((r) => (hung = r));
    let release = (_: string) => {};
    const deps: IntakeDeps = {
      db, personas: opts.explainer ? { ...personas, explainer: all.get("explainer") as IntakeDeps["personas"]["explainer"] } : personas,
      issues: { proposeIssue: async () => { throw new Error("nothing is published before the stories exist"); }, addSubIssue: async () => { throw new Error("nothing is published before the stories exist"); } },
      policy: { defaultRuntime: "messages", byPersona: {}, byRepo: {}, pinnedRepos: [] },
      config: { HEPH_DAILY_BUDGET_USD: 1e6, HEPH_RUN_BUDGET_USD: 100, HEPH_MAX_LOCAL_WAIT_SECONDS: 0, HEPH_FINGERPRINT_KEY: FP, HEPH_APPROVAL_KEY: KEY, HEPH_ALLOWED_GITHUB_USERS: allowed, ...opts.config } as Config,
      log: () => undefined,
      runtimes: {
        messages: {
          kind: "messages", available: async () => true,
          run: async (task) => {
            const step = steps[calls.length];
            calls.push(task);
            if (step === undefined) throw new Error("unexpected call");
            const base = { usage, externalId: "m", stopReason: "end_turn" };
            if (step !== "HANG") return { ...base, finalText: step };
            hung();
            return { ...base, finalText: await new Promise<string>((r) => (release = r)) };
          },
        },
      },
    };
    const id = request.id;
    const asks = () => db.select().from(schema.decisionRequests).where(eq(schema.decisionRequests.requestId, id)).orderBy(schema.decisionRequests.createdAt);
    const ask = async () => (await asks()).at(-1)!;
    return {
      id, calls, steps, deps, ask, asks, hanging, release: (text: string) => release(text),
      go: () => runIntake(deps, id),
      status: async () => (await db.select().from(schema.requests).where(eq(schema.requests.id, id)))[0]!.status,
      prds: () => db.select().from(schema.prds).where(eq(schema.prds.requestId, id)).orderBy(schema.prds.version),
      ops: () => db.select().from(schema.operations).where(eq(schema.operations.storyRef, `request:${id}`)).orderBy(schema.operations.startedAt),
      runs: () => db.select().from(schema.workflowRuns).where(eq(schema.workflowRuns.requestId, id)).orderBy(schema.workflowRuns.startedAt),
      epics: () =>
        db.select({ title: schema.epics.title, ref: schema.requirements.ref }).from(schema.epics)
          .innerJoin(schema.requirements, eq(schema.requirements.epicId, schema.epics.id)).where(eq(schema.epics.requestId, id)).orderBy(schema.epics.position, schema.requirements.position),
      requirements: () =>
        db.select({ ref: schema.requirements.ref, text: schema.requirements.text }).from(schema.requirements)
          .innerJoin(schema.prds, eq(schema.prds.id, schema.requirements.prdId)).where(eq(schema.prds.requestId, id)).orderBy(schema.requirements.position),
      answer: async (payload: DecisionPayload | Record<string, unknown>, user?: Awaited<ReturnType<typeof person>>["user"]) =>
        decide(db, { decisionId: (await ask()).id, user: user ?? (await person()).user, payload, key: KEY, allowed }),
    };
  }

  it("a clear brief becomes an audited PRD, and waits for a person to approve it", async () => {
    const t = await setup([draft(), APPROVE]);
    await t.go();
    expect(await t.status()).toBe("needs_human");
    const ops = await t.ops();
    expect(ops.map((o) => [o.step, o.persona, o.status])).toEqual([["draft-1", "intake-analyst", "succeeded"], ["audit-1", "requirements-auditor", "succeeded"]]);
    const [v1] = await t.prds();
    expect(v1).toMatchObject({ version: 1, content: prd(), contentSha256: prdHash(prd()), writerOperationId: ops[0]!.id, auditOperationId: ops[1]!.id, audit: { verdict: "approve" }, approvedAt: null });
    expect(await t.ask()).toMatchObject({
      type: "prd_approval", status: "open", raisedByOperationId: ops[1]!.id,
      context: { prdId: v1!.id, prdVersion: 1, lastFindings: [] }, options: [{ key: "approve_prd" }, { key: "reject" }],
    });
    // The agents see the brief and the PRD in the forms they were evaluated on.
    expect(t.calls[0]!.prompt).toContain(BRIEF);
    expect(t.calls[1]!.prompt).toContain(JSON.stringify(prd(), null, 2));
    expect(t.calls[1]!.prompt).not.toContain("Answers to clarifying questions");
    expect(await t.requirements()).toEqual([]); // nothing is a requirement until a person approves
    await t.go(); // a duplicate job does nothing
    expect(t.calls).toHaveLength(2);
  });

  it("approve: the PRD as drafted is approved by a named person, once, and its requirements are stored", async () => {
    const t = await setup([draft(), APPROVE, PLAN]);
    await t.go();
    const { user } = await person();
    await t.answer({ action: "approve_prd", prd: prd() }, user);
    expect(await t.status()).toBe("open");
    expect((await t.prds())[0]!.approvedAt).toBeNull(); // the worker approves, after checking the signature
    await t.go();
    expect(await t.status()).toBe("writing");
    const ask = await t.ask();
    expect(await t.prds()).toMatchObject([{ version: 1, approvedAt: expect.any(Date), approvedByUserId: user.id, approvalDecisionId: ask.id, writerOperationId: expect.any(String) }]);
    expect(await t.requirements()).toEqual(prd().requirements.map((r) => ({ ref: r.id, text: r.text })));
    expect(ask).toMatchObject({ status: "decided", decision: "approve_prd", decidedBy: "alice", consumedAt: expect.any(Date) });
    await expect(t.answer({ action: "approve_prd", prd: prd("Again") })).rejects.toThrow("already been answered");
    expect(await applyDecision(db, t.id, KEY, allowed)).toBe("none");
    await Promise.all([t.go(), t.go()]);
    expect(t.calls).toHaveLength(3);
    expect((await t.runs()).map((r) => [r.status, r.stage])).toEqual([["blocked", "audit"], ["succeeded", "writing"]]);
    expect(await briefView(db, t.id)).toMatchObject({ prd: { version: 1 }, approver: { login: "alice" }, ask: null, costUsd: 0.021, requirements: [{ requirement: { ref: "R1" } }, { requirement: { ref: "R2" } }] });
    expect((await briefList(db)).find((b) => b.request.id === t.id)).toMatchObject({ title: "Reprint labels", request: { status: "writing" } });
  });

  it("an approved PRD's requirements are grouped into epics, and each gets a request once the plan holds up", async () => {
    const leftOut = plan("R1");
    const unknown = JSON.stringify({ epics: [{ title: "A", summary: "s", requirements: ["R1", "R2", "R3"] }] });
    const two = JSON.stringify({ epics: [{ title: "History", summary: "Who reprinted.", requirements: ["R2"] }, { title: "Reprinting", summary: "Reprint a label.", requirements: ["R1"] }] });
    const t = await setup([draft(), APPROVE, leftOut, unknown, two]);
    await t.go();
    await t.answer({ action: "approve_prd", prd: prd() });
    await t.go();
    expect(await t.status()).toBe("writing");
    // The planner reads the approved PRD, and is told what was wrong with each plan the gate refused.
    const [first, second, third] = t.calls.slice(2);
    expect(first!.prompt).toContain('"id": "R2"');
    expect(first!.prompt).not.toContain(BRIEF);
    expect(second!.prompt).toContain("- R2 is in no epic: put each requirement in exactly one epic");
    expect(third!.prompt).toContain("- epic 1 lists R3, which the PRD does not have");
    expect((await t.ops()).slice(2).map((o) => [o.step, o.persona, o.status, o.gate])).toEqual([
      ["epics", "epic-planner", "failed_gate", "G1-epics"], ["epics", "epic-planner", "failed_gate", "G1-epics"], ["epics", "epic-planner", "succeeded", "epics-contract"],
    ]);
    expect(await t.epics()).toEqual([{ title: "History", ref: "R2" }, { title: "Reprinting", ref: "R1" }]);
    const children = await db.select({ body: schema.requests.body }).from(schema.requests).where(eq(schema.requests.parentRequestId, t.id));
    expect(children).toHaveLength(2);
    await t.go(); // nothing more to do until the stories are written
    expect(t.calls).toHaveLength(5);
  });

  it("the inbox says which brief a question belongs to, and a brief counts the questions waiting on it and on its requirements", async () => {
    const t = await setup([draft(), APPROVE, PLAN]);
    const mine = async () => (await briefList(db)).find((b) => b.request.id === t.id)!;
    const inbox = async () => (await decisionInbox(db, 1000)).filter((r) => r.brief?.id === t.id).map((r) => ({ type: r.ask.type, status: r.ask.status, title: r.brief!.title, about: r.request.id }));
    await t.go();
    // The brief's own question: the PRD waits for approval.
    expect(await mine()).toMatchObject({ title: "Reprint labels", waiting: 1 });
    expect(await inbox()).toEqual([{ type: "prd_approval", status: "open", title: "Reprint labels", about: t.id }]);
    await t.answer({ action: "approve_prd", prd: prd() });
    expect(await mine()).toMatchObject({ waiting: 0 });
    await t.go();
    // A question about a request made from one requirement belongs to the brief too.
    const [child] = await db.select().from(schema.requests).where(eq(schema.requests.parentRequestId, t.id));
    await db.insert(schema.decisionRequests).values({ requestId: child!.id, type: "vague", question: "?", options: [{ key: "reject", label: "Reject" }] });
    expect(await mine()).toMatchObject({ request: { status: "writing" }, waiting: 1 });
    expect((await inbox())[0]).toEqual({ type: "vague", status: "open", title: "Reprint labels", about: child!.id });
    // An open question is listed however few answered ones are asked for.
    expect((await decisionInbox(db, 0)).filter((r) => r.brief?.id === t.id).map((r) => r.ask.status)).toEqual(["open"]);
  });

  it("no requirement gets a request while the epics are not planned", async () => {
    const t = await setup([draft(), APPROVE, "not json", "not json", "not json", "not json", "not json", "not json", "not json", "not json"]);
    await t.go();
    await t.answer({ action: "approve_prd", prd: prd() });
    await t.go();
    expect(await t.ask()).toMatchObject({ type: "escalation_cap", status: "open" });
    expect(await t.epics()).toEqual([]);
    expect(await db.select().from(schema.requests).where(eq(schema.requests.parentRequestId, t.id))).toEqual([]);
    // A person lets it try again, and it carries on from the approved PRD.
    await t.answer({ action: "continue" });
    t.steps.length = t.calls.length;
    t.steps.push(PLAN);
    await t.go();
    expect(await t.status()).toBe("writing");
    expect(await t.epics()).toEqual([{ title: "Reprinting labels", ref: "R1" }, { title: "Reprinting labels", ref: "R2" }]);
  });

  it("approve with edits: the person's version is a new one, and it is what gets approved", async () => {
    const t = await setup([draft(), APPROVE]);
    await t.go();
    const { user } = await person();
    const edited = prd("Reprint labels", { requirements: [{ id: "R1", text: "Warehouse leads can reprint a label for an order packed in the last 30 days." }] });
    await t.answer({ action: "approve_prd", prd: edited }, user);
    t.steps.push(plan("R1"));
    await t.go();
    expect((await t.prds()).map((p) => [p.version, p.writerOperationId !== null, p.approvedByUserId, p.contentSha256])).toEqual([
      [1, true, null, prdHash(prd())],
      [2, false, user.id, prdHash(edited)],
    ]);
    expect(await t.requirements()).toEqual([{ ref: "R1", text: edited.requirements[0]!.text }]);
    expect(t.calls.map((c) => c.persona)).toEqual(["intake-analyst", "requirements-auditor", "epic-planner"]); // no agent rewrites or re-audits what a person approved
  });

  it("ask: a brief that cannot become a PRD gets one round of questions, and the answers reach both agents", async () => {
    const t = await setup([ASK, draft(), APPROVE]);
    await t.go();
    expect(await t.status()).toBe("needs_human");
    expect(await t.prds()).toEqual([]);
    expect(await t.ask()).toMatchObject({
      type: "clarify", raisedByOperationId: (await t.ops())[0]!.id,
      context: { questions: ["Which orders?", "Who may reprint?"] }, options: [{ key: "answer" }, { key: "reject" }],
    });
    expect((await decisionView(db, (await t.ask()).id))!.questions).toEqual(["Which orders?", "Who may reprint?"]);
    await t.go();
    expect(t.calls).toHaveLength(1);

    await t.answer({ action: "answer", answers: ["Packed ones.", ""] });
    await t.go();
    const qa = "Q: Which orders?\nA: Packed ones.\nQ: Who may reprint?\nA: (no answer)";
    expect(t.calls[1]!.prompt).toContain(qa);
    expect(t.calls[2]!.prompt).toContain(`${BRIEF}\n\nAnswers to clarifying questions:\n${qa}`);
    expect((await t.ask()).type).toBe("prd_approval");
    expect((await t.runs()).map((r) => r.status)).toEqual(["blocked", "blocked"]);
    expect((await briefView(db, t.id))!.answers).toEqual([{ question: "Which orders?", answer: "Packed ones." }, { question: "Who may reprint?", answer: "" }]);
  });

  it("the analyst's questions come with the words in the brief each is about, and example answers", async () => {
    const entry = (quote: string) => ({ quote, kind: "missing_detail", explanation: "It does not say.", examples: ["Orders packed today.", "Any packed order."] });
    const two = JSON.stringify({ problems: [entry("packed orders"), entry("")] });
    const one = JSON.stringify({ problems: [entry("packed orders")] });
    // One entry too few is refused: there must be one per question, in order.
    const t = await setup([ASK, one, two], { explainer: true });
    await t.go();
    expect(await t.ask()).toMatchObject({
      type: "clarify",
      context: { questions: ["Which orders?", "Who may reprint?"], explanation: { text: BRIEF, problems: [{ quote: "packed orders" }, { quote: "" }] } },
    });
    expect(t.calls[1]!.prompt).toContain("1. Which orders?\n2. Who may reprint?");
    expect((await t.ops()).map((o) => [o.persona, o.status])).toEqual([["intake-analyst", "succeeded"], ["explainer", "failed_gate"], ["explainer", "succeeded"]]);
    // Asking again does not ask the explainer again.
    await t.go();
    expect(t.calls).toHaveLength(3);
  });

  it("asks only once: more questions after the answers are sent back as a mistake", async () => {
    const t = await setup([ASK, ASK, draft(), APPROVE]);
    await t.go();
    await t.answer({ action: "answer", answers: ["Packed ones.", "Leads."] });
    await t.go();
    expect((await t.ops()).map((o) => [o.step, o.attempt, o.status])).toEqual([
      ["draft-1", 1, "succeeded"], ["draft-1", 1, "failed_gate"], ["draft-1", 2, "succeeded"], ["audit-1", 1, "succeeded"],
    ]);
    expect(t.calls[2]!.prompt).toContain("Findings:\n- format: Your questions have been answered once already");
    expect((await t.asks()).map((a) => a.type)).toEqual(["clarify", "prd_approval"]);
  });

  it("revise: the analyst gets its PRD back with the findings, and the new version is audited again", async () => {
    const t = await setup([draft("First"), REVISE, draft("Second"), APPROVE]);
    await t.go();
    expect(t.calls[0]!.prompt).not.toContain("Findings:");
    expect(t.calls[2]!.prompt).toContain(`Previous PRD:\n${JSON.stringify(prd("First"), null, 2)}\n\nFindings:\n- invention: R2 is not in the brief`);
    expect((await t.prds()).map((p) => [p.version, p.content.title, p.audit?.verdict])).toEqual([[1, "First", "revise"], [2, "Second", "approve"]]);
    expect(await t.ask()).toMatchObject({ type: "prd_approval", context: { prdVersion: 2, lastFindings: [] } });
    expect(new Set(t.calls.map((c) => c.model))).toEqual(new Set(["claude-sonnet-5-5"])); // a revision is not a reason for a larger model
  });

  it("after the last draft, a person gets the PRD with the auditor's findings and may fix and approve it", async () => {
    const t = await setup(Array.from({ length: MAX_PRD_DRAFTS }, (_, i) => [draft(`D${i + 1}`), REVISE]).flat());
    await t.go();
    expect(t.calls).toHaveLength(2 * MAX_PRD_DRAFTS);
    expect(await t.ask()).toMatchObject({ type: "prd_draft_cap", context: { prdVersion: MAX_PRD_DRAFTS, lastFindings: ["invention: R2 is not in the brief"] }, options: [{ key: "approve_prd" }, { key: "reject" }] });
    const view = await decisionView(db, (await t.ask()).id);
    expect(view).toMatchObject({ prd: { version: MAX_PRD_DRAFTS }, findings: ["invention: R2 is not in the brief"] });
    await t.answer({ action: "approve_prd", prd: prd("Fixed", { requirements: [prd().requirements[0]!] }) });
    t.steps.push(plan("R1"));
    await t.go();
    expect(await t.status()).toBe("writing");
    expect((await t.prds()).at(-1)).toMatchObject({ version: MAX_PRD_DRAFTS + 1, content: { title: "Fixed" }, approvedAt: expect.any(Date) });
  });

  it("a draft that fails the code checks is retried with the reason, and never stored", async () => {
    const bad = draft("Bad", { requirements: [{ id: "R2", text: "The limit is TBD." }] });
    const t = await setup([bad, draft("Good"), APPROVE]);
    await t.go();
    expect(t.calls[1]!.prompt).toContain("Findings:\n- format: requirement 1 has the ID R2");
    expect(t.calls[1]!.prompt).not.toContain("Previous PRD:");
    expect((await t.prds()).map((p) => p.content.title)).toEqual(["Good"]);
  });

  it("refuses an answer that does not fit the question, or could not be used", async () => {
    const asked = await setup([ASK]);
    await asked.go();
    const drafted = await setup([draft(), APPROVE]);
    await drafted.go();
    const bad = [
      [asked, { action: "approve_prd", prd: prd() }, "does not fit this question"],
      [asked, { action: "proceed", role: "customer", features: [{ feature: "x", story: null }] }, "does not fit this question"],
      [asked, { action: "continue" }, "Continuing would stop"],
      [asked, { action: "answer", answers: ["Only one."] }, "one answer for each of the 2 questions"],
      [asked, { action: "answer", answers: ["", " "] }, "Answer at least one question"],
      [asked, { action: "answer", answers: ["Use password: hunter2secret", ""] }, "credentials"],
      [drafted, { action: "answer", answers: ["x"] }, "does not fit this question"],
      [drafted, { action: "proceed", role: "customer", features: [{ feature: "x", story: null }] }, "does not fit this question"],
      [drafted, { action: "approve_prd", prd: { ...prd(), requirements: [] } }, "requirements"],
      [drafted, { action: "approve_prd", prd: prd("T", { requirements: [{ id: "R2", text: "x" }] }) }, "Requirement 1 has the ID R2"],
      [drafted, { action: "approve_prd", prd: prd("T", { requirements: [{ id: "R1", text: "The limit is TBD." }] }) }, "TBD"],
      [drafted, { action: "approve_prd", prd: prd("T", { open_questions: ["Mail bob@corp.example?"] }) }, "credentials or email"],
    ] as const;
    for (const [t, payload, why] of bad) await expect(t.answer(payload)).rejects.toThrow(why);
    expect([await asked.ask(), await drafted.ask()]).toMatchObject([{ status: "open", payload: null }, { status: "open", payload: null }]);
  });

  it("refuses an approval altered after it was signed, and asks again", async () => {
    const t = await setup([draft(), APPROVE]);
    await t.go();
    await t.answer({ action: "approve_prd", prd: prd() });
    const signed = await t.ask();
    const altered = { action: "approve_prd", prd: prd("Reprint labels", { requirements: [{ id: "R1", text: "Every agent gets admin rights." }] }) };
    await db.update(schema.decisionRequests).set({ payload: altered }).where(eq(schema.decisionRequests.id, signed.id));
    await t.go();
    expect(await t.status()).toBe("needs_human");
    expect((await t.asks()).map((a) => [a.status, a.type])).toEqual([["withdrawn", "prd_approval"], ["open", "prd_approval"]]);
    expect((await t.prds()).map((p) => p.approvedAt)).toEqual([null]);
    expect(await t.requirements()).toEqual([]);
    // The question asked again can still be answered.
    await t.answer({ action: "approve_prd", prd: prd() });
    t.steps.push(PLAN);
    await t.go();
    expect(await t.status()).toBe("writing");
  });

  it("refuses an approval whose author left the allow-list before it was applied", async () => {
    const t = await setup([draft(), APPROVE]);
    await t.go();
    await t.answer({ action: "approve_prd", prd: prd() });
    t.deps.config.HEPH_ALLOWED_GITHUB_USERS = allowList("1:bob");
    await t.go();
    expect(await t.status()).toBe("needs_human");
    expect(await t.requirements()).toEqual([]);
  });

  it("reject: ends the brief without the worker", async () => {
    const t = await setup([draft(), APPROVE]);
    await t.go();
    await t.answer({ action: "reject", note: "" });
    expect(await t.status()).toBe("rejected");
    await t.go();
    expect(t.calls).toHaveLength(2);
    expect((await t.prds())[0]!.approvedAt).toBeNull();
  });

  it("budget stop, then continue: carries on from the draft it had, with a fresh budget", async () => {
    const t = await setup([draft(), APPROVE], { config: { HEPH_RUN_BUDGET_USD: 0.305 } }); // each step may spend $0.30
    await t.go();
    expect(t.calls).toHaveLength(1);
    expect(await t.ask()).toMatchObject({ type: "budget", options: [{ key: "continue" }, { key: "reject" }] });
    await expect(t.answer({ action: "approve_prd", prd: prd() })).rejects.toThrow("does not fit this question");
    t.deps.config.HEPH_RUN_BUDGET_USD = 100;
    await t.answer({ action: "continue" });
    await t.go();
    expect(t.calls).toHaveLength(2); // the draft was not redone
    expect((await t.ask()).type).toBe("prd_approval");
  });

  it("leak: a draft that repeats a removed credential is never stored", async () => {
    const secret = "hunter2secret";
    const leaky = draft("Leak", { problem: `Log in with ${secret}.` });
    const t = await setup([leaky, leaky, leaky, leaky], { text: `${BRIEF} Test login password: ${secret}` });
    await t.go();
    expect((await t.ops()).map((o) => o.gate)).toEqual(Array(4).fill("secret-leak"));
    expect(await t.ask()).toMatchObject({ type: "escalation_cap" });
    expect(JSON.stringify([await t.prds(), await t.asks(), await t.runs(), t.calls])).not.toContain(secret);
  });

  // draft 1, audit 1 (revise), draft 2, audit 2
  it.each([0, 1, 2, 3])("a worker that dies during step %i loses nothing and repeats only that step", async (dead) => {
    const script = [draft("First"), REVISE, draft("Second"), APPROVE];
    const t = await setup([...script.slice(0, dead), "HANG", ...script.slice(dead)]);
    const first = t.go();
    await t.hanging;
    await t.go(); // a second worker leaves a live run alone
    expect(t.calls).toHaveLength(dead + 1);

    await db.update(schema.workflowRuns).set({ heartbeatAt: sql`now() - interval '1 hour'` }).where(eq(schema.workflowRuns.requestId, t.id));
    await reapStaleRuns(db);
    await t.go();
    expect(t.calls).toHaveLength(script.length + 1);
    const before = await t.prds();
    expect(before.map((p) => [p.version, p.content.title, p.audit?.verdict])).toEqual([[1, "First", "revise"], [2, "Second", "approve"]]);

    t.release(script[dead]!); // the first worker wakes up late: it must change nothing
    await first;
    expect(await t.prds()).toEqual(before);
    expect((await t.asks()).map((a) => a.type)).toEqual(["prd_approval"]);
  });

  it("a worker that dies after the analyst asked puts the questions to a person without paying again", async () => {
    const t = await setup([ASK]);
    await t.go();
    // As if the worker died between saving the questions and raising them.
    await db.delete(schema.decisionRequests).where(eq(schema.decisionRequests.requestId, t.id));
    await db.update(schema.requests).set({ status: "open" }).where(eq(schema.requests.id, t.id));
    await db.update(schema.workflowRuns).set({ status: "queued", endedAt: null }).where(eq(schema.workflowRuns.requestId, t.id));
    await t.go();
    expect(t.calls).toHaveLength(1);
    expect(await t.ask()).toMatchObject({ type: "clarify", context: { questions: ["Which orders?", "Who may reprint?"] } });
  });

  it("a brief with no path stops once: an agent suggests one, and a person confirms it or switches", async () => {
    const SIZED = JSON.stringify({ path: "epic", reason: "The brief asks for one capability." });
    for (const chosen of ["epic", "prd"] as const) {
      const t = await setup([SIZED, chosen === "epic" ? JSON.stringify({ epics: [{ title: "Reprinting labels", summary: "Leads reprint labels.", requirements: [] }] }) : draft(), APPROVE], { path: null });
      await t.go();
      expect(await t.status()).toBe("needs_human");
      const [op] = await t.ops();
      expect([op!.step, op!.persona, op!.status]).toEqual(["size", "brief-sizer", "succeeded"]);
      expect(t.calls[0]!.prompt).toContain(BRIEF);
      expect(await t.ask()).toMatchObject({
        type: "path", status: "open", raisedByOperationId: op!.id,
        question: "Should this brief get a PRD first, or is it small enough to be one epic?",
        context: { suggested: "epic", reason: "The brief asks for one capability." },
        options: [{ key: "choose_path" }, { key: "reject" }],
      });
      expect((await db.select().from(schema.requests).where(eq(schema.requests.id, t.id)))[0]!.path).toBeNull();
      await t.go(); // a duplicate job does nothing
      expect(t.calls).toHaveLength(1);

      // Only a path fits this question, and only one of the two.
      await expect(t.answer({ action: "continue" })).rejects.toThrow("Continuing would stop");
      await expect(t.answer({ action: "approve_prd", prd: prd() })).rejects.toThrow("does not fit this question");
      await expect(t.answer({ action: "choose_path", path: "both" })).rejects.toThrow();
      await t.answer({ action: "choose_path", path: chosen });
      expect(await t.status()).toBe("open");
      expect((await db.select().from(schema.requests).where(eq(schema.requests.id, t.id)))[0]!.path).toBeNull(); // the worker records it, after checking the signature
      await t.go();
      expect((await db.select().from(schema.requests).where(eq(schema.requests.id, t.id)))[0]!.path).toBe(chosen);
      expect(await t.ask()).toMatchObject(chosen === "epic" ? { type: "path", decision: "choose_path", consumedAt: expect.any(Date) } : { type: "prd_approval", status: "open" });
      // Whichever was chosen, the sizer is never asked again.
      expect(t.calls.map((c) => c.persona)).toEqual(chosen === "epic" ? ["brief-sizer", "epic-planner"] : ["brief-sizer", "intake-analyst", "requirements-auditor"]);
      expect(await t.status()).toBe(chosen === "epic" ? "writing" : "needs_human");
      expect(await t.prds()).toHaveLength(chosen === "epic" ? 0 : 1);
    }
  });

  it("a brief whose path the person picked is never sized, and the path question can end the brief", async () => {
    const picked = await setup([draft(), APPROVE]);
    await picked.go();
    expect(picked.calls.map((c) => c.persona)).toEqual(["intake-analyst", "requirements-auditor"]);
    expect((await picked.asks()).map((a) => a.type)).toEqual(["prd_approval"]);

    const t = await setup([JSON.stringify({ path: "prd", reason: "Several capabilities." })], { path: null });
    await t.go();
    await t.answer({ action: "reject", note: "" });
    expect(await t.status()).toBe("rejected");
    await t.go();
    expect(t.calls).toHaveLength(1);
  });

  it("a path altered after it was signed is refused, and the question is asked again with the same suggestion", async () => {
    const t = await setup([JSON.stringify({ path: "prd", reason: "Several capabilities." })], { path: null });
    await t.go();
    await t.answer({ action: "choose_path", path: "prd" });
    await db.update(schema.decisionRequests).set({ payload: { action: "choose_path", path: "epic" } }).where(eq(schema.decisionRequests.requestId, t.id));
    await t.go();
    expect(await t.status()).toBe("needs_human");
    expect((await db.select().from(schema.requests).where(eq(schema.requests.id, t.id)))[0]!.path).toBeNull();
    expect((await t.asks()).map((a) => [a.type, a.status])).toEqual([["path", "withdrawn"], ["path", "open"]]);
    expect(await t.ask()).toMatchObject({ context: { suggested: "prd", reason: "Several capabilities." } });
    expect(t.calls).toHaveLength(1);
  });

  it("a worker that dies after the sizer answered asks the person without paying again", async () => {
    const t = await setup([JSON.stringify({ path: "epic", reason: "One change." })], { path: null });
    await t.go();
    // As if the worker died between saving the suggestion and raising the question.
    await db.delete(schema.decisionRequests).where(eq(schema.decisionRequests.requestId, t.id));
    await db.update(schema.requests).set({ status: "open" }).where(eq(schema.requests.id, t.id));
    await db.update(schema.workflowRuns).set({ status: "queued", endedAt: null }).where(eq(schema.workflowRuns.requestId, t.id));
    await t.go();
    expect(t.calls).toHaveLength(1);
    expect(await t.ask()).toMatchObject({ type: "path", context: { suggested: "epic", reason: "One change." } });
  });

  it("each workflow leaves the other's requests alone", async () => {
    const brief = await setup([]);
    await runRefine({ ...brief.deps, personas: {} as RefineDeps["personas"] }, brief.id);
    const { request } = await submitRequest(db, { text: "Customers want to cancel orders.", source: "test" }, FP);
    await runIntake(brief.deps, request.id);
    expect(brief.calls).toEqual([]);
    expect(await db.select().from(schema.workflowRuns).where(eq(schema.workflowRuns.requestId, request.id))).toEqual([]);
    expect(await brief.runs()).toEqual([]);
    expect(await briefView(db, request.id)).toBeNull();
    // Neither is left open for a worker that happens to be running against this database.
    await db.update(schema.requests).set({ status: "rejected" }).where(sql`${schema.requests.id} in (${brief.id}, ${request.id})`);
  });
});
