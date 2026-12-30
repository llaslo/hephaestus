import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { allowList, createDb, loadPersonas, signIn, type Config } from "@hephaestus/core";
import type { IntakeDeps } from "@hephaestus/worker/flows/intake";
import type { RefineDeps } from "@hephaestus/worker/flows/refine";
import { briefSucceeded, E2E_REPO, loadDataset, runBrief, runCase, succeeded, summarize, type E2eResult } from "../src/e2e-run.js";

describe("end-to-end dataset", () => {
  const cases = loadDataset();

  it("has 20 requests, 8 of which a person must decide", () => {
    const requests = cases.filter((c) => !c.brief);
    expect(requests).toHaveLength(20);
    expect(new Set(cases.map((c) => c.id)).size).toBe(cases.length);
    expect(requests.filter((c) => c.expected === "human")).toHaveLength(8); // three runs each: the 24 human-decision runs
    expect(cases.every((c) => (c.expected === "complete" || c.expected === "human") && c.request.trim())).toBe(true);
  });

  it("has 9 briefs on both paths, 4 of which a person must decide, and says what the sizer should suggest", () => {
    const briefs = cases.filter((c) => c.brief);
    expect(briefs.map((c) => c.brief).sort()).toEqual(["epic", "epic", "epic", "epic", "prd", "prd", "prd", "suggest", "suggest"]);
    expect(briefs.filter((c) => c.expected === "human")).toHaveLength(4);
    expect(briefs.every((c) => c.id.startsWith("brief-") && (c.brief === "suggest") === (c.suggests !== undefined))).toBe(true);
    expect(cases.filter((c) => !c.brief).every((c) => c.suggests === undefined)).toBe(true);
  });
});

