import { epicPlanContract, explanationContract, intakeContract, prdAuditContract, sizingContract, storyReviewContract, triageContract, type ContractResult } from "./gates/contracts.js";
import type { EpicSource } from "./gates/epics.js";
import type { ExplainSource } from "./gates/explanation.js";
import { storyGate } from "./gates/story.js";
import { ChangeProposalSchema, extractJsonBlock, type ChangeProposal, type EpicPlan, type Explanation, type Intake, type OutputName, type PrdAudit, type Sizing, type StoryReview, type Triage } from "./schemas.js";

export interface OutputTypes {
  change_proposal: ChangeProposal;
  triage: Triage;
  story: string;
  story_review: StoryReview;
  intake: Intake;
  prd_audit: PrdAudit;
  epics: EpicPlan;
  sizing: Sizing;
  explanation: Explanation;
}

/**
 * json_block: prose, then a final ```json block. bare_json: the whole output is JSON, no fence.
 * markdown: the whole output is the document.
 */
export type OutputKind = "json_block" | "bare_json" | "markdown";

export interface OutputOptions {
  /** For stories: the role triage found, which the story must use. */
  role?: string;
  /** For stories: the names of the project's sources. A mark may name only these; none when left out. */
  sources?: string[];
  /** For intake: false once the analyst's questions have been answered. */
  mayAsk?: boolean;
  /** For epics: what the plan was made from. Required. */
  epicSource?: EpicSource;
  /** For explanations: the text the person wrote, and how many questions they are asked. Required. */
  explainSource?: ExplainSource;
}

interface OutputSpec<T> {
  kind: OutputKind;
  check(text: string, opts: OutputOptions): ContractResult<T>;
}

export const OUTPUTS: { [K in OutputName]: OutputSpec<OutputTypes[K]> } = {
  change_proposal: { kind: "json_block", check: changeProposalContract },
  triage: { kind: "bare_json", check: triageContract },
  story: {
    kind: "markdown",
    check(text, { role, sources }) {
      const verdict = storyGate(text, { role, sources: sources ?? [] });
      return verdict.passed ? { verdict, value: text } : { verdict, value: null };
    },
  },
  story_review: { kind: "bare_json", check: storyReviewContract },
  intake: { kind: "bare_json", check: (text, { mayAsk }) => intakeContract(text, { mayAsk }) },
  prd_audit: { kind: "bare_json", check: prdAuditContract },
  epics: {
    kind: "bare_json",
    check(text, { epicSource }) {
      if (!epicSource) throw new Error("an epic plan cannot be checked without its source");
      return epicPlanContract(text, epicSource);
    },
  },
  sizing: { kind: "bare_json", check: sizingContract },
  explanation: {
    kind: "bare_json",
    check(text, { explainSource }) {
      if (!explainSource) throw new Error("an explanation cannot be checked without the text it explains");
      return explanationContract(text, explainSource);
    },
  },
};

/** The model stopped before finishing, so its text must not be used even if it looks complete. */
const INCOMPLETE: Record<string, string> = {
  max_tokens: "output was cut off at the token limit",
  model_context_window_exceeded: "output was cut off at the context limit",
  refusal: "the model declined the request",
};

/** First gate for every operation: is the output complete, and in the shape the persona promises? */
export function checkOutput<K extends OutputName>(
  name: K,
  result: { finalText: string; stopReason: string },
  opts: OutputOptions = {},
): ContractResult<OutputTypes[K]> {
  const incomplete = INCOMPLETE[result.stopReason];
  if (incomplete) return { verdict: { gate: "G0-schema", passed: false, findings: [incomplete] }, value: null };
  return OUTPUTS[name].check(result.finalText, opts);
}

function changeProposalContract(text: string): ContractResult<ChangeProposal> {
  const fail = (findings: string[]) => ({ verdict: { gate: "G0-schema", passed: false, findings }, value: null });
  const raw = extractJsonBlock(text);
  if (raw === null) return fail(["no parseable json block in final message"]);
  const parsed = ChangeProposalSchema.safeParse(raw);
  if (!parsed.success) return fail(parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`));
  return { verdict: { gate: "G0-schema", passed: true, findings: [] }, value: parsed.data };
}
