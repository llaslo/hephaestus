/** Managed Agents runtime failure handling, with a scripted Anthropic client. */
import type Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import { RuntimeFailure, type AgentTask } from "@hephaestus/core";
import { ManagedAgentsRuntime } from "../src/runtimes/managed.js";

const task: AgentTask = {
  operationId: "op", persona: "p", model: "m", systemPrompt: "s", prompt: "x",
  maxTurns: 1, budgetUsd: 0.25, allowedTools: [], maxOutputTokens: 100, timeoutMs: 50,
};
const usage = { input_tokens: 10, output_tokens: 5, list_cost: { amount: "3" } };

function client(opts: { events?: () => AsyncGenerator<unknown>; hang?: boolean; createError?: Error; statuses?: string[] }) {
  const sent: string[] = [];
  const statuses = [...(opts.statuses ?? ["idle"])];
  const sessions = {
    create: async () => {
      if (opts.createError) throw opts.createError;
      return { id: "sesn" };
    },
    retrieve: async () => ({ status: statuses.length > 1 ? statuses.shift() : statuses[0], usage }),
    events: {
      send: async (_id: string, body: { events: { type: string }[] }) => void sent.push(...body.events.map((e) => e.type)),
      stream: async () => {
        const controller = new AbortController();
        // Like the SDK's Stream: aborting ends iteration without throwing.
        const silent = async function* () {
          await new Promise<void>((r) => controller.signal.addEventListener("abort", () => r()));
        };
        return Object.assign((opts.hang ? silent : opts.events!)(), { controller });
      },
    },
  };
  return { api: { beta: { sessions } } as unknown as Anthropic, sent };
}
const run = (c: Anthropic) => new ManagedAgentsRuntime(c, "a", "e", 1).run(task);
const failure = async (c: Anthropic) => {
  const err = await run(c).then(() => undefined, (e: unknown) => e);
  expect(err).toBeInstanceOf(RuntimeFailure);
  return err as RuntimeFailure;
};

describe("managed runtime", () => {
  it("returns text and provider cost", async () => {
    const { api, sent } = client({
      events: async function* () {
        yield { type: "agent.message", content: [{ type: "text", text: "hi" }] };
        yield { type: "session.status_idle", stop_reason: { type: "end_turn" } };
      },
    });
    expect(await run(api)).toMatchObject({ finalText: "hi", providerCostUsd: 0.03, stopReason: "end_turn" });
    expect(sent).toEqual(["user.message"]);
  });

  it("times out a silent stream, interrupts it, and still reports usage", async () => {
    const { api, sent } = client({ hang: true, statuses: ["running", "running", "idle"] });
    expect(await run(api)).toMatchObject({ stopReason: "timeout", providerCostUsd: 0.03 });
    expect(sent).toContain("user.interrupt");
  });

  it("keeps the cost of a session whose stream broke", async () => {
    const { api } = client({
      events: async function* () {
        throw new Error("socket closed");
      },
    });
    expect((await failure(api)).partial).toMatchObject({ externalId: "sesn", providerCostUsd: 0.03 });
  });

  it("reports usage as unknown when the session will not stop", async () => {
    const { api } = client({ hang: true, statuses: ["running"] });
    expect((await failure(api)).partial.usage).toBeUndefined();
  });

  it("records a session that was never created as free", async () => {
    const { api } = client({ createError: new Error("503") });
    expect((await failure(api)).partial.usage).toMatchObject({ inputTokens: 0, outputTokens: 0 });
  });
});
