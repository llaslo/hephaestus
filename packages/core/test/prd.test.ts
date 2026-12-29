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
  const { loadConfig, storyIssue, storyMarker, traceGate } = await import("../src/index.js");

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

  it("refuses to start when proposed issues would carry the approved label", () => {
    const env = { DATABASE_URL: "postgres://u:p@127.0.0.1:5440/d", ANTHROPIC_API_KEY: "k", GITHUB_APP_ID: "1", GITHUB_APP_PRIVATE_KEY_PATH: "/k.pem" };
    expect(loadConfig(env).HEPH_PROPOSED_LABEL).toBe("factory:proposed");
    expect(() => loadConfig({ ...env, HEPH_PROPOSED_LABEL: "factory:approved" })).toThrow("HEPH_PROPOSED_LABEL: must differ from HEPH_APPROVED_LABEL");
  });
});
