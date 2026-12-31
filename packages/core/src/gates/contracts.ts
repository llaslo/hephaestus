import type { z } from "zod";
import type { GateVerdict } from "../gates.js";
import { EpicPlanSchema, ExplanationSchema, IntakeSchema, PrdAuditSchema, SizingSchema, StoryReviewSchema, TriageSchema, type EpicPlan, type Explanation, type Intake, type PrdAudit, type Sizing, type StoryReview, type Triage } from "../schemas.js";
import { epicsGate, type EpicSource } from "./epics.js";
import { explanationGate, type ExplainSource } from "./explanation.js";
import { prdGate } from "./prd.js";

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

/**
 * A well-formed question list passes, unless the analyst has already had its round of questions.
 * A draft must also pass G1's code checks.
 */
export function intakeContract(output: string, opts: { mayAsk?: boolean } = {}): ContractResult<Intake> {
  const result = bareJson("intake-contract", IntakeSchema, output);
  if (result.value === null) return result;
  if (result.value.action === "ask") {
    if (opts.mayAsk !== false) return result;
    const findings = ["Your questions have been answered once already: write the PRD now, and list anything still unknown under open_questions."];
    return { verdict: { gate: "intake-contract", passed: false, findings }, value: null };
  }
  const verdict = prdGate(result.value.prd);
  return verdict.passed ? result : { verdict, value: null };
}

/** Checks the audit is well formed. A well-formed "revise" passes; acting on the verdict is the workflow's job. */
export const prdAuditContract = (output: string): ContractResult<PrdAudit> => bareJson("prd-audit-contract", PrdAuditSchema, output);

/** A well-formed plan must also group what it was planned from correctly: see epicsGate. */
export function epicPlanContract(output: string, source: EpicSource): ContractResult<EpicPlan> {
  const result = bareJson("epics-contract", EpicPlanSchema, output);
  if (result.value === null) return result;
  const verdict = epicsGate(result.value, source);
  return verdict.passed ? result : { verdict, value: null };
}

/** A path and a reason. Nothing more can be checked: whether the path is right is for a person to say. */
export const sizingContract = (output: string): ContractResult<Sizing> => bareJson("sizing-contract", SizingSchema, output);

/** A well-formed explanation must also quote the person's own words and speak to them plainly: see explanationGate. */
export function explanationContract(output: string, source: ExplainSource): ContractResult<Explanation> {
  const result = bareJson("explanation-contract", ExplanationSchema, output);
  if (result.value === null) return result;
  const verdict = explanationGate(result.value, source);
  return verdict.passed ? result : { verdict, value: null };
}
