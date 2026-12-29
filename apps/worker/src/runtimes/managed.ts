import Anthropic from "@anthropic-ai/sdk";
import {
  centsStringToUsd,
  emptyUsage,
  isBusyStatus,
  providerBusy,
  RuntimeFailure,
  type AgentRunResult,
  type AgentRuntime,
  type AgentTask,
} from "@hephaestus/core";

/** How long to wait for an interrupted session to stop, so its final usage can be read. */
const SETTLE_ATTEMPTS = 10;

/**
 * Claude Managed Agents runtime: Anthropic runs the agent loop and the sandbox.
 * One session per operation. The persona's model, system prompt and tools are applied
 * as overrides on a single base agent created by `pnpm setup:managed`.
 */
export class ManagedAgentsRuntime implements AgentRuntime {
  readonly kind = "managed" as const;

  constructor(
    private readonly client: Anthropic,
    private readonly baseAgentId: string,
    private readonly environmentId: string,
    private readonly settleDelayMs = 1_000,
  ) {}

  async available(): Promise<boolean> {
    return true;
  }

  async run(task: AgentTask): Promise<AgentRunResult> {
    const session = await this.createSession(task);
    const texts: string[] = [];
    let stopReason = "unknown";
    let failure: unknown;
    let timer: NodeJS.Timeout | undefined;
    try {
      const stream = await this.client.beta.sessions.events.stream(session.id);
      // Abort on a timer, not on the next event: a silent stream would otherwise hang forever.
      timer = setTimeout(() => {
        stopReason = "timeout";
        stream.controller.abort();
      }, task.timeoutMs);
      try {
        await this.client.beta.sessions.events.send(session.id, {
          events: [{ type: "user.message", content: [{ type: "text", text: task.prompt }] }],
        });
        for await (const event of stream) {
          if (event.type === "agent.message") {
            for (const block of event.content) if (block.type === "text") texts.push(block.text);
          } else if (event.type === "session.status_idle") {
            stopReason = event.stop_reason.type;
            break;
          } else if (event.type === "session.status_terminated") {
            stopReason = "terminated";
            break;
          }
        }
      } finally {
        stream.controller.abort();
      }
    } catch (err) {
      failure = err;
    } finally {
      clearTimeout(timer);
    }

    // Usage comes from the provider, never from the agent's own report.
    const interrupted = failure !== undefined || stopReason === "timeout" || stopReason === "unknown";
    const spent = await this.readUsage(session.id, interrupted);
    if (failure !== undefined || !spent) {
      const why = failure === undefined ? `session usage unavailable (stop: ${stopReason})` : String(failure);
      throw new RuntimeFailure(why, { ...spent, externalId: session.id, stopReason });
    }
    return { ...spent, finalText: texts.join("\n"), externalId: session.id, stopReason };
  }

  private async createSession(task: AgentTask) {
    try {
      return await this.client.beta.sessions.create({
        agent: {
          type: "agent_with_overrides",
          id: this.baseAgentId,
          model: task.model,
          system: task.systemPrompt,
          tools: [
            {
              type: "agent_toolset_20260401",
              // Least privilege: everything off, then enable only the persona's tools.
              default_config: { enabled: false },
              configs: task.allowedTools.map((name) => ({ name, enabled: true })) as never,
            },
          ],
        },
        environment_id: this.environmentId,
        title: `${task.persona} ${task.operationId}`,
        metadata: { operation_id: task.operationId, persona: task.persona },
        budget: {
          type: "limit",
          max_list_cost: { amount: String(Math.max(1, Math.round(task.budgetUsd * 100))), currency: "USD" },
        },
      });
    } catch (err) {
      // No session means no tokens: this failure is known to have cost nothing.
      if (err instanceof Anthropic.APIError && isBusyStatus(err.status)) throw providerBusy(`could not create session: ${String(err)}`);
      throw new RuntimeFailure(`could not create session: ${String(err)}`, { usage: emptyUsage() });
    }
  }

  /**
   * Final usage for a session. After an interruption the session may still be spending, so it is
   * stopped first; if it will not settle, the usage is unknown and null is returned.
   */
  private async readUsage(sessionId: string, interrupted: boolean) {
    const sessions = this.client.beta.sessions;
    try {
      if (interrupted) {
        await sessions.events.send(sessionId, { events: [{ type: "user.interrupt" }] } as never).catch(() => undefined);
      }
      let final = await sessions.retrieve(sessionId);
      if (interrupted) {
        for (let i = 0; i < SETTLE_ATTEMPTS && final.status !== "idle" && final.status !== "terminated"; i++) {
          await new Promise((resolve) => setTimeout(resolve, this.settleDelayMs));
          final = await sessions.retrieve(sessionId);
        }
        if (final.status !== "idle" && final.status !== "terminated") return null;
      }
      const u = final.usage;
      return {
        usage: {
          inputTokens: u.input_tokens ?? 0,
          outputTokens: u.output_tokens ?? 0,
          cacheReadTokens: u.cache_read_input_tokens ?? 0,
          cacheWrite5mTokens: u.cache_creation?.ephemeral_5m_input_tokens ?? 0,
          cacheWrite1hTokens: u.cache_creation?.ephemeral_1h_input_tokens ?? 0,
        },
        providerCostUsd: u.list_cost ? centsStringToUsd(u.list_cost.amount) : undefined,
        sessionRuntimeMs: u.active_seconds === undefined ? undefined : Math.round(u.active_seconds * 1000),
      };
    } catch {
      return null;
    }
  }
}
