import type { Usage } from "./pricing.js";
import type { RuntimeKind } from "./placement.js";

/** Everything a runtime needs to run one operation. */
export interface AgentTask {
  operationId: string;
  persona: string;
  model: string;
  /** Empty for personas whose whole prompt is the user message. */
  systemPrompt: string;
  /** The task prompt. Must never contain credentials: transcripts persist. */
  prompt: string;
  maxTurns: number;
  /** Hard cap on spend for this one operation, in USD. */
  budgetUsd: number;
  /** Tools the persona may use (names from the runtime's built-in toolset). */
  allowedTools: string[];
  /** Cap on tokens written. Only the messages runtime applies it. */
  maxOutputTokens: number;
  timeoutMs: number;
}

export interface AgentRunResult {
  /** Final assistant text. Structured output is extracted from it by the caller. */
  finalText: string;
  usage: Usage;
  /** Provider-reported cost in USD, when the runtime reports one (Managed Agents list_cost). */
  providerCostUsd?: number;
  /** Billable runtime, for runtimes that charge by time. */
  sessionRuntimeMs?: number;
  /** Session id, container id or Actions run id. */
  externalId: string;
  stopReason: string;
}

/**
 * The runtime failed to run the task: it crashed, timed out or lost contact. Says nothing about
 * whether the model could do the work, so it must never count toward model escalation.
 * `partial.usage` is set only when the tokens spent before the failure are known.
 */
export class RuntimeFailure extends Error {
  override readonly name = "RuntimeFailure";
  constructor(
    message: string,
    readonly partial: Partial<AgentRunResult> = {},
  ) {
    super(message);
  }
}

/** Stop reasons that mean the runtime failed, as opposed to the model finishing with a bad answer. */
export function isRuntimeFailure(stopReason: string): boolean {
  return (
    ["timeout", "terminated", "unknown", "error_during_execution"].includes(stopReason) ||
    stopReason.startsWith("error:")
  );
}

export interface AgentRuntime {
  readonly kind: RuntimeKind;
  /** Is this runtime able to take work right now? */
  available(): Promise<boolean>;
  run(task: AgentTask): Promise<AgentRunResult>;
}
