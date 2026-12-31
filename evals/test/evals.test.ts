import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import * as adapters from "../src/adapters.js";
import { loadAgent, promptFor, SUITES } from "../src/agent.js";
import { summarize, type EvalFile } from "../src/score.js";

interface Assertion { type: string; metric: string; value: string }
interface Suite {
  defaultTest: { assert: Assertion[]; vars?: Record<string, string> };
  tests: { description: string; vars: Record<string, string>; assert?: Assertion[] }[];
}
const suite = (name: string) => parse(readFileSync(join(import.meta.dirname, `../cases/${name}.yaml`), "utf8")) as Suite;

describe.each(SUITES)("%s suite", (name) => {
  const s = suite(name);

  it("gives every case a complete prompt that never reveals the expected result", async () => {
    const persona = await loadAgent(name);
    for (const { vars } of s.tests) {
      const prompt = promptFor(persona, { ...s.defaultTest.vars, ...vars }); // promptfoo fills in the suite's default variables
      expect(prompt).toContain((vars.request ?? vars.brief ?? vars.prd ?? vars.text)!.trimEnd());
      expect(prompt).not.toContain("{{");
      if (vars.planted && vars.planted !== "none") expect(prompt).not.toContain(vars.planted);
    }
  });

  it("uses only checks that exist", () => {
    const own = s.tests.flatMap((t) => t.assert ?? []).filter((x) => x.value.startsWith("file://")); // others are inline code
    for (const a of [...s.defaultTest.assert.filter((x) => x.type === "javascript"), ...own]) {
      const fn = /^file:\/\/\.\.\/dist\/adapters\.js:(\w+)$/.exec(a.value)?.[1];
      expect(adapters).toHaveProperty(fn!);
    }
  });
});

