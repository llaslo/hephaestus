import { and, asc, desc, eq, inArray, isNotNull } from "drizzle-orm";
import type { Db } from "./db/client.js";
import { decisionRequests, prds, requests, requirements, stories, storyDrafts, workflowRuns, type Request, type Requirement, type Story, type StoryDraft } from "./db/schema.js";

type Tx = Pick<Db, "select" | "insert" | "update">;

/** A request that will not change again without a new one being made. */
const FINISHED: ReadonlySet<Request["status"]> = new Set(["stories_ready", "rejected", "published"]);

/**
 * Give each requirement of a brief's approved PRD its own request, which the story workflow picks up.
 * Each is the requirement's text alone: triage and the story agents were evaluated on one standalone request.
 * Safe to repeat: a requirement never gets a second request.
 */
export async function startStories(tx: Tx, brief: Request): Promise<number> {
  const rows = await tx
    .select({ requirement: requirements })
    .from(requirements)
    .innerJoin(prds, eq(prds.id, requirements.prdId))
    .where(and(eq(prds.requestId, brief.id), isNotNull(prds.approvedAt)))
    .orderBy(asc(requirements.position));
  if (!rows.length) return 0;
  const made = await tx
    .insert(requests)
    .values(
      rows.map(({ requirement }) => ({
        body: requirement.text,
        source: "prd",
        repo: brief.repo,
        workflow: "refine" as const,
        requirementId: requirement.id,
        parentRequestId: brief.id,
        // The brief's removed credentials must not come back in a story either.
        secretFingerprints: brief.secretFingerprints,
        secretKeyId: brief.secretKeyId,
      })),
    )
    .onConflictDoNothing({ target: requests.requirementId })
    .returning({ id: requests.id });
  return made.length;
}

/**
 * Move approved briefs along: start the stories of one that has none yet, and reopen one whose
 * requirements have all finished, so the worker checks traceability and publishes. Returns the reopened briefs.
 */
export async function advanceBriefs(db: Db): Promise<string[]> {
  const waiting = await db.select().from(requests).where(and(eq(requests.workflow, "intake"), eq(requests.status, "prd_approved")));
  const ready: string[] = [];
  for (const brief of waiting) {
    const children = await db.select({ status: requests.status }).from(requests).where(eq(requests.parentRequestId, brief.id));
    if (!children.length) {
      await db.transaction((tx) => startStories(tx, brief));
    } else if (children.every((c) => FINISHED.has(c.status))) {
      const moved = await db
        .update(requests)
        .set({ status: "open", updatedAt: new Date() })
        .where(and(eq(requests.id, brief.id), eq(requests.status, "prd_approved")))
        .returning({ id: requests.id });
      ready.push(...moved.map((r) => r.id));
    }
  }
  return ready;
}

export interface RequirementStories {
  requirement: Requirement;
  /** The request made from the requirement, once stories have been started. */
  request: Request | null;
  /** Its approved stories, in order. Empty until the request has finished, and if it was rejected. */
  stories: (StoryDraft & { issue: Story | null })[];
  /** The question about it that is waiting for a person, if any. */
  askId: string | null;
}

/** Each requirement of a brief's approved PRD with what became of it. This is what G2 checks and what is published. */
export async function briefStories(db: Db, briefId: string): Promise<RequirementStories[]> {
  const reqs = await db
    .select({ requirement: requirements })
    .from(requirements)
    .innerJoin(prds, eq(prds.id, requirements.prdId))
    .where(and(eq(prds.requestId, briefId), isNotNull(prds.approvedAt)))
    .orderBy(asc(requirements.position));
  const children = await db.select().from(requests).where(eq(requests.parentRequestId, briefId));
  const ids = children.map((c) => c.id);
  const asks = ids.length
    ? await db.select({ id: decisionRequests.id, requestId: decisionRequests.requestId }).from(decisionRequests).where(and(inArray(decisionRequests.requestId, ids), eq(decisionRequests.status, "open")))
    : [];
  const out: RequirementStories[] = [];
  for (const { requirement } of reqs) {
    const request = children.find((c) => c.requirementId === requirement.id) ?? null;
    let found: RequirementStories["stories"] = [];
    if (request?.status === "stories_ready") {
      // The run that finished holds the stories; earlier runs hold drafts it replaced.
      const [run] = await db
        .select({ id: workflowRuns.id })
        .from(workflowRuns)
        .where(and(eq(workflowRuns.requestId, request.id), eq(workflowRuns.status, "succeeded")))
        .orderBy(desc(workflowRuns.startedAt))
        .limit(1);
      const rows = run
        ? await db
            .select({ draft: storyDrafts, issue: stories })
            .from(storyDrafts)
            .leftJoin(stories, eq(stories.id, storyDrafts.storyId))
            .where(and(eq(storyDrafts.workflowRunId, run.id), isNotNull(storyDrafts.approvedAt)))
            .orderBy(asc(storyDrafts.featureIndex))
        : [];
      found = rows.map((r) => ({ ...r.draft, issue: r.issue }));
    }
    out.push({ requirement, request, stories: found, askId: asks.find((a) => a.requestId === request?.id)?.id ?? null });
  }
  return out;
}

/** Marks an issue as one story of one requirement, so publishing again finds it instead of making another. */
export const storyMarker = (requestId: string, featureIndex: number): string => `<!-- hephaestus:story:${requestId}:${featureIndex} -->`;

/** A story as a proposed issue: its heading becomes the title, and a footer says where it came from. */
export function storyIssue(story: Pick<StoryDraft, "body" | "feature" | "requestId" | "featureIndex">, source: { prdTitle: string; ref: string }) {
  const lines = story.body.trim().split("\n");
  const heading = /^#\s+(.+)$/.exec(lines[0] ?? "")?.[1]?.trim();
  const marker = storyMarker(story.requestId, story.featureIndex);
  const footer = `---\nProposed by Hephaestus from requirement ${source.ref} of the PRD "${source.prdTitle}". Nothing is built from it until a person approves it.`;
  return {
    title: (heading ?? story.feature).slice(0, 200),
    body: `${(heading ? lines.slice(1) : lines).join("\n").trim()}\n\n${footer}\n${marker}`,
    marker,
  };
}
