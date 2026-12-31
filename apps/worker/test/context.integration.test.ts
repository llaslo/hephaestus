/** Project context: every agent of a request reads it as background, and a story may name only the project's own sources. Against a real PostgreSQL. */
import { describe, expect, it } from "vitest";
import { createDb, createProject, eq, schema, submitRequest, type AgentTask, type Config } from "@hephaestus/core";
import { loadTestPersonas } from "./personas.js";
import { runRefine, type RefineDeps } from "../src/flows/refine.js";

const url = process.env.DATABASE_URL;
const KEY = "k".repeat(32);
const usage = { inputTokens: 1000, outputTokens: 500, cacheReadTokens: 0, cacheWrite5mTokens: 0, cacheWrite1hTokens: 0 };

const READY = JSON.stringify({ decision: "ready", role: "customer", features: ["Customers can cancel an order."], reason: "One capability." });
const APPROVE = JSON.stringify({ verdict: "approve", findings: [] });
const story = (then: string) =>
  [
    "# Cancel an order", "", "As a customer, I want to cancel an order so that I am not charged.", "",
    "## Description", "Orders can be cancelled.", "", "## Acceptance Criteria",
    "Scenario: A", "Given an order", "When I cancel", then,
    "Scenario: B", "Given a shipped order", "When I cancel", "Then it is refused",
  ].join("\n");

describe.skipIf(!url)("project context (integration)", async () => {
  const db = createDb(url!);
  const all = await loadTestPersonas();
  const personas = { triage: all.get("triage"), writer: all.get("story-writer"), reviewer: all.get("story-reviewer") } as RefineDeps["personas"];
  const tag = Math.random().toString(36).slice(2, 8);

  async function setup(project: { description: string; context: string }, steps: string[]) {
    const made = await createProject(db, { name: `Context ${tag} ${Math.random().toString(36).slice(2, 8)}`, repos: [], issuesRepo: null, ...project }, null, []);
    const { request } = await submitRequest(db, { text: "Customers want to cancel orders.", source: "test", projectId: made.id }, KEY);
    const calls: AgentTask[] = [];
    const deps: RefineDeps = {
      db, personas,
      policy: { defaultRuntime: "messages", byPersona: {}, byRepo: {}, pinnedRepos: [] },
      config: { HEPH_DAILY_BUDGET_USD: 1_000_000, HEPH_RUN_BUDGET_USD: 100, HEPH_MAX_LOCAL_WAIT_SECONDS: 0, HEPH_FINGERPRINT_KEY: KEY } as Config,
      log: () => undefined,
      runtimes: {
        messages: {
          kind: "messages",
          available: async () => true,
          run: async (task) => {
            const text = steps[calls.length];
            calls.push(task);
            if (text === undefined) throw new Error("unexpected call");
            return { usage, externalId: "msg", stopReason: "end_turn", finalText: text };
          },
        },
      },
    };
    return {
      calls,
      go: () => runRefine(deps, request.id),
      status: async () => (await db.select().from(schema.requests).where(eq(schema.requests.id, request.id)))[0]!.status,
      ops: () => db.select().from(schema.operations).where(eq(schema.operations.storyRef, `request:${request.id}`)).orderBy(schema.operations.startedAt),
      drafts: () => db.select().from(schema.storyDrafts).where(eq(schema.storyDrafts.requestId, request.id)),
    };
  }

  it("gives the project's description and context to triage, the writer and the reviewer, as one marked block", async () => {
    const marked = story("Then the refund arrives within 5 working days (from: Project context)");
    const t = await setup({ description: "The web shop.", context: "Refunds arrive within 5 working days." }, [READY, marked, APPROVE]);
    await t.go();
    expect(await t.status()).toBe("stories_ready");
    expect(t.calls).toHaveLength(3);
    const block = '<project_context>\n<source name="Project description">\nThe web shop.\n</source>\n<source name="Project context">\nRefunds arrive within 5 working days.\n</source>\n</project_context>';
    for (const call of t.calls) expect(call.prompt).toContain(block);
    expect((await t.drafts())[0]).toMatchObject({ body: marked, approvedAt: expect.any(Date) });
  });

  it("refuses a story whose mark names a source the project does not have, and asks the writer again with the reason", async () => {
    const t = await setup({ description: "", context: "Refunds arrive within 5 working days." }, [
      READY,
      story("Then the refund arrives within 5 working days (from: Architecture overview)"),
      story("Then the refund arrives within 5 working days (from: Project context)"),
      APPROVE,
    ]);
    await t.go();
    expect(await t.status()).toBe("stories_ready");
    expect((await t.ops()).map((o) => [o.step, o.status])).toEqual([
      ["triage", "succeeded"], ["f1-write-1", "failed_gate"], ["f1-write-1", "succeeded"], ["f1-review-1", "succeeded"],
    ]);
    expect(t.calls[2]!.prompt).toContain('the mark \\"(from: Architecture overview)\\" names a source the project does not have');
    expect(await t.drafts()).toHaveLength(1);
  });

  it("a project that says nothing about itself gives agents an empty background and allows no mark", async () => {
    const t = await setup({ description: "", context: "" }, [
      READY,
      story("Then the refund arrives within 5 working days (from: Project context)"),
      story("Then the refund arrives within TBD"),
      APPROVE,
    ]);
    await t.go();
    for (const call of t.calls) expect(call.prompt).not.toContain("<project_context>");
    expect((await t.ops()).map((o) => o.status)).toEqual(["succeeded", "failed_gate", "succeeded", "succeeded"]);
    expect(t.calls[2]!.prompt).toContain("the project has no context");
  });
});