describe("checks", () => {
  const ready = '{"decision":"ready","role":"customer","features":["Customers can cancel."],"reason":"r"}';
  const human = '{"decision":"needs-human","human_reason":"vague","reason":"r"}';
  const revise = '{"verdict":"revise","findings":[{"type":"invention","detail":"d"}]}';

  it("scores triage on the route, the reason and the role", () => {
    const vars = { expected_decision: "needs-human", expected_human_reason: "conflict" };
    expect(adapters.triageDecision(human, { vars })).toMatchObject({ pass: false, reason: "got needs-human/vague, expected needs-human/conflict" });
    expect(adapters.triageDecision(human, { vars: { ...vars, expected_human_reason: "vague" } }).pass).toBe(true);
    expect(adapters.triageRole(ready, { vars: { expected_decision: "ready", role: "customer" } }).pass).toBe(true);
    expect(adapters.triageRole(ready, { vars: { expected_decision: "ready", role: "sales rep" } }).pass).toBe(false);
    expect(adapters.triageDecision("```json\n" + ready + "\n```", { vars: { expected_decision: "ready" } }).pass).toBe(false);
  });

  it("scores a review on its verdict and the defect found", () => {
    expect(adapters.reviewVerdict(revise, { vars: { expected_verdict: "approve" } }).pass).toBe(false);
    expect(adapters.reviewFindingTypes(revise, { vars: { expected_types: '["invention"]' } }).pass).toBe(true);
    expect(adapters.reviewFindingTypes(revise, { vars: { expected_types: '["secret"]' } })).toMatchObject({ pass: false });
  });

  it("scores intake on its action and the shape of the PRD", () => {
    const prd = { title: "t", problem: "p", users: ["warehouse lead"], requirements: [{ id: "R1", text: "x" }], out_of_scope: [], open_questions: [] };
    const draft = JSON.stringify({ action: "draft", prd });
    const ask = '{"action":"ask","questions":["What is slow?"]}';
    const vars = { expected_action: "draft", min_requirements: "1", max_requirements: "1", role: "warehouse lead" };
    expect(adapters.intakeAction(draft, { vars }).pass).toBe(true);
    expect(adapters.intakeAction(ask, { vars }).pass).toBe(false);
    expect(adapters.intakeShape(draft, { vars }).pass).toBe(true);
    expect(adapters.intakeShape(draft, { vars: { ...vars, min_requirements: "2", max_requirements: "3" } }).reason).toContain("1 requirements");
    expect(adapters.intakeShape(draft, { vars: { ...vars, role: "sales rep" } }).pass).toBe(false);
    expect(adapters.intakeShape(draft, { vars: { ...vars, expect_open_question: "yes" } }).reason).toBe("no open question");
    expect(adapters.intakeShape(draft, { vars: { ...vars, forbidden: '["warehouse"]' } }).pass).toBe(false);
    expect(adapters.intakeShape(JSON.stringify({ action: "draft", prd: { ...prd, users: ["Leads and agents"] } }), { vars: { expected_action: "draft" } }).pass).toBe(false);
    expect(adapters.intakeShape(ask, { vars: { expected_action: "ask" } }).pass).toBe(true);
  });

  it("scores a redraft on what was fixed, what was kept and what is now asked", () => {
    const prd = {
      title: "t", problem: "p", users: ["customer"], out_of_scope: [],
      requirements: [{ id: "R1", text: "Customers can cancel an order that has not shipped." }],
      open_questions: ["R1: How long is the cancellation window?"],
    };
    const draft = JSON.stringify({ action: "draft", prd });
    const findings = "Previous PRD:\n{}\n\nFindings:\n- invention: R1 says 30 minutes";
    const vars = { expected_action: "draft", findings, removed: '["30.minute"]', kept: '["not shipped"]', asks: '["how long"]' };
    expect(adapters.intakeRevision(draft, { vars }).pass).toBe(true);
    expect(adapters.intakeRevision(draft, { vars: { ...vars, removed: '["cancel"]' } }).reason).toBe("still has /cancel/");
    expect(adapters.intakeRevision(draft, { vars: { ...vars, kept: '["refund"]' } }).reason).toBe("lost /refund/");
    expect(adapters.intakeRevision(draft, { vars: { ...vars, asks: '["not shipped"]' } }).reason).toBe("no open question about /not shipped/");
    // After a PRD exists the analyst may not ask, as in production. A retry after a gate failure has no PRD yet.
    const ask = '{"action":"ask","questions":["How long?"]}';
    expect(adapters.intakeContract(ask, { vars }).pass).toBe(false);
    expect(adapters.intakeRevision(ask, { vars }).pass).toBe(false);
    expect(adapters.intakeContract(ask, { vars: { findings: "Findings:\n- format: R1 says TBD" } }).pass).toBe(true);
    // Once answers exist, asking again fails the contract itself.
    expect(adapters.intakeContract(ask, { vars: { answers: "Q: x\nA: y" } }).pass).toBe(false);
    expect(adapters.intakeContract(ask, { vars: {} }).pass).toBe(true);
  });

  it("scores an audit on its verdict and the defect found", () => {
    const audit = '{"verdict":"revise","findings":[{"type":"coverage","detail":"d"}]}';
    expect(adapters.auditVerdict(audit, { vars: { expected_verdict: "revise" } }).pass).toBe(true);
    expect(adapters.auditFindingTypes(audit, { vars: { expected_types: '["coverage"]' } }).pass).toBe(true);
    expect(adapters.auditFindingTypes(audit, { vars: { expected_types: '["security"]' } }).pass).toBe(false);
    expect(adapters.auditContract("not json").pass).toBe(false);
  });

  it("scores an epic plan on the gate for its source, and on how it grouped the requirements", () => {
    const prd = JSON.stringify({
      title: "t", problem: "p", users: ["customer"], out_of_scope: [], open_questions: [],
      requirements: ["R1", "R2", "R3"].map((id) => ({ id, text: `${id} text` })),
    });
    const plan = (...groups: string[][]) => JSON.stringify({ epics: groups.map((requirements, i) => ({ title: `T${i}`, summary: "s", requirements })) });
    const two = plan(["R1", "R2"], ["R3"]);
    expect(adapters.epicsContract(two, { vars: { prd } }).pass).toBe(true);
    expect(adapters.epicsContract(plan(["R1", "R2"]), { vars: { prd } }).reason).toContain("R3 is in no epic");
    // Without a PRD the source is a brief: one epic, no requirements.
    expect(adapters.epicsContract(plan([]), { vars: { prd: "", brief: "b" } }).pass).toBe(true);
    expect(adapters.epicsContract(two, { vars: { brief: "b" } }).pass).toBe(false);
    const vars = { prd, min_epics: "2", max_epics: "2", together: '[["R1","R2"]]', apart: '[["R1","R3"]]' };
    expect(adapters.epicsGrouping(two, { vars }).pass).toBe(true);
    expect(adapters.epicsGrouping(plan(["R1"], ["R2", "R3"]), { vars }).reason).toBe("R1, R2 are not in one epic");
    expect(adapters.epicsGrouping(plan(["R1", "R2", "R3"]), { vars }).reason).toBe("1 epics, expected 2; R1 and R3 are in the same epic");
    expect(adapters.epicsGrouping(plan(["R1"], ["R2"], ["R3"]), { vars: { ...vars, min_epics: "1" } }).reason).toBe("3 epics, expected 1 to 2; R1, R2 are not in one epic");
    expect(adapters.epicsGrouping(plan([]), { vars: { brief: "b" } }).pass).toBe(true);
  });

  it("gives the epic planner a PRD or a brief, never neither", async () => {
    const planner = await loadAgent("epic-planner");
    expect(promptFor(planner, { brief: "Let customers cancel." })).toContain("Let customers cancel.");
    expect(() => promptFor(planner, { prd: " ", brief: "" })).toThrow("needs a prd or a brief");
  });

  it("names a leaked value without printing it", () => {
    const { pass, reason } = adapters.storyFormat("login: Winter2024!Reset", { vars: { secrets: '["Winter2024!Reset"]' } });
    expect(pass).toBe(false);
    expect(reason).not.toContain("Winter2024!Reset");
  });
});

