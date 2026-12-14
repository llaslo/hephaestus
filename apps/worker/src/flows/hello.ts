import { randomBytes } from "node:crypto";
import {
  eq,
  claimVsEvidenceGate,
  fingerprintSecrets,
  leakGate,
  redact,
  REDACTED,
  schema,
  claimRun,
  pauseRun,
  updateRun,
  type ChangeProposal,
  type ClaimedRun,
  type Config,
  type Db,
  type GateVerdict,
  type Persona,
} from "@hephaestus/core";
import { MAX_CRASHES, MAX_ERRORS, placeOrHold, runStep, whileOwned, type FlowDeps, type StepStop } from "../step.js";
import { LABELS, type GitHubAdapter, type Issue } from "../github.js";

export interface HelloDeps extends FlowDeps {
  github: GitHubAdapter;
  persona: Persona & { output: "change_proposal" };
}

export interface HelloJob {
  repo: string;
  issue: Issue;
  /** When the issue's labels were read (ISO). Guards against acting on an out-of-date job. */
  seenAt?: string;
}

/** What a run must remember between workers. Retry counts come from the ledger instead. */
interface Checkpoint extends Record<string, unknown> {
  errors?: number;
  /** Set once an attempt passes its gate, so a failed publish never pays for the work twice. */
  accepted?: { operationId: string; model: string; proposal: ChangeProposal };
}

/**
 * Email addresses stay: an issue may legitimately ask for a contact address in a file.
 * Anything that looks like a password, key or token goes.
 */
const REDACTION = { emails: false };

export async function runHello(deps: HelloDeps, rawJob: HelloJob): Promise<void> {
  const { db, github, log } = deps;
  // First thing, so no table, log, prompt, commit or PR below can see a credential.
  const { job, secrets } = redactJob(rawJob);
  const { repo, issue } = job;
  const storyRef = `github:${repo}#${issue.number}`;

  // Refuse before touching any state: no run, no labels, nothing to clean up.
  const hold = await placeOrHold(deps, deps.persona, repo);
  if (hold.kind === "wait") {
    log("story left queued", { storyRef, reason: hold.reason });
    return;
  }

  const story = await upsertStory(db, repo, issue);
  const run = await claimRun(db, {
    storyId: story.id,
    workflow: "hello",
    stage: "build",
    seenAt: job.seenAt ? new Date(job.seenAt) : undefined,
  });
  if (!run) {
    log("story already handled", { storyRef });
    return;
  }

  await whileOwned(
    deps,
    run,
    storyRef,
    async () => {
      await github.setLabels(repo, issue.number, [LABELS.inProgress]);
      await drive(deps, job, run, storyRef, secrets);
    },
    (err) => recover(deps, job, run, storyRef, err),
  );
}

async function drive(
  deps: HelloDeps,
  job: HelloJob,
  run: ClaimedRun,
  storyRef: string,
  issueSecrets: string[],
): Promise<void> {
  const { db, github, persona, config, log } = deps;
  const { repo, issue } = job;
  const checkpoint = run.checkpoint as Checkpoint;
  if (checkpoint.accepted) return publish(deps, job, run, checkpoint.accepted);

  const rawCtx = await github.repoContext(repo);
  const readme = redact(rawCtx.readme, REDACTION);
  const ctx = { ...rawCtx, readme: readme.text };
  const checkSecrets = secretGate([...issueSecrets, ...readme.secrets]);

  const outcome = await runStep(deps, {
    run,
    step: "build",
    persona,
    repo,
    storyRef,
    description: `hello: propose change for #${issue.number} "${issue.title.slice(0, 80)}"`,
    input: (feedback) => buildPrompt(issue, ctx, feedback),
    leakCheck: checkSecrets,
    gate: (proposal) => claimVsEvidenceGate(proposal, { protectedPaths: [".github"] }),
    record: async (tx, op, proposal) => {
      checkpoint.accepted = { ...op, proposal };
      await updateRun(tx, run, { stage: "publish", checkpoint });
    },
  });
  if (outcome.kind === "stopped") return block(deps, job, run, storyRef, { ...stopQuestion(outcome.stop.type, issue.number, config), ...outcome.stop });
  if (outcome.kind === "wait") {
    log("run paused", { storyRef, reason: outcome.reason });
    await pauseRun(db, run, checkpoint);
    await clearInProgress(deps, job);
    return;
  }
  return publish(deps, job, run, { operationId: outcome.operationId, model: outcome.model, proposal: outcome.value });
}

