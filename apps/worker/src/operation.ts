import {
  checkOutput,
  finishOperation,
  isRuntimeFailure,
  promptHash,
  renderPrompt,
  RuntimeFailure,
  startOperation,
  type AgentRunResult,
  type AgentRuntime,
  type Db,
  type GateVerdict,
  type OutputName,
  type OutputOptions,
  type OutputTypes,
  type Persona,
  type RouteDecision,
  type StartOperation,
} from "@hephaestus/core";

export interface OperationRequest<K extends OutputName> {
  persona: Persona & { output: K };
  runtime: AgentRuntime;
  route: Extract<RouteDecision, { kind: "run" }>;
  /** Values for the persona's prompt file, or the whole user message for a persona with `system`. */
  input: Record<string, string> | string;
  ledger: Pick<StartOperation, "workflowRunId" | "storyRef" | "repo" | "description" | "step" | "attempt" | "parentOperationId">;
  outputOptions?: OutputOptions;
  /** Runs before anything else looks at the output. */
  leakCheck: (output: string) => GateVerdict;
  /** Further checks once the output has the right shape. */
  gate?: (value: OutputTypes[K]) => GateVerdict;
  /**
   * Saves a passing result in the transaction that closes its ledger row, so paid work is either
   * fully recorded or not at all.
   */
  record?: (tx: Db, op: { operationId: string; model: string }, value: OutputTypes[K]) => Promise<void>;
}

export type OperationOutcome<T> =
  | { kind: "passed"; operationId: string; value: T }
  | { kind: "failed_gate"; operationId: string; verdict: GateVerdict }
  /** The runtime failed. Says nothing about the model, so it must not count toward escalation. */
  | { kind: "crashed"; operationId: string; error: string }
  /** The provider refused the request because of load. Nothing ran; try again later. */
  | { kind: "refused"; operationId: string; error: string };

/** Run one agent once: ledger row first, then the agent, then the gates, then the row is closed. */
export async function runOperation<K extends OutputName>(
  deps: { db: Db; log: (msg: string, extra?: Record<string, unknown>) => void },
  req: OperationRequest<K>,
): Promise<OperationOutcome<OutputTypes[K]>> {
  const { db, log } = deps;
  const { persona, runtime, route } = req;
  const { systemPrompt, prompt, source } = buildPrompts(persona, req.input);
  const startedAt = new Date();
  const operationId = await startOperation(db, {
    ...req.ledger,
    persona: persona.name,
    promptVersion: persona.version,
    promptSha256: promptHash(source),
    category: persona.category,
    model: route.model,
    tier: route.tier,
    escalationLevel: route.escalationLevel,
    runtime: runtime.kind,
    budgetUsd: persona.budgetUsd.toFixed(6),
  });
  log("operation started", { operationId, persona: persona.name, model: route.model, runtime: runtime.kind, attempt: req.ledger.attempt });

  const crashed = async (error: string, partial?: Partial<AgentRunResult>) => {
    await finishOperation(db, { id: operationId, model: route.model, startedAt, result: partial, status: "failed_error", error });
    log("operation crashed", { operationId, error, costKnown: partial?.usage !== undefined });
    return { kind: "crashed" as const, operationId, error };
  };

  let result: AgentRunResult;
  try {
    result = await runtime.run({
      operationId,
      persona: persona.name,
      model: route.model,
      systemPrompt,
      prompt,
      maxTurns: persona.maxTurns,
      budgetUsd: persona.budgetUsd,
      allowedTools: persona.tools,
      maxOutputTokens: persona.maxOutputTokens,
      timeoutMs: persona.timeoutSeconds * 1000,
    });
  } catch (err) {
    if (err instanceof RuntimeFailure && err.busy) {
      // "cancelled": the attempt never ran. Kept apart from crashes, which are limited per step.
      await finishOperation(db, { id: operationId, model: route.model, startedAt, result: err.partial, status: "cancelled", error: err.message });
      log("operation refused by the provider", { operationId, error: err.message });
      return { kind: "refused", operationId, error: err.message };
    }
    return crashed(String(err), err instanceof RuntimeFailure ? err.partial : undefined);
  }
  if (isRuntimeFailure(result.stopReason)) return crashed(`runtime stopped: ${result.stopReason}`, result);

  const { verdict, value } = judge(req, result);
  const close = (tx: Db) =>
    finishOperation(tx, {
      id: operationId,
      model: route.model,
      startedAt,
      result,
      verdict,
      status: verdict.passed ? "succeeded" : "failed_gate",
    });
  const { record } = req;
  if (value === null || !record) {
    await close(db);
  } else {
    try {
      await db.transaction(async (tx) => {
        await close(tx as unknown as Db);
        await record(tx as unknown as Db, { operationId, model: route.model }, value);
      });
    } catch (err) {
      // The result is lost but its cost is known, and must still count.
      await crashed(`result could not be saved: ${String(err)}`, result);
      throw err;
    }
  }
  log("operation finished", { operationId, passed: verdict.passed, findings: verdict.findings });
  return value === null ? { kind: "failed_gate", operationId, verdict } : { kind: "passed", operationId, value };
}

/** `value` is set only when every gate passed. */
function judge<K extends OutputName>(
  req: OperationRequest<K>,
  result: AgentRunResult,
): { verdict: GateVerdict; value: OutputTypes[K] | null } {
  const leak = req.leakCheck(result.finalText);
  if (!leak.passed) return { verdict: leak, value: null };
  const { verdict, value } = checkOutput(req.persona.output, result, req.outputOptions);
  if (value === null || !req.gate) return { verdict, value };
  const gated = req.gate(value);
  return { verdict: gated, value: gated.passed ? value : null };
}

/** `source` is the fixed text of the prompt, which the ledger records a hash of. */
export function buildPrompts(persona: Persona, input: Record<string, string> | string) {
  if (typeof input === "string") {
    if (persona.system === undefined) throw new Error(`${persona.name} has a prompt file: pass its variables`);
    return { systemPrompt: persona.system, prompt: input, source: persona.system };
  }
  if (persona.promptTemplate === undefined) throw new Error(`${persona.name} has no prompt file: pass the user message`);
  return { systemPrompt: "", prompt: renderPrompt(persona.promptTemplate, input), source: persona.promptTemplate };
}
