/**
 * Run one prompt-file persona once, outside any workflow. Costs money and writes a ledger row.
 *   pnpm --filter @hephaestus/worker agent triage request="Warehouse leads need to ..."
 *   pnpm --filter @hephaestus/worker agent story-reviewer request=@request.txt story=@story.md
 */
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import Anthropic from "@anthropic-ai/sdk";
import { config as loadEnv } from "dotenv";
import {
  committedTodayUsd,
  createDb,
  currentPrice,
  eq,
  fingerprintSecrets,
  leakGate,
  loadConfig,
  loadPersonas,
  promptVariables,
  redact,
  route,
  schema,
} from "@hephaestus/core";
import { runOperation } from "./operation.js";
import { MessagesRuntime } from "./runtimes/messages.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "../../..");
loadEnv({ path: join(root, ".env.local"), quiet: true });

const [name, ...pairs] = process.argv.slice(2).filter((a) => a !== "--");
const personas = await loadPersonas(join(root, "factory/agents"));
const persona = personas.get(name ?? "");
if (!persona?.promptTemplate) {
  const names = [...personas.values()].filter((p) => p.promptTemplate).map((p) => p.name);
  throw new Error(`usage: agent <${names.join("|")}> variable=text|@file ...`);
}

const secrets: string[] = [];
const input: Record<string, string> = {};
for (const pair of pairs) {
  const at = pair.indexOf("=");
  if (at < 1) throw new Error(`expected variable=text, got "${pair}"`);
  const raw = pair.slice(at + 1);
  const clean = redact(raw.startsWith("@") ? await readFile(resolve(process.env.INIT_CWD ?? ".", raw.slice(1)), "utf8") : raw);
  input[pair.slice(0, at)] = clean.text;
  secrets.push(...clean.secrets);
}

// Run by hand, an agent has no project: its background is empty unless one is given as context=@file.
if (promptVariables(persona.promptTemplate).includes("context")) input.context ??= "";

const config = loadConfig();
const db = createDb(config.DATABASE_URL);
const today = await committedTodayUsd(db);
if (today + persona.budgetUsd > config.HEPH_DAILY_BUDGET_USD) {
  throw new Error(`daily budget: $${today.toFixed(4)} committed of $${config.HEPH_DAILY_BUDGET_USD}`);
}
const decision = route({ category: persona.category, attempt: 1, defaultTierOverride: persona.defaultTier });
if (decision.kind !== "run") throw new Error(decision.reason);

const key = randomBytes(32);
const fingerprints = fingerprintSecrets(secrets, key);
const outcome = await runOperation(
  { db, log: () => undefined },
  {
    persona,
    runtime: new MessagesRuntime(new Anthropic({ apiKey: config.ANTHROPIC_API_KEY }), (model) => currentPrice(db, model)),
    route: decision,
    input,
    ledger: { description: `${persona.name}: run by hand`, attempt: 1 },
    leakCheck: (output) => leakGate(output, fingerprints, key),
  },
);
const [row] = await db.select().from(schema.operations).where(eq(schema.operations.id, outcome.operationId));
if (outcome.kind === "passed") {
  console.log(typeof outcome.value === "string" ? outcome.value : JSON.stringify(outcome.value, null, 2));
} else {
  console.error(outcome.kind === "failed_gate" ? outcome.verdict : outcome.error);
}
console.error(
  `\n${outcome.kind} · ${row?.model} · ${row?.inputTokens} in, ${row?.outputTokens} out · ` +
    `${row?.costSource === "unknown" ? "cost unknown" : `$${row?.costUsd}`} · operation ${outcome.operationId}`,
);
process.exit(outcome.kind === "passed" ? 0 : 1);