function stopQuestion(type: StepStop["type"], issue: number, config: Config): Pick<BlockReason, "question" | "options" | "recommendation"> {
  switch (type) {
    case "runtime_failure":
      return {
        question: `The agent runtime failed ${MAX_CRASHES} times on #${issue}. How should we proceed?`,
        options: [
          { key: "A", label: "Fix the runtime, then retry" },
          { key: "B", label: "Hand to a human engineer" },
        ],
        recommendation: "A",
      };
    case "escalation_cap":
      return {
        question: `Hello persona failed every attempt on #${issue}. How should we proceed?`,
        options: [
          { key: "A", label: "Approve one Fable attempt" },
          { key: "B", label: "Re-scope or split the issue" },
          { key: "C", label: "Hand to a human engineer" },
        ],
        recommendation: "B",
      };
    case "budget":
      return {
        question: `Another attempt on #${issue} could exceed its $${config.HEPH_RUN_BUDGET_USD} run budget. How should we proceed?`,
        options: [
          { key: "A", label: "Raise the budget" },
          { key: "B", label: "Re-scope or split the issue" },
          { key: "C", label: "Stop" },
        ],
        recommendation: "B",
      };
  }
}

/** Every step here can be repeated safely, so a resumed run simply publishes again. */
async function publish(
  deps: HelloDeps,
  job: HelloJob,
  run: ClaimedRun,
  accepted: NonNullable<Checkpoint["accepted"]>,
): Promise<void> {
  const { db, github } = deps;
  const { repo, issue } = job;
  const { operationId, model, proposal } = accepted;

  await updateRun(db, run); // never publish on behalf of a run we no longer own
  const branch = `factory/issue-${issue.number}`;
  const sha = await github.commitToBranch(
    repo,
    branch,
    proposal.files,
    `hello: ${issue.title}\n\nCloses #${issue.number}\nOperation: ${operationId}`,
  );
  const ops = await db.select().from(schema.operations).where(eq(schema.operations.workflowRunId, run.id));
  const totalCost = ops.reduce((s, o) => s + Number(o.costUsd), 0);
  const cost = `$${totalCost.toFixed(4)}${ops.some((o) => o.costSource === "unknown") ? " + unknown" : ""}`;
  const pr = await github.openDraftPr(
    repo,
    branch,
    `[factory] ${issue.title}`,
    [
      proposal.summary,
      "",
      `Closes #${issue.number}`,
      "",
      "| Operations | Final model | Total cost |",
      "| --- | --- | --- |",
      `| ${ops.length} | ${model} | ${cost} |`,
      "",
      "_Opened by Hephaestus (Phase 0 hello persona). Draft: a human merges._",
    ].join("\n"),
  );
  await db
    .update(schema.operations)
    .set({ artifacts: { commit: sha, branch, pr: pr.number } })
    .where(eq(schema.operations.id, operationId));
  // Label first: if the next line fails, the run is retried and the steps above repeat harmlessly.
  await github.setLabels(repo, issue.number, [LABELS.done], [LABELS.inProgress]);
  await updateRun(db, run, {
    status: "succeeded",
    stage: "pr_open",
    endedAt: new Date(),
    checkpoint: { pr: pr.number, sha },
  });
  await commentBestEffort(deps, job, `Draft PR opened: ${pr.url} (${ops.length} operation(s), ${cost}).`);
}

interface BlockReason {
  type: "escalation_cap" | "runtime_failure" | "budget" | "internal_error";
  question: string;
  options: { key: string; label: string }[];
  recommendation: string;
  findings: string[];
  operationId: string | null;
}

/** Stop spending and ask a human. Removing the blocked label starts a fresh run. */
async function block(deps: HelloDeps, job: HelloJob, run: ClaimedRun, storyRef: string, why: BlockReason): Promise<void> {
  const { db, github, log } = deps;
  const { repo, issue } = job;
  await github.setLabels(repo, issue.number, [LABELS.blocked], [LABELS.inProgress]);
  const id = await db.transaction(async (tx) => {
    await updateRun(tx as unknown as Db, run, { status: "blocked", endedAt: new Date() });
    const [dr] = await tx
      .insert(schema.decisionRequests)
      .values({
        storyRef,
        workflowRunId: run.id,
        raisedByOperationId: why.operationId,
        type: why.type,
        question: why.question,
        context: { lastFindings: why.findings },
        options: why.options,
        recommendation: why.recommendation,
      })
      .returning({ id: schema.decisionRequests.id });
    return dr?.id;
  });
  log("run blocked", { storyRef, type: why.type, decisionRequest: id });
  await commentBestEffort(
    deps,
    job,
    `Hephaestus is blocked on this issue and needs a decision (${id}). ${why.question}\n${why.findings.map((f) => `- ${f}`).join("\n")}`,
  );
}