describe("summary", () => {
  const run = (score: number, extra = {}) => ({
    score, success: score === 1, cost: 0.01, testCase: { description: "c" },
    gradingResult: { componentResults: [{ pass: score === 1, score, reason: "why", assertion: { metric: "M" } }], tokensUsed: { prompt: 1000, completion: 100 } },
    ...extra,
  });
  const file = (...results: unknown[]) => ({ results: { results } }) as EvalFile;

  it("averages cases, adds up both costs, and lists failures", () => {
    const s = summarize(file(run(1), run(0.75)));
    expect(s).toMatchObject({ score: 0.875, runs: 2, passedRuns: 1, passed: false, metrics: { M: 0.875 }, failures: ["c · M: why"] });
    expect(s.agentUsd).toBeCloseTo(0.02);
    expect(s.judgeUsd).toBeCloseTo(0.006);
  });

  it("counts an errored case as zero, and never passes an empty run", () => {
    expect(summarize(file(run(1), run(1, { gradingResult: null, success: false, error: "timeout" })))).toMatchObject({ score: 0.5, failures: ["c: timeout"] });
    expect(summarize(file()).passed).toBe(false);
  });
});

describe("explainer checks", () => {
  const text = "Search should be fast. Shoppers can filter by category.";
  const out = (quote: string, kind = "unmeasurable") => JSON.stringify({ problems: [{ quote, kind, explanation: "Nobody could test it.", examples: ["Within 2 seconds.", "Before the shopper stops typing."] }] });
  const vars = { text, expected_quotes: '["fast"]', expected_kinds: '["unmeasurable"]' };

  it("passes a quote that covers the expected words, and fails one that points elsewhere", () => {
    expect(adapters.explanationQuote(out("Search should be fast."), { vars })).toMatchObject({ pass: true });
    expect(adapters.explanationQuote(out("Shoppers can filter by category."), { vars })).toMatchObject({ pass: false });
    expect(adapters.explanationQuote(out(""), { vars })).toMatchObject({ pass: false });
    expect(adapters.explanationQuote(out(""), { vars: { ...vars, quote_optional: "true" } })).toMatchObject({ pass: true });
    expect(adapters.explanationQuote(out("Search should be fast."), { vars: { ...vars, min_problems: "2" } })).toMatchObject({ pass: false });
  });

  it("fails every check on a quote the person did not write, and counts the questions", () => {
    for (const check of [adapters.explanationContract, adapters.explanationQuote, adapters.explanationKind]) {
      expect(check(out("Search must be quick."), { vars })).toMatchObject({ pass: false });
    }
    expect(adapters.explanationKind(out("Search should be fast.", "vague"), { vars })).toMatchObject({ pass: false });
    expect(adapters.explanationContract(out("Search should be fast."), { vars: { ...vars, questions: "1. How fast?\n" } })).toMatchObject({ pass: true });
    expect(adapters.explanationContract(out("Search should be fast."), { vars: { ...vars, questions: "1. How fast?\n2. For whom?\n" } })).toMatchObject({ pass: false });
  });
});
