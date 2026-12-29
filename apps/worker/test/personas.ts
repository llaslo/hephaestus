import { join } from "node:path";
import { loadPersonas, type Persona } from "@hephaestus/core";

/**
 * The real agent files, with every evaluated agent put on Sonnet. These tests count attempts and
 * add up costs, and those sums should not change when an eval moves an agent to another model.
 * The model each agent really uses is checked in packages/core/test/personas.test.ts.
 */
export async function loadTestPersonas(): Promise<Map<string, Persona>> {
  const all = await loadPersonas(join(import.meta.dirname, "../../../factory/agents"));
  return new Map([...all].map(([name, p]) => [name, p.defaultTier ? { ...p, defaultTier: "sonnet" as const } : p]));
}
