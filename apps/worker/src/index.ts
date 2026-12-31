import { config as loadEnv } from "dotenv";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { PgBoss } from "pg-boss";
import {
  advanceBriefs,
  createDb,
  currentPrice,
  loadConfig,
  loadPersonas,
  openRequests,
  reapStaleRuns,
  unplaceablePinnedRepos,
  type AgentRuntime,
  type OutputName,
  type Persona,
  type PlacementPolicy,
  type RuntimeKind,
} from "@hephaestus/core";
import { GitHubAdapter } from "./github.js";
import { ManagedAgentsRuntime } from "./runtimes/managed.js";
import { MessagesRuntime } from "./runtimes/messages.js";
import { LocalDockerRuntime } from "./runtimes/local-docker.js";
import { runHello, type HelloDeps } from "./flows/hello.js";
import { runRefine, type RefineDeps } from "./flows/refine.js";
import { runIntake, type IntakeDeps } from "./flows/intake.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "../../..");
loadEnv({ path: join(root, ".env.local") });

const log = (msg: string, extra: Record<string, unknown> = {}) =>
  console.log(JSON.stringify({ t: new Date().toISOString(), msg, ...extra }));

interface QueuedIssue {
  repo: string;
  number: number;
}

const POLL_QUEUE = "poll-github";
const HELLO_QUEUE = "hello-run";
const REFINE_QUEUE = "refine-run";
const INTAKE_QUEUE = "intake-run";
const REQUEST_QUEUES = { refine: REFINE_QUEUE, intake: INTAKE_QUEUE } as const;

/** Find a persona and check it produces what the flow expects. */
function requirePersona<K extends OutputName>(personas: Map<string, Persona>, name: string, output: K): Persona & { output: K } {
  const persona = personas.get(name);
  if (persona?.output !== output) throw new Error(`factory/agents: "${name}" is missing, or its output is not ${output}`);
  return persona as Persona & { output: K };
}

