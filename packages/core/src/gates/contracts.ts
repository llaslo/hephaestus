import type { z } from "zod";
import type { GateVerdict } from "../gates.js";
import { StoryReviewSchema, TriageSchema, type StoryReview, type Triage } from "../schemas.js";

export type ContractResult<T> = { verdict: GateVerdict; value: T } | { verdict: GateVerdict; value: null };

/**
 * The whole output must be one JSON value. A code fence fails on purpose: stripping it silently
 * would hide a model drifting from its instructions. (Contrast extractJsonBlock, for agents that
 * are told to end with a fenced block.)
 */
function bareJson<S extends z.ZodType>(gate: string, schema: S, output: string): ContractResult<z.output<S>> {
  const fail = (findings: string[]) => ({ verdict: { gate, passed: false, findings }, value: null });
  const text = output.trim();
  if (text.startsWith("```")) return fail(["JSON is wrapped in a code fence"]);
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    return fail([`not valid JSON: ${(err as Error).message}`]);
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) return fail(parsed.error.issues.map((i) => `${i.path.join(".") || "output"}: ${i.message}`));
  return { verdict: { gate, passed: true, findings: [] }, value: parsed.data };
}

export const triageContract = (output: string): ContractResult<Triage> => bareJson("triage-contract", TriageSchema, output);

/** Checks the review is well formed. A well-formed "revise" passes; acting on the verdict is the workflow's job. */
export const storyReviewContract = (output: string): ContractResult<StoryReview> =>
  bareJson("story-review-contract", StoryReviewSchema, output);
