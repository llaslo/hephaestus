import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, lt, sql } from "drizzle-orm";
import type { Db } from "./db/client.js";
import { operations, workflowRuns } from "./db/schema.js";

export type WorkflowRun = typeof workflowRuns.$inferSelect;

/** A running row whose heartbeat is older than this belongs to a dead worker. */
export const STALE_RUN_SECONDS = 180;
export const HEARTBEAT_SECONDS = 30;

export type ClaimedRun = WorkflowRun & { claimId: string };

/** Thrown when another worker has taken over the run. The loser must stop without side effects. */
export class ClaimLostError extends Error {
  override readonly name = "ClaimLostError";
}

/** What a run is about: a story (GitHub issue) or a request that has no story yet. */
export type RunSubject = { storyId: string } | { requestId: string };

/**
 * Take ownership of a subject's run: resume the paused one if there is one, else start fresh.
 * Returns null when another worker already has a live run, or when the subject's last run ended
 * after `seenAt` (the job was queued from information that is now out of date).
 */
export async function claimRun(
  db: Db,
  args: RunSubject & { workflow: string; stage: string; seenAt?: Date },
): Promise<ClaimedRun | null> {
  const claimId = randomUUID();
  const subject = "storyId" in args ? { storyId: args.storyId } : { requestId: args.requestId };
  const isSubject = "storyId" in args ? eq(workflowRuns.storyId, args.storyId) : eq(workflowRuns.requestId, args.requestId);
  const [latest] = await db
    .select()
    .from(workflowRuns)
    .where(and(isSubject, eq(workflowRuns.workflow, args.workflow)))
    .orderBy(desc(workflowRuns.startedAt))
    .limit(1);

  if (latest?.status === "running") return null;
  if (latest?.endedAt && args.seenAt && latest.endedAt > args.seenAt) return null;

  if (latest?.status === "queued") {
    const [resumed] = await db
      .update(workflowRuns)
      .set({ status: "running", claimId, heartbeatAt: sql`now()` })
      .where(and(eq(workflowRuns.id, latest.id), eq(workflowRuns.status, "queued")))
      .returning();
    return resumed ? { ...resumed, claimId } : null;
  }

  // The partial unique index makes this insert a no-op if another worker got there first.
  const [created] = await db
    .insert(workflowRuns)
    .values({ ...subject, workflow: args.workflow, stage: args.stage, status: "running", claimId, heartbeatAt: sql`now()` })
    .onConflictDoNothing()
    .returning();
  return created ? { ...created, claimId } : null;
}

/** Update a run only while we still own it. Also refreshes the heartbeat. */
export async function updateRun(
  db: Db,
  run: { id: string; claimId: string },
  set: Partial<Pick<WorkflowRun, "status" | "stage" | "checkpoint" | "endedAt">> = {},
): Promise<void> {
  const rows = await db
    .update(workflowRuns)
    .set({ ...set, heartbeatAt: sql`now()` })
    .where(and(eq(workflowRuns.id, run.id), eq(workflowRuns.claimId, run.claimId), eq(workflowRuns.status, "running")))
    .returning({ id: workflowRuns.id });
  if (!rows.length) throw new ClaimLostError(`run ${run.id} was taken over by another worker`);
}

type Tx = Pick<Db, "update">;

/** Close operations whose outcome was never recorded. Their cost is unknown, not zero. */
async function closeOpenOperations(tx: Tx, runId: string, error: string): Promise<void> {
  await tx
    .update(operations)
    .set({ status: "failed_error", endedAt: new Date(), costSource: "unknown", error })
    .where(and(eq(operations.workflowRunId, runId), eq(operations.status, "running")));
}

/** Put our run back in the queue. The next poll resumes it from its checkpoint and the ledger. */
export async function pauseRun(
  db: Db,
  run: { id: string; claimId: string },
  checkpoint: Record<string, unknown>,
): Promise<void> {
  await db.transaction(async (tx) => {
    await updateRun(tx as unknown as Db, run, { status: "queued", checkpoint });
    await closeOpenOperations(tx, run.id, "run paused before the outcome was recorded");
  });
}

/**
 * Return abandoned runs to the queue, and close the operations they left open with an unknown cost.
 * Safe to call from any number of workers at any time.
 */
export async function reapStaleRuns(db: Db, staleSeconds = STALE_RUN_SECONDS): Promise<string[]> {
  return db.transaction(async (tx) => {
    const stale = await tx
      .update(workflowRuns)
      .set({ status: "queued", claimId: null })
      .where(
        and(
          eq(workflowRuns.status, "running"),
          lt(workflowRuns.heartbeatAt, sql`now() - make_interval(secs => ${staleSeconds})`),
        ),
      )
      .returning({ id: workflowRuns.id });
    for (const { id } of stale) {
      await closeOpenOperations(tx, id, "worker stopped during the operation");
    }
    return stale.map((r) => r.id);
  });
}

export interface RunHistory {
  /** Number of the step's latest attempt. */
  attempts: number;
  gateFailures: number;
  crashes: number;
  /** Attempts the provider refused because of load. They are waited out, and are not crashes. */
  refusals: number;
  lastOperationId: string | null;
  /** Findings to feed into the next attempt. */
  feedback: string[];
}

/** Rebuild a step's retry state from the ledger, so a resumed run continues where it stopped. */
export async function runHistory(db: Db, runId: string, step: string): Promise<RunHistory> {
  const ops = await db
    .select()
    .from(operations)
    .where(and(eq(operations.workflowRunId, runId), eq(operations.step, step)))
    .orderBy(asc(operations.attempt));
  // A crash produces no findings, so feedback comes from the last attempt that reached the gate.
  const judged = ops.filter((o) => o.status === "failed_gate").at(-1);
  return {
    attempts: ops.length,
    gateFailures: ops.filter((o) => o.status === "failed_gate").length,
    crashes: ops.filter((o) => o.status === "failed_error").length,
    refusals: ops.filter((o) => o.status === "cancelled").length,
    lastOperationId: ops.at(-1)?.id ?? null,
    feedback: (judged?.gateVerdict as { findings?: string[] } | null)?.findings ?? [],
  };
}
