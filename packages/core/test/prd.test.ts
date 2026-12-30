import { describe, expect, it } from "vitest";
import { checkOutput, intakeContract, prdAuditContract, prdGate, renderPrd, type Prd } from "../src/index.js";

const prd = (over: Partial<Prd> = {}): Prd => ({
  title: "Reprint labels",
  problem: "Labels get torn.",
  users: ["warehouse lead"],
  requirements: [{ id: "R1", text: "Warehouse leads can reprint a label." }, { id: "R2", text: "Warehouse leads can void a label." }],
  out_of_scope: [],
  open_questions: [],
  ...over,
});
const draft = (p: unknown) => JSON.stringify({ action: "draft", prd: p });

describe("G1 code checks", () => {
  it("passes a PRD numbered in order", () => {
    expect(prdGate(prd())).toEqual({ gate: "G1-prd", passed: true, findings: [] });
  });

  it("refuses IDs out of order, repeats, and hidden unknowns", () => {
    const req = (id: string, text: string) => ({ id, text });
    expect(prdGate(prd({ requirements: [req("R2", "a"), req("R1", "b")] })).findings).toHaveLength(2);
    expect(prdGate(prd({ requirements: [req("R1", "Leads can  reprint."), req("R2", "leads can reprint.")] })).findings).toEqual(["R2 repeats R1"]);
    expect(prdGate(prd({ requirements: [req("R1", "Cancel within TBD minutes.")] })).findings[0]).toContain("open_questions");
    expect(prdGate(prd({ requirements: [req("R1", "Log in with [REDACTED].")] })).findings[0]).toContain("credentials");
    // TBD as part of another word is fine
    expect(prdGate(prd({ requirements: [req("R1", "Show the TBDX code.")] })).passed).toBe(true);
  });

  it("renders every section, and says so when one is empty", () => {
    const md = renderPrd(prd({ open_questions: ["R1: how many?"] }));
    expect(md).toContain("# Reprint labels");
    expect(md).toContain("- **R2** Warehouse leads can void a label.");
    expect(md).toContain("## Out of scope\nNone.");
    expect(md).toContain("## Open questions\n- R1: how many?");
  });
});

describe("intake contract", () => {
  it("accepts questions or a PRD, as bare JSON", () => {
    expect(intakeContract('{"action":"ask","questions":["What is slow?"]}').value).toEqual({ action: "ask", questions: ["What is slow?"] });
    expect(intakeContract(draft(prd())).verdict.passed).toBe(true);
    expect(intakeContract("```json\n" + draft(prd()) + "\n```").verdict.findings).toEqual(["JSON is wrapped in a code fence"]);
  });

  it("refuses a malformed answer", () => {
    const bad = [
      '{"action":"ask","questions":[]}',
      JSON.stringify({ action: "ask", questions: Array(6).fill("q?") }),
      draft(prd({ requirements: [] })),
      draft(prd({ users: [] })),
      draft(prd({ requirements: [{ id: "1", text: "x" }] })),
      draft({ ...prd(), open_questions: undefined }),
      '{"action":"wait"}',
    ];
    for (const b of bad) expect(intakeContract(b).value, b).toBeNull();
  });

  it("applies G1 to a draft, and refuses a second round of questions", () => {
    const outOfOrder = intakeContract(draft(prd({ requirements: [{ id: "R2", text: "x" }] })));
    expect(outOfOrder).toMatchObject({ value: null, verdict: { gate: "G1-prd", passed: false } });
    const again = intakeContract('{"action":"ask","questions":["And?"]}', { mayAsk: false });
    expect(again.value).toBeNull();
    expect(again.verdict.findings[0]).toContain("write the PRD now");
    expect(checkOutput("intake", { finalText: '{"action":"ask","questions":["And?"]}', stopReason: "end_turn" }, { mayAsk: false }).value).toBeNull();
    expect(checkOutput("intake", { finalText: draft(prd()), stopReason: "max_tokens" }).value).toBeNull();
  });
});

describe("PRD audit contract", () => {
  it("ties the verdict to the findings", () => {
    const finding = { type: "invention", detail: "R2 is not in the brief" };
    expect(prdAuditContract('{"verdict":"approve","findings":[]}').verdict.passed).toBe(true);
    expect(prdAuditContract(JSON.stringify({ verdict: "revise", findings: [finding] })).verdict.passed).toBe(true);
    expect(prdAuditContract(JSON.stringify({ verdict: "approve", findings: [finding] })).value).toBeNull();
    expect(prdAuditContract('{"verdict":"revise","findings":[]}').value).toBeNull();
    expect(prdAuditContract(JSON.stringify({ verdict: "revise", findings: [{ type: "style", detail: "d" }] })).value).toBeNull();
  });
});

