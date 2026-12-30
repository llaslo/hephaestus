import type { GateVerdict } from "../gates.js";
import { EPIC_TITLE_MAX, type EpicPlan } from "../schemas.js";

/**
 * What a plan of epics is checked against. With a PRD: the IDs of its requirements, each of which
 * belongs in exactly one epic. Without one, the brief is a single epic that names no requirement.
 */
export type EpicSource = { path: "prd"; requirements: string[] } | { path: "epic" };

/**
 * The part of an epic plan that code can check: with a PRD, every requirement is in exactly one epic and
 * no epic is empty or names a requirement the PRD does not have; without one, there is exactly one epic.
 * Whether a title or summary says more than its source does is for the evals: code cannot tell.
 */
export function epicsGate(plan: EpicPlan, source: EpicSource): GateVerdict {
  const findings: string[] = [];
  const name = (i: number) => `epic ${i + 1}`;
  if (!plan.epics.length) findings.push("there are no epics: plan at least one");

  const titles = new Map<string, number>();
  plan.epics.forEach((e, i) => {
    if (e.title.length > EPIC_TITLE_MAX) findings.push(`${name(i)} has a title of ${e.title.length} characters: the limit is ${EPIC_TITLE_MAX}`);
    const key = e.title.trim().toLowerCase().replace(/\s+/g, " ");
    const first = titles.get(key);
    if (first !== undefined) findings.push(`${name(i)} has the same title as ${name(first)}: give each epic its own`);
    else titles.set(key, i);
  });

  if (source.path === "epic") {
    if (plan.epics.length > 1) findings.push(`there are ${plan.epics.length} epics: a brief without a PRD is exactly one epic`);
    plan.epics.forEach((e, i) => {
      if (e.requirements.length) findings.push(`${name(i)} lists requirements, and there is no PRD: leave requirements empty`);
    });
    return { gate: "G1-epics", passed: findings.length === 0, findings };
  }

  const known = new Set(source.requirements);
  const placed = new Map<string, number>();
  plan.epics.forEach((e, i) => {
    if (!e.requirements.length) findings.push(`${name(i)} has no requirements: every epic covers at least one`);
    const here = new Set<string>();
    for (const ref of e.requirements) {
      if (here.has(ref)) {
        findings.push(`${name(i)} lists ${ref} twice`);
        continue;
      }
      here.add(ref);
      if (!known.has(ref)) {
        findings.push(`${name(i)} lists ${ref}, which the PRD does not have`);
        continue;
      }
      const first = placed.get(ref);
      if (first === undefined) placed.set(ref, i);
      else findings.push(`${ref} is in ${name(first)} and ${name(i)}: put each requirement in exactly one epic`);
    }
  });
  for (const ref of source.requirements) if (!placed.has(ref)) findings.push(`${ref} is in no epic: put each requirement in exactly one epic`);
  return { gate: "G1-epics", passed: findings.length === 0, findings };
}