describe("end-to-end scoring", () => {
  it("accepts only the expected end, and never an operational stop", () => {
    expect(succeeded("complete", "stories_ready")).toBe(true);
    expect(succeeded("complete", "needs_human", "open_questions")).toBe(true); // every story was approved first
    expect(succeeded("complete", "needs_human", "draft_cap")).toBe(false);
    expect(succeeded("human", "needs_human", "open_questions")).toBe(false); // stories were written for it
    expect(succeeded("human", "needs_human", "security")).toBe(true);
    expect(succeeded("human", "stories_ready")).toBe(false);
    expect(succeeded("human", "needs_human", "budget")).toBe(false);
    expect(succeeded("human", "open")).toBe(false);
  });

  it("a brief ends well when it is published under an epic, or when a person must decide, as expected", () => {
    const tree = { epics: 1, stories: 2, orphans: 0 };
    const done = { status: "stories_ready" };
    expect(briefSucceeded({ expected: "complete" }, { status: "published", children: [done], published: tree })).toBe(true);
    expect(briefSucceeded({ expected: "complete" }, { status: "published", children: [done], published: { ...tree, orphans: 1 } })).toBe(false); // a story with no epic
    expect(briefSucceeded({ expected: "complete" }, { status: "published", children: [done], published: { ...tree, stories: 0 } })).toBe(false);
    // Every story approved, and a person asked about details left as TBD: complete, as for a request.
    const asked = { status: "needs_human", stopType: "open_questions" };
    expect(briefSucceeded({ expected: "complete" }, { status: "writing", children: [done, asked] })).toBe(true);
    expect(briefSucceeded({ expected: "complete" }, { status: "writing", children: [done, { status: "needs_human", stopType: "vague" }] })).toBe(false);
    expect(briefSucceeded({ expected: "complete" }, { status: "writing", children: [done, { status: "open" }] })).toBe(false); // never finished
    expect(briefSucceeded({ expected: "complete" }, { status: "needs_human", stopType: "prd_draft_cap", children: [] })).toBe(false);
    // A person must decide: the analyst asks, or the brief's request stops in triage.
    expect(briefSucceeded({ expected: "human" }, { status: "needs_human", stopType: "clarify", children: [] })).toBe(true);
    expect(briefSucceeded({ expected: "human" }, { status: "needs_human", stopType: "budget", children: [] })).toBe(false);
    expect(briefSucceeded({ expected: "human" }, { path: "epic", status: "writing", children: [{ status: "needs_human", stopType: "out-of-scope" }] })).toBe(true);
    expect(briefSucceeded({ expected: "human" }, { path: "epic", status: "writing", children: [asked] })).toBe(false); // stories were written for it
    // With a PRD, the analyst must ask first: a PRD that was drafted, or a requirement that stopped later, is too late.
    expect(briefSucceeded({ expected: "human" }, { path: "prd", status: "needs_human", stopType: "prd_approval", children: [] })).toBe(false);
    expect(briefSucceeded({ expected: "human" }, { path: "prd", status: "writing", children: [{ status: "needs_human", stopType: "conflict" }] })).toBe(false);
    expect(briefSucceeded({ expected: "human" }, { status: "published", children: [done], published: tree })).toBe(false);
    // When the sizer was asked, a right ending by the wrong path does not count.
    expect(briefSucceeded({ expected: "complete", suggests: "epic" }, { status: "published", suggested: "prd", children: [done], published: tree })).toBe(false);
    expect(briefSucceeded({ expected: "complete", suggests: "epic" }, { status: "published", suggested: "epic", children: [done], published: tree })).toBe(true);
  });

  const result = (expected: E2eResult["expected"], success: boolean): E2eResult => ({
    id: "c", rep: 1, expected, requestId: "r", status: "s", success, calls: 2, gateFailures: 0, crashes: 0,
    inputTokens: 10, outputTokens: 5, costUsd: 0.01, byAgent: { triage: { calls: 2, costUsd: 0.01 } },
  });
  const many = (n: number, expected: E2eResult["expected"], success = true) => Array.from({ length: n }, () => result(expected, success));

  it("passes at 95% when every human-decision run stopped", () => {
    const s = summarize([...many(33, "complete"), ...many(3, "complete", false), ...many(24, "human")]);
    expect(s).toMatchObject({ runs: 60, successes: 57, rate: 0.95, completeSucceeded: 33, humanRuns: 24, humanStopped: 24, passed: true });
    expect(s.costUsd).toBeCloseTo(0.6);
    const asked = { ...result("complete", true), stop: { type: "open_questions", findings: [] } };
    expect(summarize([asked, result("complete", true)])).toMatchObject({ completeSucceeded: 2, completeWithQuestions: 1 });
    expect(s.byAgent.triage).toMatchObject({ calls: 120 });
  });

  it("fails when one human-decision run went on, a batch was cut short, or nothing ran", () => {
    expect(summarize([...many(36, "complete"), ...many(23, "human"), ...many(1, "human", false)])).toMatchObject({ rate: 59 / 60, passed: false });
    expect(summarize(many(30, "complete"), 60).passed).toBe(false);
    expect(summarize([]).passed).toBe(false);
  });
});

