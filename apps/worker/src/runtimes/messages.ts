import Anthropic from "@anthropic-ai/sdk";
import {
  emptyUsage,
  isBusyStatus,
  providerBusy,
  RuntimeFailure,
  tokenCostUsd,
  type AgentRunResult,
  type AgentRuntime,
  type AgentTask,
  type PriceList,
} from "@hephaestus/core";

/** With less room than this, thinking alone would use it up. */
const MIN_OUTPUT_TOKENS = 1024;

/**
 * Messages API runtime, for personas without tools: one request, one answer, no sandbox.
 * The request carries only the prompt, so an evaluated prompt runs here exactly as it was tested.
 */
export class MessagesRuntime implements AgentRuntime {
  readonly kind = "messages" as const;

  constructor(
    private readonly client: Anthropic,
    private readonly priceOf: (model: string) => Promise<PriceList | undefined>,
  ) {}

  async available(): Promise<boolean> {
    return true;
  }

  async run(task: AgentTask): Promise<AgentRunResult> {
    if (task.allowedTools.length) throw notSent("the messages runtime has no tools");
    const price = await this.priceOf(task.model);
    if (!price) throw notSent(`no price for ${task.model}, so its budget cannot be enforced`);
    const maxTokens = Math.min(task.maxOutputTokens, affordableOutputTokens(task, price));
    if (maxTokens < MIN_OUTPUT_TOKENS) throw notSent(`budget of $${task.budgetUsd} is too small for this prompt`);

    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), task.timeoutMs);
    let started = false;
    let message: Anthropic.Message;
    try {
      // Streamed, so a long answer is not cut off by an idle connection.
      const stream = this.client.messages.stream(
        {
          model: task.model,
          max_tokens: maxTokens,
          ...(task.systemPrompt ? { system: task.systemPrompt } : {}),
          messages: [{ role: "user", content: task.prompt }],
        },
        { signal: abort.signal },
      );
      stream.on("streamEvent", () => (started = true));
      message = await stream.finalMessage();
    } catch (err) {
      if (abort.signal.aborted) throw new RuntimeFailure(`timed out after ${task.timeoutMs}ms`, { stopReason: "timeout" });
      // An HTTP error before any output is not billed. After that, the tokens spent are unknown.
      const rejected = !started && err instanceof Anthropic.APIError && err.status !== undefined;
      if (rejected && isBusyStatus(err.status)) throw providerBusy(describe(err));
      throw new RuntimeFailure(describe(err), rejected ? { usage: emptyUsage() } : {});
    } finally {
      clearTimeout(timer);
    }

    const u = message.usage;
    const cacheWrites = u.cache_creation_input_tokens ?? 0;
    const cacheWrite1h = u.cache_creation?.ephemeral_1h_input_tokens ?? 0;
    return {
      finalText: message.content.map((b) => (b.type === "text" ? b.text : "")).join(""),
      usage: {
        inputTokens: u.input_tokens,
        outputTokens: u.output_tokens,
        cacheReadTokens: u.cache_read_input_tokens ?? 0,
        cacheWrite5mTokens: cacheWrites - cacheWrite1h,
        cacheWrite1hTokens: cacheWrite1h,
      },
      externalId: message.id,
      stopReason: message.stop_reason ?? "unknown",
    };
  }
}

/** A failure before any request was made, so it is known to have cost nothing. */
function notSent(message: string): RuntimeFailure {
  return new RuntimeFailure(message, { usage: emptyUsage() });
}

/**
 * The API has no dollar cap, so the budget becomes a token cap. A token is at least one byte,
 * so counting bytes can only overstate the prompt's cost.
 */
function affordableOutputTokens(task: AgentTask, price: PriceList): number {
  const promptTokens = Buffer.byteLength(task.systemPrompt) + Buffer.byteLength(task.prompt) + 64;
  const promptUsd = tokenCostUsd({ ...emptyUsage(), inputTokens: promptTokens }, price);
  const outputUsdPerMTok = tokenCostUsd({ ...emptyUsage(), outputTokens: 1_000_000 }, price, promptTokens);
  return Math.floor(((task.budgetUsd - promptUsd) / outputUsdPerMTok) * 1_000_000);
}

function describe(err: unknown): string {
  return err instanceof Anthropic.APIError ? `Messages API error ${err.status ?? "(no status)"}: ${err.message}` : String(err);
}
