/** Spending limits for a project, a person and a brief, and the check before every agent step. Against a real PostgreSQL. */
import { describe, expect, it } from "vitest";
import {
  allowList, briefHolds, budgetHold, budgetStates, createDb, createProject, currentHolds, eq, holdWords, limitsFor, periodEnd, schema, setBudget, signIn, submitRequest,
  type AgentTask, type BudgetPeriod, type BudgetSubject, type Config,
} from "@hephaestus/core";
import { loadTestPersonas } from "./personas.js";
import { runRefine, type RefineDeps } from "../src/flows/refine.js";

const url = process.env.DATABASE_URL;
const KEY = "k".repeat(32);
const CEILING = 1_000_000;
const usage = { inputTokens: 1000, outputTokens: 500, cacheReadTokens: 0, cacheWrite5mTokens: 0, cacheWrite1hTokens: 0 }; // $0.007 on Sonnet
const READY = JSON.stringify({ decision: "ready", role: "customer", features: ["Customers can cancel an order."], reason: "One capability." });
const STORY = [
  "# Cancel", "", "As a customer, I want to cancel an order so that I am not charged.", "",
  "## Description", "Orders can be cancelled.", "", "## Acceptance Criteria",
  "Scenario: A", "Given an order", "When I cancel", "Then it is cancelled",
  "Scenario: B", "Given a shipped order", "When I cancel", "Then it is refused",
].join("\n");
const APPROVE = JSON.stringify({ verdict: "approve", findings: [] });

