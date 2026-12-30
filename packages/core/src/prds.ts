import { createHash } from "node:crypto";
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import type { Db } from "./db/client.js";
import { decisionRequests, operations, prds, requests, users, workflowRuns, type PrdVersion } from "./db/schema.js";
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
  const refs = [requestId, ...stories.flatMap((s) => (s.request ? [s.request.id] : []))].map((id) => `request:${id}`);
  const ops = await db.select({ costUsd: operations.costUsd }).from(operations).where(inArray(operations.storyRef, refs));
  return {
    request,
    prd: prd ?? null,
    approver: approver ?? null,
    /** Each requirement of the approved PRD, with its story request and stories. Empty until approval. */
    requirements: stories,
    /** The epics the requirements were grouped into, each with its requirements and their stories. Empty until they are planned. */
    epics: await briefEpics(db, requestId),
    /** The question waiting for a person, if there is one. */
    ask: ask ?? null,
    /** A person has approved the PRD, and the worker has not recorded it yet. */
    approvalPending: approval !== undefined,
    answers: ((run?.checkpoint as { answers?: Answer[] } | undefined)?.answers ?? []) as Answer[],
    costUsd: ops.reduce((sum, o) => sum + Number(o.costUsd), 0),
  };
}

/** Briefs, newest first, each with the title of its newest PRD once it has one. */
export async function briefList(db: Db, limit = 100) {
  const rows = await db.select().from(requests).where(eq(requests.workflow, "intake")).orderBy(desc(requests.createdAt)).limit(limit);
  if (!rows.length) return [];
  const versions = await db
    .select({ requestId: prds.requestId, version: prds.version, title: prds.content })
    .from(prds)
    .where(inArray(prds.requestId, rows.map((r) => r.id)))
    .orderBy(prds.version);
  const titles = new Map(versions.map((v) => [v.requestId, v.title.title]));
  return rows.map((request) => ({ request, title: titles.get(request.id) ?? null }));
}
