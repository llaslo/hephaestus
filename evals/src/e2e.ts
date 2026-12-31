/**
 * Run the end-to-end eval. Costs money: see evals/SCORES.md for what the last full run cost
 * (20 requests and 9 briefs, three runs each).
 *   pnpm eval:e2e                              every request and brief, three times
 *   pnpm eval:e2e --repeat 1 --filter vague    fewer runs
 *   pnpm eval:e2e --filter "^brief-"           only the briefs
 *   pnpm eval:e2e --tier haiku                 every agent on another tier
 *   pnpm eval:e2e --max-usd 1                  start no new run once this much is spent (default 6)
 *   pnpm eval:e2e --context                    in a project that describes its product (evals/e2e/context.json)
 *
 * Each request goes through the production refine flow, from triage, with real agents. Each brief goes
 * through the production intake flow on its path: a scripted person confirms the path the sizer suggests
 * and approves the PRD as drafted, and the issues are "published" to memory, never to GitHub.
 * It uses its own database (the configured one's name plus "_e2e"), so a running worker never picks
 * these requests up and their cost stays out of the real ledger.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import Anthropic from "@anthropic-ai/sdk";
import { config as loadEnv } from "dotenv";
import { randomBytes } from "node:crypto";
import { createDb, createProject, currentPrice, eq, loadConfig, loadPersonas, schema, signIn, sql, TIERS, updateProject, type OutputName, type Persona, type Tier } from "@hephaestus/core";
import type { IntakeDeps } from "@hephaestus/worker/flows/intake";
import type { RefineDeps } from "@hephaestus/worker/flows/refine";
import { MessagesRuntime } from "@hephaestus/worker/runtimes/messages";
import { E2E_REPO, loadDataset, runBrief, runCase, summarize, TARGET, type BriefDeps, type E2eResult } from "./e2e-run.js";

const here = fileURLToPath(new URL("..", import.meta.url));
const root = join(here, "..");
loadEnv({ path: join(root, ".env.local"), quiet: true });

const { values } = parseArgs({
  options: {
    repeat: { type: "string", default: "3" },
    concurrency: { type: "string", default: "2" },
    "max-usd": { type: "string", default: "6" },
    filter: { type: "string" },
    tier: { type: "string" },
    context: { type: "boolean", default: false },
  },
});
const repeat = positive("repeat");
const concurrency = positive("concurrency");
const maxUsd = positive("max-usd");
if (values.tier && !TIERS.includes(values.tier as Tier)) throw new Error(`unknown tier ${values.tier}; use ${TIERS.join(", ")}`);

function positive(name: "repeat" | "concurrency" | "max-usd"): number {
  const n = Number(values[name]);
  if (!(n > 0) || (name !== "max-usd" && !Number.isInteger(n))) throw new Error(`--${name} must be a positive number`);
  return n;
}

const cases = loadDataset().filter((c) => !values.filter || new RegExp(values.filter).test(c.id));
if (!cases.length) throw new Error(`no request matches /${values.filter}/`);

// A separate database, created and migrated on first use.
const mainUrl = new URL(loadConfig().DATABASE_URL);
const name = `${mainUrl.pathname.slice(1)}_e2e`;
if (!/^\w+$/.test(name)) throw new Error(`cannot derive a database name from ${mainUrl.pathname}`);
const url = new URL(mainUrl);
url.pathname = `/${name}`;
const admin = createDb(mainUrl.href);
const existing = await admin.execute(sql`select 1 from pg_database where datname = ${name}`);
if (!existing.length) await admin.execute(sql.raw(`create database "${name}"`));
for (const script of ["db:migrate", "db:seed"]) {
  const run = spawnSync("pnpm", ["--silent", "--filter", "@hephaestus/core", script], {
    cwd: root,
    stdio: ["ignore", "ignore", "inherit"],
    env: { ...process.env, DATABASE_URL: url.href },
  });
  if (run.status !== 0) throw new Error(`${script} failed for database ${name}`);
}

// This batch has its own spending limit, so the daily budget (shared with earlier batches today) is lifted.
// The scripted person who answers for a brief exists only in this database, with a key made for this batch.
const PERSON = { id: 900_000_001, login: "e2e-person" };
const config = loadConfig({
  ...process.env, DATABASE_URL: url.href, HEPH_DAILY_BUDGET_USD: "1000000",
  HEPH_REPOS: E2E_REPO, HEPH_PINNED_REPOS: "", HEPH_ALLOWED_GITHUB_USERS: `${PERSON.id}:${PERSON.login}`, HEPH_APPROVAL_KEY: randomBytes(32).toString("hex"),
});
const db = createDb(url.href);
const all = await loadPersonas(join(root, "factory/agents"));
function persona<K extends OutputName>(agent: string, output: K): Persona & { output: K } {
  const p = all.get(agent);
  if (p?.output !== output) throw new Error(`factory/agents: "${agent}" is missing, or its output is not ${output}`);
  return (values.tier ? { ...p, defaultTier: values.tier as Tier } : p) as Persona & { output: K };
}
const problems: string[] = [];
const deps: RefineDeps = {
  db,
  config,
  personas: { triage: persona("triage", "triage"), writer: persona("story-writer", "story"), reviewer: persona("story-reviewer", "story_review"), explainer: persona("explainer", "explanation") },
  // More retries than production's five: a rate limit caused by running requests side by side says nothing about the workflow.
  runtimes: { messages: new MessagesRuntime(new Anthropic({ apiKey: config.ANTHROPIC_API_KEY, maxRetries: 8 }), (model) => currentPrice(db, model)) },
  policy: { defaultRuntime: "messages", byPersona: {}, byRepo: {}, pinnedRepos: [] },
  log: (msg, extra) => {
    if (msg === "run failed unexpectedly") problems.push(`${extra?.storyRef}: ${extra?.err}`);
  },
};

const intake: IntakeDeps = {
  ...deps,
  personas: { analyst: persona("intake-analyst", "intake"), auditor: persona("requirements-auditor", "prd_audit"), planner: persona("epic-planner", "epics"), sizer: persona("brief-sizer", "sizing"), explainer: persona("explainer", "explanation") },
  issues: { proposeIssue: async () => { throw new Error("each run brings its own publisher"); }, addSubIssue: async () => { throw new Error("each run brings its own publisher"); } },
};
const briefDeps: BriefDeps = { refine: deps, intake, person: (await signIn(db, PERSON, config.HEPH_ALLOWED_GITHUB_USERS)).user };

// With --context every run belongs to a project that describes its product, so each agent reads that as background.
// The same requests must end the same way: background explains, and never adds or decides.
let projectId: string | undefined;
if (values.context) {
  const { name: projectName, description, context } = JSON.parse(readFileSync(join(here, "e2e/context.json"), "utf8")) as { name: string; description: string; context: string };
  const fields = { name: projectName, description, context, repos: [], issuesRepo: E2E_REPO };
  const [found] = await db.select({ id: schema.projects.id }).from(schema.projects).where(eq(schema.projects.name, projectName));
  projectId = (found ? await updateProject(db, found.id, fields, [E2E_REPO]) : await createProject(db, fields, null, [E2E_REPO])).id;
}

const batch = `e2e:${new Date().toISOString()}`;
const jobs = cases.flatMap((c) => Array.from({ length: repeat }, (_, i) => ({ ...c, rep: i + 1, projectId })));
const results: E2eResult[] = [];
let next = 0;
let spent = 0;
async function worker() {
  while (next < jobs.length && spent < maxUsd) {
    const job = jobs[next++]!;
    const r = job.brief ? await runBrief(briefDeps, job, batch) : await runCase(deps, job, batch);
    results.push(r);
    spent += r.costUsd;
    const why = r.success ? "" : ` <- ${r.error ?? (r.stop ? `${r.stop.type}: ${r.stop.findings.join("; ")}` : "did not finish")}`;
    const took = r.brief ? ` [${r.brief.path ?? "no path"}${r.brief.suggested ? `, suggested ${r.brief.suggested}` : ""}${r.brief.epics ? `, ${r.brief.epics} epic(s), ${r.brief.stories} published` : ""}${r.brief.requests.length ? `; requests: ${r.brief.requests.join(", ")}` : ""}]` : "";
    console.log(`${r.success ? "PASS" : "FAIL"} ${r.id} r${r.rep} ${r.status}${r.stop ? ` (${r.stop.type})` : ""}${took} $${r.costUsd.toFixed(4)}${why.slice(0, 300)}`);
  }
}
await Promise.all(Array.from({ length: concurrency }, worker));
results.sort((a, b) => a.id.localeCompare(b.id) || a.rep - b.rep);

const s = summarize(results, jobs.length);
const models = [...new Set([...Object.values(deps.personas), ...Object.values(intake.personas)].map((p) => `${p.name} v${p.version}`))].join(", ");
mkdirSync(join(here, "results"), { recursive: true });
const out = join(here, "results", `e2e.${values.tier ?? "default"}${values.context ? ".context" : ""}.json`);
writeFileSync(out, JSON.stringify({ batch, database: name, tier: values.tier ?? "default", context: values.context, prompts: models, repeat, summary: s, results }, null, 2));

const pct = (n: number) => `${(n * 100).toFixed(1)}%`;
console.log(`\n${s.passed ? "PASS" : "FAIL"} end to end${values.context ? ", with project context" : ""}: ${s.successes}/${s.runs} = ${pct(s.rate)} reached the expected end (target ${pct(TARGET)})`);
console.log(`  stories approved: ${s.completeSucceeded}/${s.completeRuns} (${s.completeWithQuestions} then asked a person about details left as TBD) · stopped for a person: ${s.humanStopped}/${s.humanRuns} (all must)`);
if (s.briefRuns) console.log(`  briefs: ${s.briefSucceeded}/${s.briefRuns} reached the expected end, ${s.briefsPublished} of them published`);
console.log(`  cost $${s.costUsd.toFixed(3)} · ${Object.entries(s.byAgent).map(([k, a]) => `${k} ${a.calls} calls $${a.costUsd.toFixed(3)}`).join(" · ")}`);
if (s.runs < s.planned) console.log(`  stopped early: ${s.planned - s.runs} of ${s.planned} runs not started, because $${maxUsd} was spent (--max-usd)`);
for (const p of problems) console.log(`  internal error, ${p}`);
console.log(`  details: ${out}\n  inspect a run: DATABASE_URL=<the ${name} database> pnpm request --show <requestId>`);
process.exit(s.passed ? 0 : 1);
