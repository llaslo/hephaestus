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
