import { readFile, readdir } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { parse } from "yaml";
import { PersonaSchema, type Persona } from "./schemas.js";

/** Load and validate every persona in a directory (factory/agents), with its prompt file if it has one. */
export async function loadPersonas(dir: string): Promise<Map<string, Persona>> {
  const files = (await readdir(dir)).filter((f) => f.endsWith(".yaml") || f.endsWith(".yml"));
  const personas = new Map<string, Persona>();
  for (const file of files) {
    const raw = parse(await readFile(join(dir, file), "utf8"));
    const result = PersonaSchema.safeParse(raw);
    if (!result.success) {
      throw new Error(`Invalid persona ${file}: ${result.error.message}`);
    }
    const persona: Persona = result.data;
    if (persona.prompt !== undefined) persona.promptTemplate = await readPrompt(dir, file, persona.prompt);
    personas.set(persona.name, persona);
  }
  return personas;
}

async function readPrompt(dir: string, file: string, prompt: string): Promise<string> {
  const path = resolve(dir, prompt);
  if (!path.startsWith(resolve(dir) + sep)) throw new Error(`Invalid persona ${file}: prompt must be inside ${dir}`);
  try {
    return await readFile(path, "utf8");
  } catch (err) {
    throw new Error(`Invalid persona ${file}: cannot read prompt ${prompt}`, { cause: err });
  }
}