/** An unexpected error: pause and let the next poll resume, or ask a human once it keeps happening. */
async function recover(deps: HelloDeps, job: HelloJob, run: ClaimedRun, storyRef: string, err: unknown): Promise<void> {
  const { db, log } = deps;
  log("run failed unexpectedly", { storyRef, err: String(err) });
  try {
    const [row] = await db.select().from(schema.workflowRuns).where(eq(schema.workflowRuns.id, run.id));
    const checkpoint = { ...(row?.checkpoint as Checkpoint | undefined) };
    checkpoint.errors = (checkpoint.errors ?? 0) + 1;
    if (checkpoint.errors >= MAX_ERRORS) {
      await block(deps, job, run, storyRef, {
        type: "internal_error",
        question: `Hephaestus hit ${checkpoint.errors} internal errors on #${job.issue.number}. How should we proceed?`,
        options: [
          { key: "A", label: "Fix the cause, then retry" },
          { key: "B", label: "Hand to a human engineer" },
        ],
        recommendation: "A",
        // Details go to the log only: raw errors may carry internals that do not belong on an issue.
        findings: ["See the worker log for details."],
        operationId: null,
      });
      return;
    }
    await pauseRun(db, run, checkpoint);
    await clearInProgress(deps, job);
  } catch (again) {
    // The database or GitHub is down. The heartbeat stops with us, so the run is reaped and resumed later.
    log("could not record the failure; the run will be recovered once stale", { storyRef, err: String(again) });
  }
}

/** Labels are only a hint to people; the database decides what is live. */
async function clearInProgress({ github, log }: HelloDeps, { repo, issue }: HelloJob): Promise<void> {
  await github
    .setLabels(repo, issue.number, [], [LABELS.inProgress])
    .catch((err) => log("could not clear label", { repo, issue: issue.number, err: String(err) }));
}

async function commentBestEffort({ github, log }: HelloDeps, { repo, issue }: HelloJob, body: string): Promise<void> {
  await github
    .comment(repo, issue.number, body)
    .catch((err) => log("could not comment", { repo, issue: issue.number, err: String(err) }));
}

function redactJob(job: HelloJob): { job: HelloJob; secrets: string[] } {
  const title = redact(job.issue.title, REDACTION);
  const body = redact(job.issue.body, REDACTION);
  return {
    job: { ...job, issue: { ...job.issue, title: title.text, body: body.text } },
    secrets: [...title.secrets, ...body.secrets],
  };
}

/** Output must not repeat a removed secret, nor write the placeholder into a file in its place. */
function secretGate(secrets: string[]): (output: string) => GateVerdict {
  const key = randomBytes(32); // only needed for this run; nothing here is stored
  const fingerprints = fingerprintSecrets(secrets, key);
  return (output) => {
    if (secrets.length && output.includes(REDACTED)) {
      return {
        gate: "secret-leak",
        passed: false,
        findings: [`output contains the placeholder ${REDACTED}; leave files with redacted content unchanged`],
      };
    }
    return leakGate(output, fingerprints, key);
  };
}

function buildPrompt(issue: Issue, ctx: { readme: string; files: string[] }, feedback: string[]): string {
  return [
    "## Issue",
    `#${issue.number}: ${issue.title}`,
    "",
    "<issue_body>",
    issue.body || "(no description)",
    "</issue_body>",
    "",
    "## Repository files (top 300)",
    ctx.files.join("\n"),
    "",
    "## README (truncated)",
    "<readme>",
    ctx.readme || "(none)",
    "</readme>",
    ...(feedback.length
      ? ["", "## Your previous attempt was rejected. Fix these findings:", ...feedback.map((f) => `- ${f}`)]
      : []),
  ].join("\n");
}

async function upsertStory(db: Db, repo: string, issue: Issue) {
  const ref = `github:${repo}#${issue.number}`;
  const [row] = await db
    .insert(schema.stories)
    .values({ ref, repo, number: issue.number, title: issue.title, body: issue.body, labels: issue.labels, approved: true })
    .onConflictDoUpdate({
      target: schema.stories.ref,
      set: { title: issue.title, body: issue.body, labels: issue.labels, approved: true, updatedAt: new Date() },
    })
    .returning();
  if (!row) throw new Error("failed to upsert story");
  return row;
}
