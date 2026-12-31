import { fileURLToPath } from "node:url";
import { buildContext, loadPersonas, projectSources, promptVariables, type Persona, type ProjectContext } from "@hephaestus/core";
import { buildPrompts } from "@hephaestus/worker/operation";

const AGENTS = fileURLToPath(new URL("../../factory/agents", import.meta.url));

export const SUITES = ["triage", "story-writer", "story-reviewer", "intake-analyst", "requirements-auditor", "epic-planner", "brief-sizer", "explainer"] as const;

export async function loadAgent(name: string): Promise<Persona> {
  const persona = (await loadPersonas(AGENTS)).get(name);
  if (!persona) throw new Error(`no persona named ${name}`);
  return persona;
}

/**
 * The prompt production would send for this case. Other case variables (expected results, planted
 * defects) are left out, so an agent can never see its own answer key. A first draft has no findings,
 * and a first reading of a brief has no answers. The epic planner reads a PRD or a brief, and the other is empty.
 * The background is built as production builds it, from the case's `project_description` and `project_context`.
 */
export function promptFor(persona: Persona, vars: Record<string, unknown>): string {
  const input: Record<string, string> = {};
  const names = promptVariables(persona.promptTemplate ?? "");
  const either = names.includes("prd") && names.includes("brief") ? ["prd", "brief"].filter((n) => !String(vars[n] ?? "").trim()) : [];
  if (either.length > 1) throw new Error("a case for this persona needs a prd or a brief");
  for (const name of names) {
    if (name === "context") {
      input[name] = caseContext(vars).block;
      continue;
    }
    const value = vars[name] ?? (name === "findings" || name === "answers" || either.includes(name) ? "" : undefined);
    if (value !== undefined) input[name] = String(value).trimEnd(); // YAML blocks end in a newline that real inputs lack
  }
  return buildPrompts(persona, input).prompt;
}

/** The project a case belongs to, as the worker would read it. A case with neither field has no background. */
export function caseContext(vars: Record<string, unknown>): ProjectContext {
  return buildContext(projectSources({ description: String(vars.project_description ?? ""), context: String(vars.project_context ?? "") }));
}
