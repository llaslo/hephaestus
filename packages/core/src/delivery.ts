import { createHash } from "node:crypto";
import { and, asc, desc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { Db } from "./db/client.js";
import { decisionRequests, epics, prds, requests, requirements, stories, storyDrafts, users, workflowRuns, type Epic, type Request, type Requirement, type Story, type StoryDraft } from "./db/schema.js";

type Tx = Pick<Db, "select" | "insert" | "update">;

/** A request that will not change again without a new one being made. */
const FINISHED: ReadonlySet<Request["status"]> = new Set(["stories_ready", "rejected", "published"]);

/**
 * Start a brief's stories as requests the story workflow picks up. With a PRD, each requirement gets a
 * request of its own, holding the requirement's text alone. Without one, the brief's single epic gets one
 * request holding the brief's text. Only the PRD in force counts: a version approved in its place supersedes it. Either is what triage and the story agents were evaluated on: one
 * standalone request. Safe to repeat: a requirement, or an epic, never gets a second request.
 */
export async function startStories(tx: Tx, brief: Request): Promise<number> {
  // The brief's removed credentials must not come back in a story either.
  const inherited = { repo: brief.repo, projectId: brief.projectId, workflow: "refine" as const, parentRequestId: brief.id, secretFingerprints: brief.secretFingerprints, secretKeyId: brief.secretKeyId };
  if (brief.path === "epic") {
    const [epic] = await tx.select({ id: epics.id }).from(epics).where(eq(epics.requestId, brief.id)).orderBy(asc(epics.position)).limit(1);
    if (!epic) return 0;
    const made = await tx
      .insert(requests)
      .values({ ...inherited, body: brief.body, source: "epic", epicId: epic.id })
      .onConflictDoNothing({ target: requests.epicId, where: sql`epic_id is not null and requirement_id is null` })
      .returning({ id: requests.id });
    return made.length;
  }
  const rows = await tx
    .select({ requirement: requirements })
    .from(requirements)
    .innerJoin(prds, eq(prds.id, requirements.prdId))
    .where(and(eq(prds.requestId, brief.id), isNotNull(prds.approvedAt), isNull(prds.supersededAt)))
    .orderBy(asc(requirements.position));
  if (!rows.length) return 0;
  const made = await tx
    .insert(requests)
    .values(
      rows.map(({ requirement }) => ({ ...inherited, body: requirement.text, source: "prd", requirementId: requirement.id })),
    )
    .onConflictDoNothing({ target: requests.requirementId })
    .returning({ id: requests.id });
  return made.length;
}

/**
 * Move along the briefs whose stories are being written: start the stories of one that has none yet, and
 * reopen one whose requests have all finished, so the worker checks traceability and publishes. Returns the reopened briefs.
 */
export async function advanceBriefs(db: Db): Promise<string[]> {
  const waiting = await db.select().from(requests).where(and(eq(requests.workflow, "intake"), eq(requests.status, "writing")));
  const ready: string[] = [];
  for (const brief of waiting) {
    const children = await db.select({ status: requests.status }).from(requests).where(eq(requests.parentRequestId, brief.id));
    if (!children.length) {
      await db.transaction((tx) => startStories(tx, brief));
    } else if (children.every((c) => FINISHED.has(c.status))) {
      const moved = await db
        .update(requests)
        .set({ status: "open", updatedAt: new Date() })
        .where(and(eq(requests.id, brief.id), eq(requests.status, "writing")))
        .returning({ id: requests.id });
      ready.push(...moved.map((r) => r.id));
    }
  }
  return ready;
}

/** One thing a brief's stories are written from, with what became of it. */
export interface BriefItem {
  /** The requirement of the approved PRD. Null when the brief has no PRD: then the item is the epic itself. */
  requirement: Requirement | null;
  /** The request made from it, once stories have been started. */
  request: Request | null;
  /** Its approved stories, in order. Empty until the request has finished, and if it was rejected. */
  stories: (StoryDraft & { issue: Story | null })[];
  /** The question about it that is waiting for a person, if any. */
  askId: string | null;
}

export type RequirementStories = BriefItem & { requirement: Requirement };

/** The requests made from a brief, and a way to turn each into a BriefItem. */
async function briefChildren(db: Db, briefId: string) {
  const children = await db.select().from(requests).where(eq(requests.parentRequestId, briefId));
  const ids = children.map((c) => c.id);
  const asks = ids.length
    ? await db.select({ id: decisionRequests.id, requestId: decisionRequests.requestId }).from(decisionRequests).where(and(inArray(decisionRequests.requestId, ids), eq(decisionRequests.status, "open")))
    : [];
  async function item<R extends Requirement | null>(requirement: R, request: Request | null): Promise<BriefItem & { requirement: R }> {
    let found: BriefItem["stories"] = [];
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
    return { requirement, request, stories: found, askId: asks.find((a) => a.requestId === request?.id)?.id ?? null };
  }
  return { children, item };
}

const approvedRequirements = async (db: Db, briefId: string): Promise<Requirement[]> =>
  (
    await db
      .select({ requirement: requirements })
      .from(requirements)
      .innerJoin(prds, eq(prds.id, requirements.prdId))
      .where(and(eq(prds.requestId, briefId), isNotNull(prds.approvedAt), isNull(prds.supersededAt)))
      .orderBy(asc(requirements.position))
  ).map((r) => r.requirement);

/** Each requirement of a brief's approved PRD with what became of it. This is what G2 checks. */
export async function briefStories(db: Db, briefId: string): Promise<RequirementStories[]> {
  const reqs = await approvedRequirements(db, briefId);
  const { children, item } = await briefChildren(db, briefId);
  const out: RequirementStories[] = [];
  for (const requirement of reqs) out.push(await item(requirement, children.find((c) => c.requirementId === requirement.id) ?? null));
  return out;
}

export interface EpicStories {
  epic: Epic;
  /** The issue the epic was published as, if it has been. */
  issue: Story | null;
  /**
   * What its stories are written from. With a PRD: the requirements grouped into it, in the PRD's order.
   * Without one: a single item with no requirement, whose request is the brief's own text.
   */
  items: BriefItem[];
}

/** A brief's epics in order, each with its items and their stories. Empty until the epics are planned. This is what is published. */
export async function briefEpics(db: Db, briefId: string): Promise<EpicStories[]> {
  const rows = await db
    .select({ epic: epics, issue: stories })
    .from(epics)
    .leftJoin(stories, eq(stories.id, epics.storyId))
    .where(eq(epics.requestId, briefId))
    .orderBy(asc(epics.position));
  if (!rows.length) return [];
  const reqs = await approvedRequirements(db, briefId);
  const { children, item } = await briefChildren(db, briefId);
  const out: EpicStories[] = [];
  for (const { epic, issue } of rows) {
    const items: BriefItem[] = [];
    for (const requirement of reqs.filter((r) => r.epicId === epic.id)) {
      items.push(await item(requirement, children.find((c) => c.requirementId === requirement.id) ?? null));
    }
    if (!items.length) items.push(await item(null, children.find((c) => c.epicId === epic.id && c.requirementId === null) ?? null));
    out.push({ epic, issue, items });
  }
  return out;
}

/** What publishing a brief will create, as a person is shown it before they confirm. */
export interface PublishPlan {
  /** Where the issues go. */
  repo: string;
  /** Each epic that has at least one story, with its stories' titles, in the order they are created. */
  epics: { title: string; stories: string[] }[];
  /** Requirements that have no story and are left out. */
  untraced: string[];
  /** Identifies exactly these epics and stories in this place: a confirmation counts only for the plan it was given for. */
  key: string;
}

/** The plan for publishing these epics. An epic none of whose requirements has a story would be a parent of nothing, so it is left out. */
export function publishPlan(epics: EpicStories[], repo: string, untraced: string[]): PublishPlan {
  const withStories = epics.map((e) => ({ epic: e.epic, stories: e.items.flatMap((i) => i.stories) })).filter((e) => e.stories.length);
  const key = createHash("sha256")
    .update(JSON.stringify([repo, withStories.map((e) => [e.epic.id, e.epic.title, e.stories.map((s) => [s.id, s.body])]), [...untraced].sort()]))
    .digest("hex");
  return { repo, epics: withStories.map((e) => ({ title: e.epic.title, stories: e.stories.map(storyTitle) })), untraced, key };
}

/** True when a person confirmed publishing exactly this plan, and a worker has accepted their signed answer. */
export async function publishConfirmed(db: Db, briefId: string, key: string): Promise<boolean> {
  const answers = await db
    .select({ context: decisionRequests.context })
    .from(decisionRequests)
    .where(and(eq(decisionRequests.requestId, briefId), eq(decisionRequests.type, "publish"), eq(decisionRequests.decision, "continue"), isNotNull(decisionRequests.consumedAt)));
  return answers.some((a) => (a.context as { plan?: PublishPlan }).plan?.key === key);
}

/** Marks an issue as one story of one request, so publishing again finds it instead of making another. */
export const storyMarker = (requestId: string, featureIndex: number): string => `<!-- hephaestus:story:${requestId}:${featureIndex} -->`;

/** Marks an issue as one epic, so publishing again finds it instead of making another. */
export const epicMarker = (epicId: string): string => `<!-- hephaestus:epic:${epicId} -->`;

/**
 * Where a story came from: a requirement of a PRD, in an epic once the PRD's epics are planned;
 * or an epic that has no PRD behind it.
 */
export type StorySource = { prdTitle: string; ref: string; epicTitle?: string } | { epicTitle: string };

function cameFrom(source: StorySource): string {
  if (!("ref" in source)) return `for the epic "${source.epicTitle}"`;
  const from = `from requirement ${source.ref} of the PRD "${source.prdTitle}"`;
  return source.epicTitle ? `${from}, in the epic "${source.epicTitle}"` : from;
}

/**
 * An epic as a proposed issue: its summary, the requirements it covers when there is a PRD, and a footer
 * saying where it came from. Its stories are attached to it as sub-issues.
 */
export function epicIssue(epic: Pick<Epic, "id" | "title" | "summary">, source: { prdTitle: string; requirements: Pick<Requirement, "ref" | "text">[] } | null) {
  const marker = epicMarker(epic.id);
  const covers = source?.requirements.length ? `\n\n## Requirements\n${source.requirements.map((r) => `- **${r.ref}** ${r.text}`).join("\n")}` : "";
  const from = source ? `from the PRD "${source.prdTitle}"` : "from a brief";
  const footer = `---\nProposed by Hephaestus ${from}. This is an epic: its stories are its sub-issues. Nothing is built from an epic, only from a story a person approves.`;
  return { title: epic.title.slice(0, 200), body: `${epic.summary.trim()}${covers}\n\n${footer}\n${marker}`, marker };
}

/** A story as a proposed issue: its heading becomes the title, and a footer says where it came from. */
export function storyIssue(story: Pick<StoryDraft, "body" | "feature" | "requestId" | "featureIndex">, source: StorySource) {
  const lines = story.body.trim().split("\n");
  const heading = /^#\s+(.+)$/.exec(lines[0] ?? "")?.[1]?.trim();
  const marker = storyMarker(story.requestId, story.featureIndex);
  const footer = `---\nProposed by Hephaestus ${cameFrom(source)}. Nothing is built from it until a person approves it.`;
  return {
    title: (heading ?? story.feature).slice(0, 200),
    body: `${(heading ? lines.slice(1) : lines).join("\n").trim()}\n\n${footer}\n${marker}`,
    marker,
  };
}

/** A story that passed review and whose request has finished, with where it came from and what became of it. */
export interface FinishedStory {
  story: StoryDraft;
  /** The request it was written from: one requirement of a PRD, or something a person asked for directly. */
  request: Request;
  /** Set when the request was one requirement of a brief's approved PRD. */
  source: { briefId: string; prdTitle: string; ref: string } | null;
  /** The epic it belongs to, once the brief's epics are planned. */
  epic: { id: string; title: string; briefId: string } | null;
  /** The issue it was published as, if it has been. */
  issue: Story | null;
  /** The person who approved it, when that was not the reviewer. */
  approvedBy: string | null;
}

const isId = (id: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);

/**
 * Finished stories, newest first; or the one with this id. Only the run that finished counts:
 * earlier runs of a request hold drafts it replaced or copied.
 */
async function finished(db: Db, opts: { id?: string; limit: number; projectId?: string }): Promise<FinishedStory[]> {
  const brief = alias(requests, "brief");
  const rows = await db
    .select({ story: storyDrafts, request: requests, issue: stories, ref: requirements.ref, briefId: brief.id, prd: prds.content, approvedBy: users.login, epic: epics })
    .from(storyDrafts)
    .innerJoin(requests, eq(requests.id, storyDrafts.requestId))
    .innerJoin(workflowRuns, eq(workflowRuns.id, storyDrafts.workflowRunId))
    .leftJoin(stories, eq(stories.id, storyDrafts.storyId))
    .leftJoin(requirements, eq(requirements.id, requests.requirementId))
    .leftJoin(brief, eq(brief.id, requests.parentRequestId))
    .leftJoin(prds, eq(prds.id, requirements.prdId))
    // Through its requirement when there is a PRD; directly when the request is the epic's own.
    .leftJoin(epics, sql`${epics.id} = coalesce(${requirements.epicId}, ${requests.epicId})`)
    .leftJoin(users, eq(users.id, storyDrafts.approvedByUserId))
    .where(
      and(
        isNotNull(storyDrafts.approvedAt),
        eq(requests.status, "stories_ready"),
        eq(workflowRuns.status, "succeeded"),
        opts.id ? eq(storyDrafts.id, opts.id) : undefined,
        opts.projectId ? eq(requests.projectId, opts.projectId) : undefined,
      ),
    )
    .orderBy(desc(storyDrafts.approvedAt), asc(storyDrafts.featureIndex))
    .limit(opts.limit);
  return rows.map((r) => ({
    story: r.story,
    request: r.request,
    source: r.briefId && r.ref && r.prd ? { briefId: r.briefId, prdTitle: r.prd.title, ref: r.ref } : null,
    epic: r.epic ? { id: r.epic.id, title: r.epic.title, briefId: r.epic.requestId } : null,
    issue: r.issue,
    approvedBy: r.approvedBy,
  }));
}

/** Finished stories, newest first: of one project, or of all of them. */
export const finishedStories = (db: Db, limit = 200, projectId?: string): Promise<FinishedStory[]> => finished(db, { limit, projectId });

export async function finishedStory(db: Db, id: string): Promise<FinishedStory | null> {
  return isId(id) ? ((await finished(db, { id, limit: 1 }))[0] ?? null) : null;
}

/** A story's title: its first heading, or the feature it was written for. */
export const storyTitle = (story: Pick<StoryDraft, "body" | "feature">): string => /^#\s+(.+)$/m.exec(story.body)?.[1]?.trim() ?? story.feature;
