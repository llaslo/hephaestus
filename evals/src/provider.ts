/** promptfoo provider: runs a persona through the production prompt builder and Messages runtime. */
import Anthropic from "@anthropic-ai/sdk";
import { MODEL_BY_TIER, PRICING_SEED, priceAt, route, tokenCostUsd, TIERS, type Tier } from "@hephaestus/core";
import { MessagesRuntime } from "@hephaestus/worker/runtimes/messages";
import { loadAgent, promptFor } from "./agent.js";

const priceOf = (model: string) => priceAt(PRICING_SEED, model, new Date());

/** The persona's first-attempt model in production, unless EVAL_TIER asks about another tier. */
function modelFor(persona: Parameters<typeof promptFor>[0]): string {
  const tier = process.env.EVAL_TIER;
  if (tier) {
    if (!TIERS.includes(tier as Tier)) throw new Error(`EVAL_TIER must be one of ${TIERS.join(", ")}`);
    return MODEL_BY_TIER[tier as Tier];
  }
  const decision = route({ category: persona.category, attempt: 1, defaultTierOverride: persona.defaultTier });
  if (decision.kind !== "run") throw new Error(decision.reason);
  return decision.model;
}

export default class PersonaProvider {
  // Many retries, as in the end-to-end eval: a rate limit says nothing about the agent.
  private readonly runtime = new MessagesRuntime(new Anthropic({ maxRetries: 8 }), async (model) => priceOf(model));

  id(): string {
    return "hephaestus-persona";
  }

  async callApi(_prompt: string, context: { vars: Record<string, unknown> }) {
    const persona = await loadAgent(process.env.EVAL_AGENT ?? "");
    const model = modelFor(persona);
    try {
      const result = await this.runtime.run({
        operationId: "eval",
        persona: persona.name,
        model,
        systemPrompt: "",
        prompt: promptFor(persona, context.vars),
        maxTurns: persona.maxTurns,
        budgetUsd: persona.budgetUsd,
        allowedTools: persona.tools,
        maxOutputTokens: persona.maxOutputTokens,
        timeoutMs: persona.timeoutSeconds * 1000,
      });
      const { usage } = result;
      const cost = tokenCostUsd(usage, priceOf(model)!);
      // Production never accepts an unfinished answer, so neither does an eval.
      if (result.stopReason !== "end_turn") return { error: `stopped early: ${result.stopReason}`, cost };
      return {
        output: result.finalText,
        cost,
        tokenUsage: { prompt: usage.inputTokens, completion: usage.outputTokens, total: usage.inputTokens + usage.outputTokens },
      };
    } catch (err) {
      return { error: String(err) };
    }
  }
}
