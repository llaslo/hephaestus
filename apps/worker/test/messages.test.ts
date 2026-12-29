/** Messages API runtime, through the real SDK with a scripted HTTP layer. */
import Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import { RuntimeFailure, type AgentTask, type PriceList } from "@hephaestus/core";
import { MessagesRuntime } from "../src/runtimes/messages.js";

const task: AgentTask = {
  operationId: "op", persona: "triage", model: "claude-sonnet-5-5", systemPrompt: "", prompt: "Route this",
  maxTurns: 1, budgetUsd: 0.2, allowedTools: [], maxOutputTokens: 16_000, timeoutMs: 2_000,
};

const SONNET: PriceList = {
  model: "claude-sonnet-5-5", effectiveFrom: new Date(0), source: "test",
  inputPerMTok: 2, outputPerMTok: 10, cacheReadPerMTok: 0.1, cacheWrite5mPerMTok: 2.5, cacheWrite1hPerMTok: 4,
};

const start = {
  type: "message_start",
  message: {
    id: "msg_1", type: "message", role: "assistant", model: "claude-sonnet-5-5", content: [], stop_reason: null, stop_sequence: null,
    usage: {
      input_tokens: 400, output_tokens: 1, cache_read_input_tokens: 7, cache_creation_input_tokens: 30,
      cache_creation: { ephemeral_5m_input_tokens: 10, ephemeral_1h_input_tokens: 20 },
    },
  },
};
const answer = (stop: string) => [
  start,
  { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "", signature: "" } },
  { type: "content_block_stop", index: 0 },
  { type: "content_block_start", index: 1, content_block: { type: "text", text: "" } },
  { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: '{"decision"' } },
  { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: ":1}" } },
  { type: "content_block_stop", index: 1 },
  { type: "message_delta", delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 250 } },
  { type: "message_stop" },
];

/** `then` says what the connection does once the events are sent. */
function runtime(events: { type: string }[] | Response, then: "close" | "hang" | "break" = "close") {
  const bodies: Record<string, unknown>[] = [];
  const client = new Anthropic({
    apiKey: "test",
    maxRetries: 0,
    fetch: async (_url, init) => {
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      if (events instanceof Response) return events;
      const body = new ReadableStream({
        async start(c) {
          for (const e of events) c.enqueue(new TextEncoder().encode(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`));
          init?.signal?.addEventListener("abort", () => c.error(new DOMException("aborted", "AbortError")));
          await new Promise((r) => setTimeout(r, 10));
          if (then === "close") c.close();
          if (then === "break") c.error(new Error("socket closed"));
        },
      });
      return new Response(body, { headers: { "content-type": "text/event-stream" } });
    },
  });
  return { bodies, rt: new MessagesRuntime(client, async (m) => (m === SONNET.model ? SONNET : undefined)) };
}
const failure = async (rt: MessagesRuntime, t = task) => {
  const err = await rt.run(t).then(() => undefined, (e: unknown) => e);
  expect(err).toBeInstanceOf(RuntimeFailure);
  return err as RuntimeFailure;
};

describe("messages runtime", () => {
  it("sends only the prompt, and returns the text and every kind of token", async () => {
    const { rt, bodies } = runtime(answer("end_turn"));
    expect(await rt.run(task)).toEqual({
      finalText: '{"decision":1}',
      externalId: "msg_1",
      stopReason: "end_turn",
      usage: { inputTokens: 400, outputTokens: 250, cacheReadTokens: 7, cacheWrite5mTokens: 10, cacheWrite1hTokens: 20 },
    });
    expect(bodies).toEqual([
      { model: "claude-sonnet-5-5", max_tokens: 16_000, stream: true, messages: [{ role: "user", content: "Route this" }] },
    ]);
  });

  it("lowers the token cap to what the budget can pay for", async () => {
    const { rt, bodies } = runtime(answer("end_turn"));
    await rt.run({ ...task, budgetUsd: 0.05 });
    const cap = bodies[0]!.max_tokens as number;
    expect(cap).toBeLessThan(5_000); // $0.05 at $10 per million
    expect(cap).toBeGreaterThan(4_900);
  });

  it("refuses, for free, a task it cannot run or cannot cap", async () => {
    const { rt, bodies } = runtime(answer("end_turn"));
    for (const bad of [{ allowedTools: ["bash"] }, { model: "claude-new-1" }, { budgetUsd: 0.001 }]) {
      expect((await failure(rt, { ...task, ...bad })).partial.usage).toMatchObject({ inputTokens: 0, outputTokens: 0 });
    }
    expect(bodies).toHaveLength(0);
  });

  it("records a rejected request as free", async () => {
    const { rt } = runtime(Response.json({ type: "error", error: { type: "overloaded_error", message: "busy" } }, { status: 529 }));
    const err = await failure(rt);
    expect(err.message).toContain("529");
    expect(err.partial.usage).toMatchObject({ inputTokens: 0, outputTokens: 0 });
  });

  it("marks a rate limit or an overloaded API as busy, and no other rejection", async () => {
    const rejected = (status: number) => failure(runtime(Response.json({ type: "error", error: { type: "x", message: "no" } }, { status })).rt);
    for (const status of [429, 529]) {
      const err = await rejected(status);
      expect(err.busy).toBe(true);
      expect(err.partial.usage).toMatchObject({ inputTokens: 0, outputTokens: 0 });
    }
    expect((await rejected(400)).busy).toBe(false);
    expect((await rejected(500)).busy).toBe(false);
    // Once the answer has started, tokens were spent: that is a crash with an unknown cost.
    const error = { type: "error", error: { type: "overloaded_error", message: "busy" } };
    expect((await failure(runtime([start, error]).rt)).busy).toBe(false);
  });

  it("records the cost as unknown when the answer is lost part-way", async () => {
    expect((await failure(runtime([start], "break").rt)).partial.usage).toBeUndefined();
    const error = { type: "error", error: { type: "overloaded_error", message: "busy" } };
    expect((await failure(runtime([start, error]).rt)).partial.usage).toBeUndefined();
  });

  it("times out a silent stream", async () => {
    const err = await failure(runtime([start], "hang").rt, { ...task, timeoutMs: 50 });
    expect(err.partial).toEqual({ stopReason: "timeout" });
  });

  it("passes on why the model stopped", async () => {
    expect((await runtime(answer("max_tokens")).rt.run(task)).stopReason).toBe("max_tokens");
  });
});