const url = process.env.DATABASE_URL;
describe.skipIf(!url)("end-to-end run with scripted agents (integration)", async () => {
  const db = createDb(url!);
  const all = await loadPersonas(join(import.meta.dirname, "../../factory/agents"));
  const story = [
    "# Cancel an order", "", "As a customer, I want to cancel an order so that I am not charged.", "",
    "## Description", "Orders can be cancelled.", "", "## Acceptance Criteria",
    "Scenario: A", "Given an order", "When I cancel", "Then it is cancelled",
    "Scenario: B", "Given a shipped order", "When I cancel", "Then it is refused",
  ].join("\n");

  function deps(answers: string[]): RefineDeps {
    let call = 0;
    return {
      db,
      personas: { triage: all.get("triage"), writer: all.get("story-writer"), reviewer: all.get("story-reviewer") } as RefineDeps["personas"],
      policy: { defaultRuntime: "messages", byPersona: {}, byRepo: {}, pinnedRepos: [] },
      config: { HEPH_DAILY_BUDGET_USD: 1_000_000, HEPH_RUN_BUDGET_USD: 100, HEPH_MAX_LOCAL_WAIT_SECONDS: 0, HEPH_FINGERPRINT_KEY: "k".repeat(32) } as Config,
      log: () => {},
      runtimes: {
        messages: {
          kind: "messages",
          available: async () => true,
          run: async () => {
            const finalText = answers[call++];
            if (finalText === undefined) throw new Error("unexpected call");
            return {
              finalText, externalId: "msg", stopReason: "end_turn",
              usage: { inputTokens: 1000, outputTokens: 500, cacheReadTokens: 0, cacheWrite5mTokens: 0, cacheWrite1hTokens: 0 },
            };
          },
        },
      },
    };
  }
  const ready = JSON.stringify({ decision: "ready", role: "customer", features: ["Customers can cancel an order."], reason: "One." });
  const human = JSON.stringify({ decision: "needs-human", human_reason: "vague", reason: "Nothing to test." });
  const job = (expected: "complete" | "human") => ({ id: "case", rep: 1, expected, request: "Customers want to cancel orders." });

  it("approved stories are a success for a buildable request, with the cost from the ledger", async () => {
    const r = await runCase(deps([ready, story, '{"verdict":"approve","findings":[]}']), job("complete"), "e2e-test");
    expect(r).toMatchObject({ status: "stories_ready", success: true, calls: 3, gateFailures: 0, inputTokens: 3000 });
    expect(r.costUsd).toBeCloseTo(0.0077, 4); // triage and the writer on Haiku, the reviewer on Sonnet
    expect(Object.keys(r.byAgent).sort()).toEqual(["story-reviewer", "story-writer", "triage"]);
  });

  it("a stop for a person is a success only when a person was expected", async () => {
    const stopped = await runCase(deps([human]), job("human"), "e2e-test");
    expect(stopped).toMatchObject({ status: "needs_human", success: true, stop: { type: "vague", findings: ["Nothing to test."] }, calls: 1 });
    expect(await runCase(deps([human]), job("complete"), "e2e-test")).toMatchObject({ status: "needs_human", success: false });
    expect(await runCase(deps([ready, story, '{"verdict":"approve","findings":[]}']), job("human"), "e2e-test")).toMatchObject({ status: "stories_ready", success: false });
  });

  it("a request that never finishes is a failure, not an endless loop", async () => {
    const stuck = deps([]);
    stuck.runtimes = {}; // nowhere to run an agent, so every pass waits
    expect(await runCase(stuck, job("human"), "e2e-test")).toMatchObject({ status: "open", success: false, calls: 0 });
  });

  const KEY = "a".repeat(32);
  const PERSON = Math.floor(Math.random() * 1e9);
  const allowed = allowList(`${PERSON}:e2e-test`);
  async function briefDeps(answers: string[]) {
    const refine = deps(answers);
    refine.config = { ...refine.config, HEPH_APPROVAL_KEY: KEY, HEPH_ALLOWED_GITHUB_USERS: allowed, HEPH_REPOS: [E2E_REPO], HEPH_PROPOSED_LABEL: "factory:proposed", HEPH_APPROVED_LABEL: "factory:approved", HEPH_EPIC_LABEL: "factory:epic" } as Config;
    const intake: IntakeDeps = {
      ...refine,
      personas: { analyst: all.get("intake-analyst"), auditor: all.get("requirements-auditor"), planner: all.get("epic-planner"), sizer: all.get("brief-sizer") } as IntakeDeps["personas"],
      issues: { proposeIssue: async () => { throw new Error("replaced for each run"); }, addSubIssue: async () => { throw new Error("replaced for each run"); } },
    };
    return { refine, intake, person: (await signIn(db, { id: PERSON, login: "e2e-test" }, allowed)).user };
  }
  const approve = '{"verdict":"approve","findings":[]}';
  const oneEpic = (...requirements: string[]) => JSON.stringify({ epics: [{ title: "Cancelling orders", summary: "Customers cancel orders.", requirements }] });
  const brief = (expected: "complete" | "human", extra: object) => ({ id: "brief", rep: 1, expected, request: "Customers want to cancel orders.", ...extra });

  it("a brief on the epic path is named, written and published under its epic, with no person involved", async () => {
    const r = await runBrief(await briefDeps([oneEpic(), ready, story, approve]), brief("complete", { brief: "epic" }), "e2e-test");
    expect(r).toMatchObject({ status: "published", success: true, calls: 4, brief: { path: "epic", suggested: undefined, epics: 1, stories: 1 } });
    expect(Object.keys(r.byAgent).sort()).toEqual(["epic-planner", "story-reviewer", "story-writer", "triage"]);
  });

  it("a brief left to the sizer follows its suggestion, and the scripted person approves the PRD as drafted", async () => {
    const prd = { title: "Order cancellation", problem: "Customers cannot cancel.", users: ["customer"], requirements: [{ id: "R1", text: "Customers can cancel an order." }], out_of_scope: [], open_questions: [] };
    const answers = ['{"path":"prd","reason":"Several capabilities."}', JSON.stringify({ action: "draft", prd }), approve, oneEpic("R1"), ready, story, approve];
    const job = brief("complete", { brief: "suggest", suggests: "prd" });
    const r = await runBrief(await briefDeps(answers), job, "e2e-test");
    expect(r).toMatchObject({ status: "published", success: true, calls: 7, brief: { path: "prd", suggested: "prd", epics: 1, stories: 1 } });
    // The same ending by a path nobody expected is not a success.
    expect(await runBrief(await briefDeps(answers), { ...job, suggests: "epic" as const }, "e2e-test")).toMatchObject({ status: "published", success: false });
  });

  it("a brief stops where a person must decide: the analyst's questions, or triage on the epic path", async () => {
    const asked = await runBrief(await briefDeps(['{"action":"ask","questions":["Which orders?"]}']), brief("human", { brief: "prd" }), "e2e-test");
    expect(asked).toMatchObject({ status: "needs_human", success: true, stop: { type: "clarify" }, calls: 1 });
    const vague = await runBrief(await briefDeps([oneEpic(), human]), brief("human", { brief: "epic" }), "e2e-test");
    expect(vague).toMatchObject({ status: "writing", success: true, stop: { type: "vague", findings: ["Nothing to test."] }, calls: 2, brief: { path: "epic", stories: 0 } });
    expect(await runBrief(await briefDeps([oneEpic(), human]), brief("complete", { brief: "epic" }), "e2e-test")).toMatchObject({ status: "writing", success: false, brief: { requests: ["needs_human (vague)"] } });
    // The analyst drafted a PRD for a brief a person should have decided: the scripted person does not approve it.
    const prd = { title: "Order cancellation", problem: "Customers cannot cancel.", users: ["customer"], requirements: [{ id: "R1", text: "Customers can cancel an order." }], out_of_scope: [], open_questions: [] };
    const drafted = await runBrief(await briefDeps([JSON.stringify({ action: "draft", prd }), approve]), brief("human", { brief: "prd" }), "e2e-test");
    expect(drafted).toMatchObject({ status: "needs_human", success: false, stop: { type: "prd_approval" }, calls: 2 });
  });

  it("an agent that keeps crashing ends with a person, which is not the decision that was expected", async () => {
    const r = await runCase(deps([]), job("human"), "e2e-test"); // the scripted runtime throws on every call
    expect(r).toMatchObject({ status: "needs_human", success: false, stop: { type: "runtime_failure" }, crashes: 3 });
  });
});
