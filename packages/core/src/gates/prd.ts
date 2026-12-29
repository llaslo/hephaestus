import type { GateVerdict } from "../gates.js";
import { PrdSchema, type Prd } from "../schemas.js";

/**
 * G1, the part code can check: requirements are numbered R1, R2, ... in order, none is repeated,
 * and none hides an unknown. An unknown belongs under open_questions, where a person will see it.
 */
export function prdGate(prd: Prd): GateVerdict {
  const findings: string[] = [];
  prd.requirements.forEach((r, i) => {
    if (r.id !== `R${i + 1}`) findings.push(`requirement ${i + 1} has the ID ${r.id}; number them R1, R2, ... in order`);
    if (/\bTBD\b/.test(r.text)) findings.push(`${r.id} says TBD: state what is known, and list the unknown under open_questions`);
    if (r.text.includes("[REDACTED]")) findings.push(`${r.id} repeats a [REDACTED] marker: leave credentials out of requirements`);
  });
  const seen = new Map<string, string>();
  for (const r of prd.requirements) {
    const key = r.text.toLowerCase().replace(/\s+/g, " ");
    const first = seen.get(key);
    if (first) findings.push(`${r.id} repeats ${first}`);
    else seen.set(key, r.id);
  }
  return { gate: "G1-prd", passed: findings.length === 0, findings };
}

/** The PRD as a person reads it. */
export function renderPrd(prd: Prd): string {
  const list = (items: string[]) => (items.length ? items.map((i) => `- ${i}`).join("\n") : "None.");
  return [
    `# ${prd.title}`,
    `## Problem\n${prd.problem}`,
    `## Users\n${list(prd.users)}`,
    `## Requirements\n${prd.requirements.map((r) => `- **${r.id}** ${r.text}`).join("\n")}`,
    `## Out of scope\n${list(prd.out_of_scope)}`,
    `## Open questions\n${list(prd.open_questions)}`,
  ].join("\n\n");
}

/**
 * The PRD as agents read it: JSON with its sections in the order they were evaluated on.
 * The database stores a PRD with its keys reordered, so this is not the same as stringifying a row.
 */
export const prdJson = (prd: Prd): string => JSON.stringify(PrdSchema.parse(prd), null, 2);

/**
 * G2: every requirement of the approved PRD traces to at least one approved story.
 * `why` says what happened to a requirement that has none.
 */
export function traceGate(requirements: { ref: string; stories: number; why?: string }[]): GateVerdict {
  const findings = requirements.filter((r) => r.stories === 0).map((r) => `${r.ref} has no story${r.why ? `: ${r.why}` : ""}`);
  return { gate: "G2-trace", passed: findings.length === 0, findings };
}
