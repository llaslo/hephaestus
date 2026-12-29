import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createDb, loadPersonas, type Config } from "@hephaestus/core";
import type { RefineDeps } from "@hephaestus/worker/flows/refine";
import { loadDataset, runCase, succeeded, summarize, type E2eResult } from "../src/e2e-run.js";

describe("end-to-end dataset", () => {
  const cases = loadDataset();

  it("has 20 requests, 8 of which a person must decide", () => {
    expect(cases).toHaveLength(20);
    expect(new Set(cases.map((c) => c.id)).size).toBe(20);
    expect(cases.filter((c) => c.expected === "human")).toHaveLength(8); // three runs each: the 24 human-decision runs
    expect(cases.every((c) => (c.expected === "complete" || c.expected === "human") && c.request.trim())).toBe(true);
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

  it("an agent that keeps crashing ends with a person, which is not the decision that was expected", async () => {
    const r = await runCase(deps([]), job("human"), "e2e-test"); // the scripted runtime throws on every call
    expect(r).toMatchObject({ status: "needs_human", success: false, stop: { type: "runtime_failure" }, crashes: 3 });
  });
});
