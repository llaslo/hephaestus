import type { GateVerdict } from "../gates.js";
import type { Explanation } from "../schemas.js";

/** What an explanation is checked against: the text the person wrote, and how many questions they are asked, if any. */
export interface ExplainSource {
  text: string;
  /** For questions about a brief: there must be one entry per question, in order. */
  questions?: number;
}

/** Words from inside the factory. An explanation is for someone who has never seen how it works. */
const INSIDE = ["reviewer", "auditor", "analyst", "triage", "persona", "gate", "agent", "draft", "finding", "TBD", "escalat", "checkpoint"];

/** Spacing and line breaks do not count when looking for a quote: the person's words, in their order, do. */
export const squash = (s: string) => s.replace(/\s+/g, " ").trim();
/** The word in any of its forms: "agent" also finds "agents", and "escalat" finds "escalated" and "escalation". */
const word = (w: string) => new RegExp(`\\b${w}(s|e|es|ed|ing|ion|ions)?\\b`, "i");

/**
 * The part of an explanation that code can check. Every quote is in the person's text word for word, so a
 * highlight can never point at words they did not write. Each example differs from the quote and from the
 * other examples. The explanation uses none of the factory's own words, unless the person's text uses them.
 * Whether the quote is the real cause, and whether an example fixes it, is for the evals: code cannot tell.
 */
export function explanationGate(explanation: Explanation, source: ExplainSource): GateVerdict {
  const findings: string[] = [];
  const text = squash(source.text);
  const allowed = INSIDE.filter((w) => word(w).test(text));
  if (source.questions !== undefined && explanation.problems.length !== source.questions) {
    findings.push(`there are ${explanation.problems.length} problems and ${source.questions} questions: give exactly one per question, in the same order`);
  }
  explanation.problems.forEach((p, i) => {
    const name = `problem ${i + 1}`;
    const quote = squash(p.quote);
    if (quote && !text.includes(quote)) findings.push(`${name}: the quote "${quote.slice(0, 80)}" is not in the text word for word. Copy it exactly, or leave it empty`);
    const examples = p.examples.map((e) => squash(e).toLowerCase());
    if (new Set(examples).size !== examples.length) findings.push(`${name}: two examples are the same`);
    if (quote && examples.includes(quote.toLowerCase())) findings.push(`${name}: an example repeats the quote unchanged`);
    const used = INSIDE.filter((w) => !allowed.includes(w) && word(w).test(p.explanation));
    if (used.length) findings.push(`${name}: the explanation uses "${used.join('", "')}", which the reader does not know. Say what their own text lacks instead`);
  });
  return { gate: "G1-explanation", passed: findings.length === 0, findings };
}
