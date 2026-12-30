/**
 * Submit a request for the worker to turn into stories, or a brief to turn into a PRD, or see how one is doing.
 *   pnpm request "Customers should be able to cancel an order before it ships."
 *   pnpm request --file request.txt --repo owner/name
 *   pnpm request --brief --file brief.txt                  (an agent suggests the path, and a person confirms it)
 *   pnpm request --brief --prd --file brief.txt            (pick the path yourself: a PRD first)
 *   pnpm request --brief --epic "Let customers cancel an order before it ships."   (or one epic, with no PRD)
 *   pnpm request --show <id>
 */
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { config as loadEnv } from "dotenv";
import { and, briefEpics, createDb, desc, eq, latestPrd, loadConfig, renderPrd, schema, submitRequest, type Db } from "@hephaestus/core";

loadEnv({ path: join(dirname(fileURLToPath(import.meta.url)), "../../../.env.local"), quiet: true });

const { values, positionals } = parseArgs({
  args: process.argv.slice(2).filter((a) => a !== "--"),
  allowPositionals: true,
  options: { file: { type: "string" }, repo: { type: "string" }, show: { type: "string" }, brief: { type: "boolean" }, epic: { type: "boolean" }, prd: { type: "boolean" } },
});
const config = loadConfig();
const db = createDb(config.DATABASE_URL);

try {
  if (values.show) await show(db, values.show);
  else await submit();
  process.exit(0);
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
}

async function submit() {
  if (Boolean(values.file) === Boolean(positionals.length)) throw new Error('give the request as "text" or with --file, not both');
  if ((values.epic || values.prd) && !values.brief) throw new Error("--epic and --prd go with --brief: they pick the brief's path");
  if (values.epic && values.prd) throw new Error("give --epic or --prd, not both");
  if (values.repo && !config.HEPH_REPOS.includes(values.repo)) throw new Error(`${values.repo} is not in HEPH_REPOS`);
  // A brief's stories are published, so it must say where. With one repository configured there is no choice to make.
  const repo = values.repo ?? (values.brief && config.HEPH_REPOS.length === 1 ? config.HEPH_REPOS[0] : undefined);
  if (values.brief && !repo) throw new Error("a brief needs --repo: its stories are proposed there as issues");
  const text = values.file ? await readFile(resolve(process.env.INIT_CWD ?? ".", values.file), "utf8") : positionals.join(" ");
  const { request, removed } = await submitRequest(
    db,
    { text, source: "cli", repo, workflow: values.brief ? "intake" : "refine", path: values.epic ? "epic" : values.prd ? "prd" : undefined },
    config.HEPH_FINGERPRINT_KEY,
  );
  console.log(`Submitted ${request.id}`);
  if (values.brief && !request.path) console.log("An agent will suggest a path (a PRD first, or one epic), and then it waits for a person to confirm it.");
  if (removed) console.log(`Removed ${removed} credential(s) or email address(es) before saving.`);
  console.log(`See progress: pnpm request --show ${request.id}`);
}

async function show(db: Db, id: string) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new Error(`not a request id: ${id}`);
  const [request] = await db.select().from(schema.requests).where(eq(schema.requests.id, id));
  if (!request) throw new Error(`no request ${id}`);
  const ops = await db.select().from(schema.operations).where(eq(schema.operations.storyRef, `request:${id}`)).orderBy(schema.operations.startedAt);
  const drafts = await db
    .select()
    .from(schema.storyDrafts)
    .where(eq(schema.storyDrafts.requestId, id))
    .orderBy(schema.storyDrafts.featureIndex, schema.storyDrafts.round);

  console.log(`Status: ${request.status}${request.path ? `\nPath: ${request.path === "epic" ? "epic (no PRD)" : "PRD"}` : ""}\n\n${request.body}\n`);
  for (const o of ops) {
    const cost = o.costSource === "unknown" ? "cost unknown" : `$${o.costUsd}`;
    console.log(`  ${o.step} #${o.attempt} · ${o.status} · ${o.model} · ${cost}`);
  }
  console.log(`  total $${ops.reduce((s, o) => s + Number(o.costUsd), 0).toFixed(4)}`);
  for (const d of drafts.filter((x) => x.approvedAt)) console.log(`\n--- Story ${d.featureIndex + 1} (draft ${d.round}, approved by the reviewer) ---\n${d.body}`);
  const prd = await latestPrd(db, id);
  if (prd) console.log(`\n--- PRD version ${prd.version} (${prd.approvedAt ? "approved by a person" : "not approved yet"}) ---\n${renderPrd(prd.content)}`);
  for (const { epic, issue, items } of await briefEpics(db, id)) {
    const covers = items.flatMap((i) => (i.requirement ? [i.requirement.ref] : []));
    const stories = items.reduce((n, i) => n + i.stories.length, 0);
    console.log(`\n--- Epic ${epic.position + 1}: ${epic.title}${issue ? ` (issue #${issue.number})` : ""} ---\n${epic.summary}`);
    console.log(`  ${covers.length ? `covers ${covers.join(", ")} · ` : ""}${stories} ${stories === 1 ? "story" : "stories"} written`);
  }
  if (request.status !== "needs_human") return;
  const [ask] = await db
    .select()
    .from(schema.decisionRequests)
    .where(and(eq(schema.decisionRequests.requestId, id), eq(schema.decisionRequests.status, "open")))
    .orderBy(desc(schema.decisionRequests.createdAt))
    .limit(1);
  if (!ask) return;
  console.log(`\nNeeds a person (${ask.type}): ${ask.question}`);
  const { suggested, reason } = ask.context as { suggested?: string; reason?: string };
  if (suggested) console.log(`Suggested: ${suggested === "epic" ? "one epic, with no PRD" : "a PRD first"}. ${reason ?? ""}`);
  console.log(`Answer it at ${process.env.HEPH_PUBLIC_URL ?? "http://127.0.0.1:3000"}/decisions/${ask.id}`);
  for (const f of (ask.context as { lastFindings?: string[] }).lastFindings ?? []) console.log(`  - ${f}`);
}