describe("G2 and publishing", async () => {
  const { EpicPlanSchema, epicIssue, epicMarker, epicsGate, loadConfig, storyIssue, storyMarker, traceGate } = await import("../src/index.js");

  it("G2 passes only when every requirement has a story, and says what happened to one that has none", () => {
    expect(traceGate([{ ref: "R1", stories: 2 }, { ref: "R2", stories: 1 }])).toEqual({ gate: "G2-trace", passed: true, findings: [] });
    expect(traceGate([{ ref: "R1", stories: 1 }, { ref: "R2", stories: 0, why: "a person rejected it" }, { ref: "R3", stories: 0 }])).toEqual({
      gate: "G2-trace", passed: false, findings: ["R2 has no story: a person rejected it", "R3 has no story"],
    });
  });

  it("a story becomes an issue titled by its heading, with its source and a marker to find it by", () => {
    const draft = { body: "# Reprint a label\n\nAs a warehouse lead, I want...\n", feature: "Reprint.", requestId: "req-1", featureIndex: 2 };
    const issue = storyIssue(draft, { prdTitle: "Labels", ref: "R1" });
    expect(issue.title).toBe("Reprint a label");
    expect(issue.body).toBe(
      `As a warehouse lead, I want...\n\n---\nProposed by Hephaestus from requirement R1 of the PRD "Labels". Nothing is built from it until a person approves it.\n${storyMarker("req-1", 2)}`,
    );
    expect(issue.marker).toBe("<!-- hephaestus:story:req-1:2 -->");
    // A story without a heading keeps all its text, and is titled by what was asked for.
    expect(storyIssue({ ...draft, body: "As a lead..." }, { prdTitle: "Labels", ref: "R1" })).toMatchObject({ title: "Reprint." });
  });

  it("a story's issue names its epic, and its requirement when there is a PRD", () => {
    const draft = { body: "# Reprint a label\n\nAs a lead...\n", feature: "Reprint.", requestId: "req-1", featureIndex: 0 };
    expect(storyIssue(draft, { prdTitle: "Labels", ref: "R1", epicTitle: "Reprinting" }).body).toContain(
      'Proposed by Hephaestus from requirement R1 of the PRD "Labels", in the epic "Reprinting". Nothing is built from it until a person approves it.',
    );
    expect(storyIssue(draft, { epicTitle: "Reprinting" }).body).toContain('Proposed by Hephaestus for the epic "Reprinting". Nothing is built from it until a person approves it.');
  });

  it("an epic becomes an issue with its summary, the requirements it covers, and a marker to find it by", () => {
    const epic = { id: "epic-1", title: "Reprinting", summary: "Leads can reprint labels.\n" };
    const issue = epicIssue(epic, { prdTitle: "Labels", requirements: [{ ref: "R1", text: "Reprint a label." }, { ref: "R3", text: "Log each reprint." }] });
    expect(issue).toEqual({
      title: "Reprinting",
      marker: "<!-- hephaestus:epic:epic-1 -->",
      body:
        'Leads can reprint labels.\n\n## Requirements\n- **R1** Reprint a label.\n- **R3** Log each reprint.\n\n---\n' +
        'Proposed by Hephaestus from the PRD "Labels". This is an epic: its stories are its sub-issues. Nothing is built from an epic, only from a story a person approves.\n' +
        epicMarker("epic-1"),
    });
    // Without a PRD there are no requirements to list.
    const alone = epicIssue(epic, null).body;
    expect(alone).not.toContain("## Requirements");
    expect(alone).toContain("Proposed by Hephaestus from a brief.");
  });

  it("the epics gate wants every requirement of the PRD in exactly one epic", () => {
    const source = { path: "prd" as const, requirements: ["R1", "R2", "R3"] };
    const epic = (title: string, ...requirements: string[]) => ({ title, summary: "s", requirements });
    expect(epicsGate({ epics: [epic("A", "R1", "R3"), epic("B", "R2")] }, source)).toEqual({ gate: "G1-epics", passed: true, findings: [] });
    expect(epicsGate({ epics: [epic("A", "R1", "R2", "R3")] }, source).passed).toBe(true); // one epic for a small PRD is fine
    expect(epicsGate({ epics: [epic("A", "R1", "R2"), epic("a ", "R2", "R2", "R4"), epic("C")] }, source).findings).toEqual([
      "epic 2 has the same title as epic 1: give each epic its own",
      "R2 is in epic 1 and epic 2: put each requirement in exactly one epic",
      "epic 2 lists R2 twice",
      "epic 2 lists R4, which the PRD does not have",
      "epic 3 has no requirements: every epic covers at least one",
      "R3 is in no epic: put each requirement in exactly one epic",
    ]);
    expect(epicsGate({ epics: [] }, source).passed).toBe(false);
    expect(epicsGate({ epics: [epic("x".repeat(121), "R1", "R2", "R3")] }, source).findings).toEqual(["epic 1 has a title of 121 characters: the limit is 120"]);
  });

  it("the epics gate wants exactly one epic, with no requirements, when there is no PRD", () => {
    const epic = (title: string, ...requirements: string[]) => ({ title, summary: "s", requirements });
    expect(epicsGate({ epics: [epic("A")] }, { path: "epic" })).toEqual({ gate: "G1-epics", passed: true, findings: [] });
    expect(epicsGate({ epics: [epic("A"), epic("B", "R1")] }, { path: "epic" }).findings).toEqual([
      "there are 2 epics: a brief without a PRD is exactly one epic",
      "epic 2 lists requirements, and there is no PRD: leave requirements empty",
    ]);
  });

  it("a planner's output is accepted only as bare JSON that passes the epics gate for its source", () => {
    const text = JSON.stringify({ epics: [{ title: "A", summary: "s", requirements: ["R1"] }] });
    const result = { finalText: text, stopReason: "end_turn" };
    expect(checkOutput("epics", result, { epicSource: { path: "prd", requirements: ["R1"] } }).value).toMatchObject({ epics: [{ title: "A" }] });
    expect(checkOutput("epics", result, { epicSource: { path: "prd", requirements: ["R1", "R2"] } })).toMatchObject({ value: null, verdict: { gate: "G1-epics", findings: ["R2 is in no epic: put each requirement in exactly one epic"] } });
    expect(checkOutput("epics", result, { epicSource: { path: "epic" } }).value).toBeNull();
    expect(checkOutput("epics", { ...result, finalText: `\`\`\`json\n${text}\n\`\`\`` }, { epicSource: { path: "prd", requirements: ["R1"] } }).verdict.findings).toEqual(["JSON is wrapped in a code fence"]);
    expect(() => checkOutput("epics", result)).toThrow("without its source");
  });

  it("an epic plan needs a title and a summary for each epic, and requirement IDs that look like one", () => {
    const plan = (over: object) => EpicPlanSchema.safeParse({ epics: [{ title: "A", summary: "s", requirements: ["R1"], ...over }] }).success;
    expect(plan({})).toBe(true);
    expect(plan({ requirements: [] })).toBe(true);
    expect(plan({ title: " " })).toBe(false);
    expect(plan({ summary: "" })).toBe(false);
    expect(plan({ requirements: ["1"] })).toBe(false);
    expect(plan({ title: "x".repeat(121) })).toBe(false);
    expect(EpicPlanSchema.safeParse({ epics: [] }).success).toBe(false);
  });

  it("refuses to start when proposed issues would carry the approved label", () => {
    const env = { DATABASE_URL: "postgres://u:p@127.0.0.1:5440/d", ANTHROPIC_API_KEY: "k", GITHUB_APP_ID: "1", GITHUB_APP_PRIVATE_KEY_PATH: "/k.pem" };
    expect(loadConfig(env).HEPH_PROPOSED_LABEL).toBe("factory:proposed");
    expect(() => loadConfig({ ...env, HEPH_PROPOSED_LABEL: "factory:approved" })).toThrow("HEPH_PROPOSED_LABEL: must differ from HEPH_APPROVED_LABEL");
    // The epic label is what keeps an epic from being built.
    expect(loadConfig(env).HEPH_EPIC_LABEL).toBe("factory:epic");
    for (const taken of ["factory:approved", "factory:proposed"]) {
      expect(() => loadConfig({ ...env, HEPH_EPIC_LABEL: taken })).toThrow("HEPH_EPIC_LABEL: must differ from HEPH_APPROVED_LABEL and HEPH_PROPOSED_LABEL");
    }
  });
});
