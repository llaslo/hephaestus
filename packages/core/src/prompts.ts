import { createHash } from "node:crypto";

const VARIABLE = /\{\{\s*(\w+)\s*\}\}/g;

export function promptVariables(template: string): string[] {
  return [...new Set([...template.matchAll(VARIABLE)].map((m) => m[1]!))];
}

/**
 * Fill in a prompt template. One pass, so a value containing "{{request}}" stays plain text.
 * A missing or unknown variable is an error: silently sending a prompt with a hole in it would
 * look like a bad answer from the model.
 */
export function renderPrompt(template: string, vars: Record<string, string>): string {
  const wanted = promptVariables(template);
  const missing = wanted.filter((v) => !Object.hasOwn(vars, v));
  const unknown = Object.keys(vars).filter((v) => !wanted.includes(v));
  if (missing.length) throw new Error(`prompt variable not given: ${missing.join(", ")}`);
  if (unknown.length) throw new Error(`prompt has no variable: ${unknown.join(", ")}`);
  return template.replace(VARIABLE, (_, name: string) => vars[name]!);
}

/** Identifies the exact prompt text an operation ran with, before variables are filled in. */
export function promptHash(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}