async function main() {
  const config = loadConfig();
  const db = createDb(config.DATABASE_URL);
  const github = await GitHubAdapter.create(config.GITHUB_APP_ID, config.GITHUB_APP_PRIVATE_KEY_PATH);
  const personas = await loadPersonas(join(root, "factory/agents"));
  const hello = requirePersona(personas, "hello", "change_proposal");
  const refinePersonas: RefineDeps["personas"] = {
    triage: requirePersona(personas, "triage", "triage"),
    writer: requirePersona(personas, "story-writer", "story"),
    reviewer: requirePersona(personas, "story-reviewer", "story_review"),
    explainer: requirePersona(personas, "explainer", "explanation"),
  };
  const intakePersonas: IntakeDeps["personas"] = {
    analyst: requirePersona(personas, "intake-analyst", "intake"),
    auditor: requirePersona(personas, "requirements-auditor", "prd_audit"),
    planner: requirePersona(personas, "epic-planner", "epics"),
    sizer: requirePersona(personas, "brief-sizer", "sizing"),
    explainer: requirePersona(personas, "explainer", "explanation"),
  };

  // The SDK waits and retries a rate limit or an overloaded API itself: five tries is about 15 seconds.
  // A refusal that outlasts them pauses the run until the next poll (see MAX_REFUSALS).
  const anthropic = new Anthropic({ apiKey: config.ANTHROPIC_API_KEY, maxRetries: 5 });
  const runtimes: Partial<Record<RuntimeKind, AgentRuntime>> = {
    messages: new MessagesRuntime(anthropic, (model) => currentPrice(db, model)),
  };
  const baseAgentId = process.env.MANAGED_AGENT_ID;
  if (config.MANAGED_ENVIRONMENT_ID && baseAgentId) {
    runtimes.managed = new ManagedAgentsRuntime(
      anthropic,
      baseAgentId,
      config.MANAGED_ENVIRONMENT_ID,
    );
  } else {
    log("Managed Agents not configured: run `pnpm --filter @hephaestus/worker setup:managed`");
  }
  if (config.LOCAL_RUNNER_SLOTS > 0) {
    runtimes.local = new LocalDockerRuntime({
      image: config.LOCAL_RUNNER_IMAGE,
      slots: config.LOCAL_RUNNER_SLOTS,
      apiKey: config.ANTHROPIC_API_KEY,
    });
  }

  const policy: PlacementPolicy = {
    defaultRuntime: config.HEPH_DEFAULT_RUNTIME,
    byPersona: Object.fromEntries([...personas.values()].flatMap((p) => (p.runtime ? [[p.name, p.runtime]] : []))),
    byRepo: {},
    pinnedRepos: config.HEPH_PINNED_REPOS,
  };

  // Fail at startup, not halfway through an issue.
  const stranded = unplaceablePinnedRepos(policy, config.HEPH_REPOS, Object.keys(runtimes) as RuntimeKind[]);
  if (stranded.length) {
    throw new Error(
      `HEPH_PINNED_REPOS: no configured runtime may run ${stranded.join(", ")}. Set LOCAL_RUNNER_SLOTS above 0, or unpin.`,
    );
  }
  for (const p of [hello, ...Object.values(refinePersonas), ...Object.values(intakePersonas)]) {
    if (p.budgetUsd > config.HEPH_RUN_BUDGET_USD) {
      throw new Error(`HEPH_RUN_BUDGET_USD must be at least ${p.budgetUsd}, the budget of one ${p.name} operation.`);
    }
  }

  const boss = new PgBoss(config.DATABASE_URL);
  boss.on("error", (err) => log("pg-boss error", { err: String(err) }));
  await boss.start();
  // "exclusive" is what makes singletonKey mean "one queued or active job per key"; the default
  // policy ignores it. createQueue cannot change an existing queue, hence the new names.
  await boss.createQueue(POLL_QUEUE, { policy: "exclusive" });
  // The heartbeat fails a dead worker's job quickly, so its issue can be queued again.
  await boss.createQueue(HELLO_QUEUE, { policy: "exclusive", heartbeatSeconds: 60, expireInSeconds: 4 * 3600 });
  await boss.createQueue(REFINE_QUEUE, { policy: "exclusive", heartbeatSeconds: 60, expireInSeconds: 4 * 3600 });
  await boss.createQueue(INTAKE_QUEUE, { policy: "exclusive", heartbeatSeconds: 60, expireInSeconds: 4 * 3600 });

  // Polling: GitHub cannot deliver webhooks to localhost.
  await boss.work(POLL_QUEUE, async () => {
    const reaped = await reapStaleRuns(db);
    if (reaped.length) log("recovered abandoned runs", { runs: reaped });
    // Approved briefs: start their stories, or reopen one whose stories are all finished so it is published.
    const ready = await advanceBriefs(db);
    if (ready.length) log("briefs ready to publish", { briefs: ready });
    for (const { id: requestId, workflow } of await openRequests(db)) {
      await boss.send(REQUEST_QUEUES[workflow], { requestId }, { singletonKey: requestId, retryLimit: 0 });
    }
    for (const repo of config.HEPH_REPOS) {
      try {
        const issues = await github.approvedIssues(repo, config.HEPH_APPROVED_LABEL, config.HEPH_EPIC_LABEL);
        for (const issue of issues) {
          // singletonKey: never two runs for the same issue at once.
          // Only a pointer is queued: issue text may hold credentials, and the queue is a database table.
          await boss.send(HELLO_QUEUE, { repo, number: issue.number } satisfies QueuedIssue, {
            singletonKey: `${repo}#${issue.number}`,
            retryLimit: 0,
          });
        }
        if (issues.length) log("enqueued approved issues", { repo, count: issues.length });
      } catch (err) {
        log("poll failed", { repo, err: String(err) });
      }
    }
  });

  await boss.work<QueuedIssue>(HELLO_QUEUE, async (jobs) => {
    for (const job of jobs) {
      const { repo, number } = job.data;
      const seenAt = new Date().toISOString();
      const issue = await github.approvedIssue(repo, number, config.HEPH_APPROVED_LABEL, config.HEPH_EPIC_LABEL);
      if (!issue) continue;
      await runHello({ db, github, runtimes, persona: hello, policy, config, log }, { repo, issue, seenAt });
    }
  });

  await boss.work<{ requestId: string }>(REFINE_QUEUE, async (jobs) => {
    for (const job of jobs) {
      await runRefine({ db, runtimes, personas: refinePersonas, policy, config, log }, job.data.requestId);
    }
  });

  await boss.work<{ requestId: string }>(INTAKE_QUEUE, async (jobs) => {
    for (const job of jobs) {
      await runIntake({ db, runtimes, personas: intakePersonas, issues: github, policy, config, log }, job.data.requestId);
    }
  });

  // Reconciler tick. pg-boss cron is minute-grained; finer polling uses a timer.
  const tick = () => boss.send(POLL_QUEUE, {}, { singletonKey: "poll" }).catch((e) => log("poll enqueue failed", { e: String(e) }));
  await tick();
  setInterval(tick, config.HEPH_POLL_SECONDS * 1000);

  log("worker started", { repos: config.HEPH_REPOS, runtimes: Object.keys(runtimes) });

  const stop = async () => {
    log("stopping");
    await boss.stop({ graceful: true });
    process.exit(0);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
