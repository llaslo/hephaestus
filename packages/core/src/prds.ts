import { createHash } from "node:crypto";
import { and, desc, eq, inArray, isNotNull, isNull, or } from "drizzle-orm";
import type { Db } from "./db/client.js";
import { decisionRequests, epics as epicsTable, operations, prds, requests, users, workflowRuns, type PrdVersion, type Request } from "./db/schema.js";
import { briefEpics, briefStories } from "./delivery.js";
import type { Prd } from "./schemas.js";

/** JSON with sorted keys, so equal values always give equal text. */
export const canonicalJson = (v: unknown): string =>
  Array.isArray(v)
    ? `[${v.map(canonicalJson).join(",")}]`
    : v && typeof v === "object"
      ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson((v as Record<string, unknown>)[k])}`).join(",")}}`
      : JSON.stringify(v);

/** Identifies the exact content of a PRD. */
export const prdHash = (prd: Prd): string => createHash("sha256").update(canonicalJson(prd)).digest("hex");

/** A clarifying question and what the requester said. An empty answer means they did not know. */
export interface Answer {
  question: string;
  answer: string;
}

/** Questions and answers as the Intake Analyst and the Requirements Auditor were evaluated on them. */
export const renderAnswers = (answers: Answer[]): string => answers.map((a) => `Q: ${a.question}\nA: ${a.answer || "(no answer)"}`).join("\n");

/** The newest version of a request's PRD, or undefined before the first draft. */
export async function latestPrd(db: Pick<Db, "select">, requestId: string): Promise<PrdVersion | undefined> {
  const [row] = await db.select().from(prds).where(eq(prds.requestId, requestId)).orderBy(desc(prds.version)).limit(1);
  return row;
}

/** The PRD in force: approved, and not replaced by a later approved version. Undefined until one is approved. */
export async function currentPrd(db: Pick<Db, "select">, requestId: string): Promise<PrdVersion | undefined> {
  const [row] = await db.select().from(prds).where(and(eq(prds.requestId, requestId), isNotNull(prds.approvedAt), isNull(prds.supersededAt))).limit(1);
  return row;
}

const isId = (id: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);

/** Everything the web app shows for one brief. */
export async function briefView(db: Db, requestId: string) {
  if (!isId(requestId)) return null;
  const [request] = await db.select().from(requests).where(and(eq(requests.id, requestId), eq(requests.workflow, "intake")));
  if (!request) return null;
  const prd = await latestPrd(db, requestId);
  const [approver] = prd?.approvedByUserId ? await db.select().from(users).where(eq(users.id, prd.approvedByUserId)) : [];
  const [ask] = await db
    .select()
    .from(decisionRequests)
    .where(and(eq(decisionRequests.requestId, requestId), eq(decisionRequests.status, "open")))
    .orderBy(desc(decisionRequests.createdAt))
    .limit(1);
  const [approval] = await db
    .select({ id: decisionRequests.id })
    .from(decisionRequests)
    .where(and(eq(decisionRequests.requestId, requestId), eq(decisionRequests.decision, "approve_prd"), isNull(decisionRequests.consumedAt)));
  const [run] = await db.select().from(workflowRuns).where(eq(workflowRuns.requestId, requestId)).orderBy(desc(workflowRuns.startedAt)).limit(1);
  const stories = await briefStories(db, requestId);
  const epics = await briefEpics(db, requestId);
  // Every request made from the brief: one per requirement, or the epic's own when there is no PRD.
  const children = new Set([...stories, ...epics.flatMap((e) => e.items)].flatMap((i) => (i.request ? [i.request.id] : [])));
  const refs = [requestId, ...children].map((id) => `request:${id}`);
  const ops = await db.select({ costUsd: operations.costUsd }).from(operations).where(inArray(operations.storyRef, refs));
  return {
    request,
    prd: prd ?? null,
    /** A PRD is in force: approved, with stories written from it. The newest version can be a change to it that still waits for approval. */
    inForce: (await currentPrd(db, requestId)) !== undefined,
    approver: approver ?? null,
    /** Each requirement of the approved PRD, with its story request and stories. Empty until approval. */
    requirements: stories,
    /**
     * The epics, each with its items and their stories. Empty until they are planned. With a PRD: the epics its
     * requirements were grouped into. Without one: the brief's single epic, whose one item is the brief's own request.
     */
    epics,
    /** The question waiting for a person, if there is one. */
    ask: ask ?? null,
    /** A person has approved the PRD, and the worker has not recorded it yet. */
    approvalPending: approval !== undefined,
    answers: ((run?.checkpoint as { answers?: Answer[] } | undefined)?.answers ?? []) as Answer[],
    costUsd: ops.reduce((sum, o) => sum + Number(o.costUsd), 0),
  };
}

/** Briefs, newest first, each with a title once it has one: its newest PRD's, or its epic's when it has no PRD. */
/** What each brief is called: its epic's title on the epic path, its latest PRD's title otherwise. Briefs with neither yet are left out. */
export async function briefTitles(db: Db, rows: Pick<Request, "id" | "path">[]): Promise<Map<string, string>> {
  if (!rows.length) return new Map();
  const versions = await db
    .select({ requestId: prds.requestId, version: prds.version, title: prds.content })
    .from(prds)
    .where(inArray(prds.requestId, rows.map((r) => r.id)))
    .orderBy(prds.version);
  const named = await db
    .select({ requestId: epicsTable.requestId, title: epicsTable.title })
    .from(epicsTable)
    .where(and(inArray(epicsTable.requestId, rows.filter((r) => r.path === "epic").map((r) => r.id)), eq(epicsTable.position, 0)));
  return new Map([...named.map((e) => [e.requestId, e.title] as const), ...versions.map((v) => [v.requestId, v.title.title] as const)]);
}

/** Every brief, or every brief of one project, newest first, with its title and how many questions about it, or about a request made from it, wait for a person. */
export async function briefList(db: Db, limit = 100, projectId?: string) {
  const rows = await db
    .select()
    .from(requests)
    .where(and(eq(requests.workflow, "intake"), projectId ? eq(requests.projectId, projectId) : undefined))
    .orderBy(desc(requests.createdAt))
    .limit(limit);
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const asks = await db
    .select({ id: requests.id, parent: requests.parentRequestId })
    .from(decisionRequests)
    .innerJoin(requests, eq(requests.id, decisionRequests.requestId))
    .where(and(eq(decisionRequests.status, "open"), or(inArray(requests.id, ids), inArray(requests.parentRequestId, ids))));
  const waiting = new Map<string, number>();
  for (const a of asks) waiting.set(a.parent ?? a.id, (waiting.get(a.parent ?? a.id) ?? 0) + 1);
  const titles = await briefTitles(db, rows);
  return rows.map((request) => ({ request, title: titles.get(request.id) ?? null, waiting: waiting.get(request.id) ?? 0 }));
}
