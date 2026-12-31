/** Each ported agent once, with a scripted runtime, against a real PostgreSQL. */
import { describe, expect, it } from "vitest";
import {
  createDb, eq, promptHash, route, schema,
  type AgentTask, type OutputName, type Persona,
} from "@hephaestus/core";
import { loadTestPersonas } from "./personas.js";
import { runOperation, type OperationRequest } from "../src/operation.js";

const url = process.env.DATABASE_URL;
const usage = { inputTokens: 1000, outputTokens: 500, cacheReadTokens: 0, cacheWrite5mTokens: 0, cacheWrite1hTokens: 0 };
const STORY = [
  "# Cancel an order", "", "As a customer, I want to cancel an order so that I am not charged.", "",
  "## Description", "Orders can be cancelled.", "", "## Acceptance Criteria",
  "Scenario: A", "Given an order", "When I cancel", "Then it is cancelled",
  "Scenario: B", "Given a shipped order", "When I cancel", "Then it is refused",
].join("\n");

describe.skipIf(!url)("running one operation (integration)", async () => {
  const db = createDb(url!);
  const personas = await loadTestPersonas();

  async function run(name: string, input: Record<string, string>, finalText: string, extra: Partial<OperationRequest<OutputName>> = {}, stopReason = "end_turn") {
    const persona = personas.get(name) as Persona;
    const tasks: AgentTask[] = [];
    const decision = route({ category: persona.category, attempt: 1, defaultTierOverride: persona.defaultTier });
    if (decision.kind !== "run") throw new Error("unexpected");
    const outcome = await runOperation({ db, log: () => undefined }, {
      persona, route: decision, input,
      runtime: {
        kind: "messages", available: async () => true,
        run: async (task) => (tasks.push(task), { finalText, usage, externalId: "msg", stopReason }),
      },
      ledger: { description: "test", attempt: 1 },
      leakCheck: (o) => ({ gate: "secret-leak", passed: !o.includes("hunter2"), findings: [] }),
      ...extra,
    });
    const [row] = await db.select().from(schema.operations).where(eq(schema.operations.id, outcome.operationId));
    return { outcome, row: row!, task: tasks[0]!, persona };
  }

  it.each([
    ["triage", { request: "REQ", context: "" }, '{"decision":"needs-human","human_reason":"vague","reason":"r"}'],
    ["story-writer", { request: "REQ", findings: "", context: "" }, STORY],
    ["story-reviewer", { request: "REQ", story: STORY, context: "" }, '{"verdict":"approve","findings":[]}'],
  ])("%s writes a complete ledger row", async (name, input, output) => {
    const { outcome, row, task, persona } = await run(name, input, output);
    expect(outcome.kind).toBe("passed");
    expect(task).toMatchObject({ systemPrompt: "", model: "claude-sonnet-5-5", allowedTools: [] });
    expect(task.prompt).toContain("REQ");
    expect(task.prompt).not.toContain("{{");
    expect(row).toMatchObject({
      persona: name, runtime: "messages", tier: "sonnet", status: "succeeded", externalId: "msg",
      promptVersion: persona.version, promptSha256: promptHash(persona.promptTemplate!),
      inputTokens: 1000, outputTokens: 500, costUsd: "0.007000", costSource: "computed", budgetUsd: "0.200000",
    });
  });

  it("gates on leaks, shape, role and the caller's own check, and still records the cost", async () => {
    const input = { request: "REQ", findings: "", context: "" };
    const cases = [
      await run("story-writer", input, `${STORY}\nhunter2`),
      await run("story-writer", input, "not a story"),
      await run("story-writer", input, STORY, { outputOptions: { role: "warehouse lead" } }),
      await run("story-writer", input, STORY, { gate: () => ({ gate: "own", passed: false, findings: ["no"] }) }),
      await run("story-writer", input, STORY, {}, "max_tokens"),
    ];
    expect(cases.map((c) => [c.outcome.kind, c.row.status, c.row.gate, c.row.costUsd])).toEqual(
      ["secret-leak", "G2-story", "G2-story", "own", "G0-schema"].map((gate) => ["failed_gate", "failed_gate", gate, "0.007000"]),
    );
  });

  it("refuses a bad variable before opening a ledger row", async () => {
    await expect(run("triage", { reqest: "typo" }, "")).rejects.toThrow("not given: request");
  });
});
