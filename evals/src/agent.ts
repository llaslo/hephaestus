import { fileURLToPath } from "node:url";
import { loadPersonas, promptVariables, type Persona } from "@hephaestus/core";
import { buildPrompts } from "@hephaestus/worker/operation";

const AGENTS = fileURLToPath(new URL("../../factory/agents", import.meta.url));

export const SUITES = ["triage", "story-writer", "story-reviewer", "intake-analyst", "requirements-auditor"] as const;

export async function loadAgent(name: string): Promise<Persona> {
  const persona = (await loadPersonas(AGENTS)).get(name);
  if (!persona) throw new Error(`no persona named ${name}`);
  return persona;
}

/**
 * The prompt production would send for this case. Other case variables (expected results, planted
 * defects) are left out, so an agent can never see its own answer key. A first draft has no findings,
 * and a first reading of a brief has no answers.
 */
export function promptFor(persona: Persona, vars: Record<string, unknown>): string {
  const input: Record<string, string> = {};
  for (const name of promptVariables(persona.promptTemplate ?? "")) {
    const value = vars[name] ?? (name === "findings" || name === "answers" ? "" : undefined);
    if (value !== undefined) input[name] = String(value).trimEnd(); // YAML blocks end in a newline that real inputs lack
  }
  return buildPrompts(persona, input).prompt;
}
