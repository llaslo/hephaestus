/**
 * Run agent evals. Costs money: about $0.80 for all five suites, nearly all of it for the Sonnet judge.
 *   pnpm eval                          all suites, on each agent's production model
 *   pnpm eval triage --tier haiku      one suite on another tier
 *   pnpm eval triage --filter "^09"    only cases whose description matches
 *   pnpm eval --concurrency 4          requests side by side (default 2: more and the API refuses some)
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { config as loadEnv } from "dotenv";
import { TIERS, type Tier } from "@hephaestus/core";
import { SUITES } from "./agent.js";
import { summarize, TARGET, type EvalFile } from "./score.js";

/** Pinned, and run with npx: it is large, and only people running evals need it. */
const PROMPTFOO = "promptfoo@0.125.0";

const here = fileURLToPath(new URL("..", import.meta.url));
loadEnv({ path: join(here, "../.env.local"), quiet: true });

const { values, positionals } = parseArgs({ allowPositionals: true, options: { tier: { type: "string" }, filter: { type: "string" }, concurrency: { type: "string", default: "2" } } });
const suites = positionals.length ? positionals : [...SUITES];
for (const s of suites) if (!SUITES.includes(s as (typeof SUITES)[number])) throw new Error(`unknown suite ${s}; use ${SUITES.join(", ")}`);
if (values.tier && !TIERS.includes(values.tier as Tier)) throw new Error(`unknown tier ${values.tier}; use ${TIERS.join(", ")}`);
const concurrency = Number(values.concurrency);
if (!Number.isInteger(concurrency) || concurrency < 1) throw new Error("--concurrency must be a positive whole number");
if (!process.env.ANTHROPIC_API_KEY) throw new Error("ANTHROPIC_API_KEY is not set");

mkdirSync(join(here, "results"), { recursive: true });
let failed = false;
for (const suite of suites) {
  const out = join(here, "results", `${suite}.${values.tier ?? "default"}.json`);
  rmSync(out, { force: true }); // never report an older run's score
  const run = spawnSync(
    "npx",
    ["-y", PROMPTFOO, "eval", "-c", `cases/${suite}.yaml`, "--no-cache", "--no-table", "--no-share", "-j", String(concurrency), "-o", out, ...(values.filter ? ["--filter-pattern", values.filter] : [])],
    {
      cwd: here,
      stdio: ["ignore", "ignore", "inherit"],
      env: {
        ...process.env,
        EVAL_AGENT: suite,
        EVAL_TIER: values.tier ?? "",
        PROMPTFOO_CONFIG_DIR: join(here, "results", ".promptfoo"),
        PROMPTFOO_DISABLE_TELEMETRY: "1",
        PROMPTFOO_DISABLE_UPDATE: "1",
        PROMPTFOO_DISABLE_REMOTE_GENERATION: "1",
      },
    },
  );
  // promptfoo exits 100 when a case fails; that is a score, not a crash.
  if (run.error || (run.status !== 0 && run.status !== 100)) throw new Error(`promptfoo failed for ${suite} (exit ${run.status})`);
  const s = summarize(JSON.parse(readFileSync(out, "utf8")) as EvalFile);
  failed ||= !s.passed;
  const pct = (n: number) => `${(n * 100).toFixed(1)}%`;
  console.log(`\n${s.passed ? "PASS" : "FAIL"} ${suite}${values.filter ? ` (only /${values.filter}/)` : ""}: ${pct(s.score)} (target ${pct(TARGET)}), ${s.passedRuns}/${s.runs} runs fully correct`);
  console.log(`  ${Object.entries(s.metrics).map(([k, v]) => `${k} ${pct(v)}`).join(" · ")}`);
  console.log(`  cost $${(s.agentUsd + s.judgeUsd).toFixed(3)} (agent $${s.agentUsd.toFixed(3)}, judge $${s.judgeUsd.toFixed(3)})`);
  for (const f of s.failures) console.log(`  - ${f}`);
}
process.exit(failed ? 1 : 0);