describe.skipIf(!url)("spending limits (integration)", async () => {
  const db = createDb(url!);
  const all = await loadTestPersonas();
  const personas = { triage: all.get("triage"), writer: all.get("story-writer"), reviewer: all.get("story-reviewer") } as RefineDeps["personas"];
  const tag = () => Math.random().toString(36).slice(2, 8);

  /** A person, a project of theirs, and one request of theirs in it, with agents that write an approved story. */
  async function setup() {
    const githubId = Math.floor(Math.random() * 1e9);
    const { user } = await signIn(db, { id: githubId, login: `alice-${tag()}` }, allowList(`${githubId}:alice`));
    const project = await createProject(db, { name: `Limits ${tag()}`, description: "", context: "", repos: [], issuesRepo: null }, user, []);
    const { request } = await submitRequest(db, { text: "Customers want to cancel orders.", source: "test", userId: user.id, projectId: project.id }, KEY);
    const calls: AgentTask[] = [];
    const replies = [READY, STORY, APPROVE];
    const deps: RefineDeps = {
      db, personas,
      policy: { defaultRuntime: "managed", byPersona: { triage: "messages", "story-writer": "messages", "story-reviewer": "messages" }, byRepo: {}, pinnedRepos: [] },
      config: { HEPH_DAILY_BUDGET_USD: CEILING, HEPH_RUN_BUDGET_USD: 100, HEPH_MAX_LOCAL_WAIT_SECONDS: 0, HEPH_FINGERPRINT_KEY: KEY } as Config,
      log: () => {},
      runtimes: {
        messages: {
          kind: "messages", available: async () => true,
          run: async (task) => {
            calls.push(task);
            return { usage, externalId: "msg", stopReason: "end_turn", finalText: replies[calls.length - 1] ?? "unexpected" };
          },
        },
      },
    };
    const id = request.id;
    const ids: Record<BudgetSubject, string> = { project: project.id, user: user.id, brief: id };
    return {
      id, user, project, calls, ids,
      go: () => runRefine(deps, id),
      row: async () => (await db.select().from(schema.requests).where(eq(schema.requests.id, id)))[0]!,
      limit: (subject: BudgetSubject, period: BudgetPeriod, usd: number | null) => setBudget(db, { subject, id: ids[subject], period }, usd, user.id),
    };
  }

  const cases: [BudgetSubject, BudgetPeriod][] = [["project", "day"], ["project", "week"], ["project", "month"], ["user", "day"], ["user", "week"], ["user", "month"], ["brief", "total"]];

  it.each(cases)("a %s limit for a %s holds the work before any agent runs, names itself, and lets go when raised", async (subject, period) => {
    const t = await setup();
    // Less than one step's allowance: the first step could pass it.
    await t.limit(subject, period, 0.01);
    await t.go();
    expect(t.calls).toHaveLength(0);
    const held = await t.row();
    expect(held.status).toBe("open");
    expect(held.hold).toMatchObject({ subject, period, subjectId: t.ids[subject], limitUsd: 0.01, committedUsd: 0, nextUsd: personas.triage.budgetUsd });
    expect(held.hold!.resumesAt).toBe(periodEnd(period, new Date(held.hold!.at))?.toISOString() ?? null);
    expect(await briefHolds(db, t.id)).toMatchObject([{ subject, period }]);
    expect((await currentHolds(db)).find((h) => h.hold.subjectId === t.ids[subject])?.briefs.map((b) => b.id)).toEqual([t.id]);

    await t.limit(subject, period, 50);
    await t.go();
    const done = await t.row();
    expect(done.status).toBe("stories_ready");
    expect(done.hold).toBeNull();
    expect(t.calls).toHaveLength(3);
    // What it spent counts against that limit.
    expect((await budgetStates(db, subject, t.ids[subject])).find((s) => s.period === period)).toMatchObject({ limitUsd: 50, spentUsd: 0.021, committedUsd: 0.021 });
    // Removing the limit leaves none.
    await t.limit(subject, period, null);
    expect((await budgetStates(db, subject, t.ids[subject])).find((s) => s.period === period)!.limitUsd).toBeNull();
  });

  it("a brief stops at its limit part of the way through, with a message naming it, and carries on when it is raised", async () => {
    const t = await setup();
    // Room for triage, but not for the writer after triage's cost.
    const limit = personas.writer.budgetUsd;
    expect(personas.triage.budgetUsd).toBeLessThanOrEqual(limit);
    await t.limit("brief", "total", limit);
    await t.go();
    expect(t.calls).toHaveLength(1);
    const held = await t.row();
    expect(held.status).toBe("open");
    expect(held.hold).toMatchObject({ subject: "brief", period: "total", limitUsd: limit, committedUsd: 0.007, resumesAt: null });
    const words = holdWords(held.hold!);
    expect(words.limit).toBe(`This brief has a limit of $${limit.toFixed(2)}`);
    expect(words.used).toContain("$0.01 is used in total");
    expect(words.change.href).toBe(`/briefs/${t.id}#limit`);
    // No question is asked: nothing here is for a person to decide.
    expect(await db.select().from(schema.decisionRequests).where(eq(schema.decisionRequests.requestId, t.id))).toEqual([]);

    await t.limit("brief", "total", limit + 5);
    await t.go();
    expect((await t.row()).status).toBe("stories_ready");
    // Triage was not paid for twice.
    expect(t.calls).toHaveLength(3);
  });

  it("the lowest of several limits wins, and the one named is the one with the least room", async () => {
    const t = await setup();
    await t.limit("project", "month", 100);
    await t.limit("user", "week", 50);
    expect(await budgetHold(db, t.id, 0.5, CEILING)).toBeNull();
    await t.limit("brief", "total", 0.25);
    expect(await budgetHold(db, t.id, 0.5, CEILING)).toMatchObject({ subject: "brief", limitUsd: 0.25 });
    // Two are passed: the project's day has less room than the brief.
    await t.limit("project", "day", 0.1);
    expect(await budgetHold(db, t.id, 0.5, CEILING)).toMatchObject({ subject: "project", period: "day", name: t.project.name });
    expect((await limitsFor(db, t.id, CEILING)).map((l) => `${l.subject}:${l.period}`).sort()).toEqual(["brief:total", "installation:day", "project:day", "project:month", "user:week"]);
    // The installation's ceiling is one more limit, and can be the lowest.
    expect(await budgetHold(db, t.id, 0.5, 0.0001)).toMatchObject({ subject: "installation", period: "day", subjectId: null });
  });

  it("a period rolls over: yesterday's spending does not count today, last week's not this week, and a brief's total never rolls", async () => {
    const t = await setup();
    await t.go();
    expect((await t.row()).status).toBe("stories_ready");
    for (const period of ["day", "week", "month"] as const) await t.limit("project", period, 0.03);
    await t.limit("brief", "total", 0.03);
    // $0.021 is spent, so a $0.01 step would pass every limit now.
    const now = new Date();
    const over = (when: Date) => limitsFor(db, t.id, CEILING, when).then((ls) => ls.filter((l) => l.committedUsd + 0.01 > l.limitUsd).map((l) => `${l.subject}:${l.period}`).sort());
    expect(await over(now)).toEqual(["brief:total", "project:day", "project:month", "project:week"]);
    expect(await over(periodEnd("day", now)!)).toEqual(expect.not.arrayContaining(["project:day"]));
    expect(await over(periodEnd("week", now)!)).toEqual(expect.not.arrayContaining(["project:day", "project:week"]));
    // After the month and the week have both ended, only the brief's own total is left.
    const later = new Date(Math.max(periodEnd("month", now)!.getTime(), periodEnd("week", now)!.getTime()));
    expect(await over(later)).toEqual(["brief:total"]);
  });

  it("work made from a brief counts against the brief, its project and the person who submitted it", async () => {
    const t = await setup();
    const other = await setup();
    const [child] = await db.insert(schema.requests).values({ body: "One requirement.", source: "brief", parentRequestId: t.id, projectId: t.project.id }).returning();
    const [run] = await db.insert(schema.workflowRuns).values({ requestId: child!.id, workflow: "refine", stage: "triage", status: "running" }).returning();
    await db.insert(schema.operations).values({
      workflowRunId: run!.id, storyRef: `request:${child!.id}`, persona: "triage", category: "requirements", description: "test", model: "claude-haiku-4-5", tier: "haiku", runtime: "messages",
      status: "succeeded", costUsd: "1.250000", costSource: "computed", budgetUsd: "2.000000",
    });
    // A step still running counts at its full allowance against a limit, and at nothing in what was spent.
    await db.insert(schema.operations).values({
      workflowRunId: run!.id, storyRef: `request:${child!.id}`, persona: "triage", category: "requirements", description: "test", model: "claude-haiku-4-5", tier: "haiku", runtime: "messages",
      status: "running", budgetUsd: "0.500000",
    });
    for (const subject of ["brief", "project", "user"] as const) {
      const [state] = await budgetStates(db, subject, t.ids[subject]);
      expect(state).toMatchObject({ spentUsd: 1.25, committedUsd: 1.75 });
      expect((await budgetStates(db, subject, other.ids[subject]))[0]).toMatchObject({ spentUsd: 0, committedUsd: 0 });
    }
    // The child is held by its brief's limit.
    await t.limit("brief", "total", 2);
    expect(await budgetHold(db, child!.id, 0.5, CEILING)).toMatchObject({ subject: "brief", subjectId: t.id, committedUsd: 1.75 });
    await db.update(schema.workflowRuns).set({ status: "failed" }).where(eq(schema.workflowRuns.id, run!.id));
  });

  it("refuses a limit that makes no sense", async () => {
    const t = await setup();
    await expect(t.limit("brief", "month", 5)).rejects.toThrow("one limit for all its work");
    await expect(t.limit("project", "total", 5)).rejects.toThrow("a day, a week or a month");
    await expect(t.limit("user", "day", 0)).rejects.toThrow("more than zero");
    await expect(setBudget(db, { subject: "brief", id: "00000000-0000-4000-8000-000000000000", period: "total" }, 5, null)).rejects.toThrow("No such brief.");
  });
});
