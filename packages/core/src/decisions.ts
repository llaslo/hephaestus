import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { and, desc, eq, inArray, isNull, ne } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "./db/client.js";
import { BRIEF_PATHS, decisionRequests, prds, requests, requirements, storyDrafts, users, workflowRuns, type DecisionRequest, type User } from "./db/schema.js";
import { prdGate } from "./gates/prd.js";
import { findSecrets, REDACTED } from "./gates/secrets.js";
import { storyGate } from "./gates/story.js";
import { isAllowed, type AllowList } from "./auth.js";
import { briefTitles, canonicalJson, latestPrd, prdHash, type Answer } from "./prds.js";
import { MAX_QUESTIONS, PrdSchema } from "./schemas.js";

/** Stops caused by the factory rather than by what the request says. "Continue" fits only these. */
export const OPERATIONAL_STOPS: ReadonlySet<string> = new Set(["runtime_failure", "budget", "internal_error", "escalation_cap"]);

export const MAX_FEATURES = 20;

const text = z.string().trim().min(1);

/**
 * What a person decided. "proceed" replaces the plan: these features, with any stories given used as written.
 * "answer" replies to the Intake Analyst's questions, in their order; an empty answer means "I do not know".
 * "approve_prd" approves exactly the PRD it carries, which may be the agents' draft or the person's edit of it.
 * "choose_path" says whether a brief gets a PRD first or is one epic, whatever the agent suggested.
 */
export const DecisionPayloadSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("reject"), note: z.string().trim().max(2000).default("") }),
  z.object({ action: z.literal("continue") }),
  z.object({
    action: z.literal("proceed"),
    role: text.max(200),
    features: z.array(z.object({ feature: text.max(4000), story: z.string().trim().max(20_000).nullable() })).min(1).max(MAX_FEATURES),
  }),
  z.object({ action: z.literal("answer"), answers: z.array(z.string().trim().max(2000)).min(1).max(MAX_QUESTIONS) }),
  z.object({ action: z.literal("approve_prd"), prd: PrdSchema }),
  z.object({ action: z.literal("choose_path"), path: z.enum(BRIEF_PATHS) }),
]);
export type DecisionPayload = z.infer<typeof DecisionPayloadSchema>;

export class DecisionError extends Error {
  override readonly name = "DecisionError";
}

/** Everything wrong with a decision, worded for the person who wrote it. Empty when it can be applied. */
export function decisionProblems(ask: Pick<DecisionRequest, "type" | "options" | "context">, raw: unknown): string[] {
  const parsed = DecisionPayloadSchema.safeParse(raw);
  if (!parsed.success) return parsed.error.issues.map((i) => `${i.path.join(".") || "decision"}: ${i.message}`);
  const p = parsed.data;
  if (p.action === "continue" && !ask.options.some((o) => o.key === "continue")) return ["Continuing would stop at the same question. Rewrite the request instead, or reject it."];
  // Each question lists the answers it can take: a PRD cannot be approved in reply to anything but a PRD.
  if (!ask.options.some((o) => o.key === p.action)) return ["That answer does not fit this question. Reload the page and try again."];
  if (p.action === "reject" || p.action === "continue" || p.action === "choose_path") return [];
  const problems: string[] = [];
  const texts =
    p.action === "proceed"
      ? [p.role, ...p.features.flatMap((f) => [f.feature, f.story ?? ""])]
      : p.action === "answer"
        ? p.answers
        : [p.prd.title, p.prd.problem, ...p.prd.users, ...p.prd.requirements.map((r) => r.text), ...p.prd.out_of_scope, ...p.prd.open_questions];
  if (texts.some((t) => t.includes(REDACTED))) problems.push(`Replace every ${REDACTED} with real text, or remove it.`);
  // Agents will read this, and it is stored: nothing here may hold a credential.
  if (texts.some((t) => findSecrets(t).length)) problems.push("Remove the credentials or email addresses; agents must never see them.");
  if (p.action === "proceed") {
    p.features.forEach((f, i) => {
      if (f.story === null || f.story === "") return;
      const gate = storyGate(f.story, { role: p.role });
      if (!gate.passed) problems.push(`Story ${i + 1}: ${gate.findings.join("; ")}`);
    });
  } else if (p.action === "answer") {
    const asked = askedQuestions(ask);
    if (p.answers.length !== asked.length) problems.push(`Give one answer for each of the ${asked.length} questions; leave an answer empty if you do not know.`);
    if (!p.answers.some(Boolean)) problems.push("Answer at least one question, or reject the brief.");
  } else {
    // The same code checks (G1) an agent's draft must pass.
    problems.push(...prdGate(p.prd).findings.map((f) => `${f[0]!.toUpperCase()}${f.slice(1)}.`));
  }
  return problems;
}

/** The Intake Analyst's questions that a "clarify" decision answers. */
export const askedQuestions = (ask: Pick<DecisionRequest, "context">): string[] => (ask.context as { questions?: string[] }).questions ?? [];

/** IDs arrive from URLs and forms; PostgreSQL throws on one that is not a UUID. */
const isId = (id: string) => z.uuid().safeParse(id).success;

function sign(key: string, decisionId: string, userId: string, payload: unknown): string {
  const digest = createHash("sha256").update(canonicalJson(payload)).digest("hex");
  return createHmac("sha256", key).update(`${decisionId}\n${userId}\n${digest}`).digest("hex");
}

function verify(key: string, d: DecisionRequest): boolean {
  if (!d.signature || !d.decidedByUserId) return false;
  const want = Buffer.from(sign(key, d.id, d.decidedByUserId, d.payload), "hex");
  const got = Buffer.from(d.signature, "hex");
  return got.length === want.length && timingSafeEqual(got, want);
}

/**
 * Record a person's answer to an open question. Refuses a second answer, one from someone not on
 * the allow-list, and one that could not be applied. A rejection ends the request at once; anything
 * else is applied by the worker, which checks the signature first.
 */
export async function decide(
  db: Db,
  args: { decisionId: string; user: User; payload: unknown; key: string | undefined; allowed: AllowList },
): Promise<DecisionPayload> {
  const { user, key } = args;
  if (!key) throw new DecisionError("Decisions are switched off: HEPH_APPROVAL_KEY is not set.");
  if (!isAllowed(args.allowed, user.githubId)) throw new DecisionError(`${user.login} may not make decisions.`);
  if (!isId(args.decisionId)) throw new DecisionError("No such question.");
  return db.transaction(async (tx) => {
    const [ask] = await tx.select().from(decisionRequests).where(eq(decisionRequests.id, args.decisionId)).for("update");
    if (!ask?.requestId) throw new DecisionError("No such question.");
    if (ask.status !== "open") throw new DecisionError("This question has already been answered.");
    const problems = decisionProblems(ask, args.payload);
    if (problems.length) throw new DecisionError(problems.join("\n"));
    const payload = DecisionPayloadSchema.parse(args.payload);
    const now = new Date();
    await tx
      .update(decisionRequests)
      .set({
        status: "decided",
        decision: payload.action,
        payload,
        signature: sign(key, ask.id, user.id, payload),
        decidedBy: user.login,
        decidedByUserId: user.id,
        decidedAt: now,
        ...(payload.action === "reject" ? { consumedAt: now } : {}),
      })
      .where(eq(decisionRequests.id, ask.id));
    await tx
      .update(requests)
      .set({ status: payload.action === "reject" ? "rejected" : "open", updatedAt: now })
      .where(and(eq(requests.id, ask.requestId), eq(requests.status, "needs_human")));
    return payload;
  });
}

/**
 * Turn a request's decided, unused answer into a queued run the worker can claim. Applied once:
 * the answer is marked used in the same transaction. An answer is refused, and the question asked
 * again, if its signature or content is not valid or its author has since left the allow-list.
 */
export async function applyDecision(db: Db, requestId: string, key: string | undefined, allowed: AllowList): Promise<"applied" | "none" | "refused"> {
  return db.transaction(async (tx) => {
    const [ask] = await tx
      .select()
      .from(decisionRequests)
      .where(and(eq(decisionRequests.requestId, requestId), eq(decisionRequests.status, "decided"), isNull(decisionRequests.consumedAt)))
      .orderBy(desc(decisionRequests.decidedAt))
      .limit(1)
      .for("update");
    if (!ask) return "none";
    const payload = DecisionPayloadSchema.safeParse(ask.payload);
    const [author] = ask.decidedByUserId ? await tx.select().from(users).where(eq(users.id, ask.decidedByUserId)) : [];
    const valid = key && verify(key, ask) && payload.success && !decisionProblems(ask, ask.payload).length;
    if (!valid || !author || !isAllowed(allowed, author.githubId)) {
      // Possibly altered since it was signed, or no longer its author's to make: never act on it. Ask again instead.
      await tx.update(decisionRequests).set({ status: "withdrawn", consumedAt: new Date(), decision: valid ? "refused: no longer on the allow-list" : "refused: signature or content invalid" }).where(eq(decisionRequests.id, ask.id));
      const { id: _id, status: _s, decision: _d, decidedBy: _b, decidedByUserId: _u, payload: _p, signature: _g, decidedAt: _a, consumedAt: _c, createdAt: _t, ...question } = ask;
      await tx.insert(decisionRequests).values({ ...question, status: "open" });
      await tx.update(requests).set({ status: "needs_human", updatedAt: new Date() }).where(eq(requests.id, requestId));
      // Returned, not thrown: throwing would undo the lines above.
      return "refused";
    }
    if (!ask.workflowRunId) throw new DecisionError(`decision ${ask.id} has no run to continue`);
    const [old] = await tx.select().from(workflowRuns).where(eq(workflowRuns.id, ask.workflowRunId));
    if (!old) throw new DecisionError(`decision ${ask.id} has no run to continue`);
    const p = payload.data;
    if (p.action === "reject") return "none";

    // The name comes from the account the signature covers, not from the unsigned `decidedBy` column.
    const decidedBy = { userId: author.id, login: author.login };
    const now = new Date();

    if (p.action === "approve_prd") {
      // The agents' draft, if it was approved as it stood; otherwise the person's edit becomes a new version.
      const draft = await latestPrd(tx, requestId);
      const contentSha256 = prdHash(p.prd);
      const approval = { approvedAt: now, approvedByUserId: decidedBy.userId, approvalDecisionId: ask.id };
      const [approved] =
        draft?.contentSha256 === contentSha256
          ? await tx.update(prds).set(approval).where(eq(prds.id, draft.id)).returning({ id: prds.id })
          : await tx
              .insert(prds)
              .values({ requestId, workflowRunId: old.id, version: (draft?.version ?? 0) + 1, content: p.prd, contentSha256, ...approval })
              .returning({ id: prds.id });
      await tx.insert(requirements).values(p.prd.requirements.map((r, position) => ({ prdId: approved!.id, ref: r.id, position, text: r.text })));
      // A fresh run plans the epics and then starts the stories. The brief stays open for it.
      await tx.insert(workflowRuns).values({ requestId, workflow: old.workflow, stage: "epics", status: "queued", checkpoint: { decisionId: ask.id, decidedBy } });
      await tx.update(decisionRequests).set({ consumedAt: now }).where(eq(decisionRequests.id, ask.id));
      return "applied";
    }

    if (p.action === "choose_path") {
      // The brief's own text is all the chosen path starts from, so the fresh run carries nothing over.
      await tx.update(requests).set({ path: p.path, updatedAt: now }).where(eq(requests.id, requestId));
      await tx.insert(workflowRuns).values({ requestId, workflow: old.workflow, stage: "intake", status: "queued", checkpoint: { decisionId: ask.id, decidedBy } });
      await tx.update(decisionRequests).set({ consumedAt: now }).where(eq(decisionRequests.id, ask.id));
      return "applied";
    }

    // A fresh run, so attempts and the run budget start again. Earlier work is carried over.
    const checkpoint =
      p.action === "continue"
        ? { ...old.checkpoint, errors: 0, decisionId: ask.id }
        : p.action === "answer"
          ? {
              decisionId: ask.id,
              decidedBy,
              answers: askedQuestions(ask).map((question, i): Answer => ({ question, answer: p.answers[i] ?? "" })),
            }
          : {
            decisionId: ask.id,
            decidedBy,
            triage: {
              decision: p.features.length > 1 ? "split" : "ready",
              role: p.role,
              features: p.features.map((f) => f.feature),
              reason: `Decided by ${decidedBy.login}.`,
              operationId: null,
            },
          };
    const stage = p.action === "continue" ? old.stage : p.action === "answer" ? "intake" : "stories";
    const [run] = await tx.insert(workflowRuns).values({ requestId, workflow: old.workflow, stage, status: "queued", checkpoint }).returning();

    // An answer has nothing to carry over: the analyst had only asked.
    if (p.action === "continue") {
      const drafts = await tx.select().from(storyDrafts).where(eq(storyDrafts.workflowRunId, old.id));
      if (drafts.length) await tx.insert(storyDrafts).values(drafts.map(({ id: _id, createdAt: _c, ...d }) => ({ ...d, workflowRunId: run!.id })));
    } else if (p.action === "proceed") {
      const written = p.features.flatMap((f, featureIndex) => (f.story ? [{ ...f, featureIndex, story: f.story }] : []));
      if (written.length) {
        await tx.insert(storyDrafts).values(
          written.map((f) => ({
            requestId, workflowRunId: run!.id, featureIndex: f.featureIndex, round: 1, role: p.role, feature: f.feature,
            body: f.story, approvedAt: now, approvedByUserId: decidedBy.userId,
          })),
        );
      }
    }
    await tx.update(decisionRequests).set({ consumedAt: now }).where(eq(decisionRequests.id, ask.id));
    return "applied";
  });
}

/** Lines of approved agent stories that still say TBD: details nobody has decided. */
export function openQuestions(stories: { featureIndex: number; body: string }[]): string[] {
  return stories.flatMap(({ featureIndex, body }) =>
    body.split("\n").filter((l) => /\bTBD\b/.test(l)).map((l) => `Story ${featureIndex + 1}: ${l.trim()}`),
  );
}

/** Everything the inbox shows for one question. */
export async function decisionView(db: Db, decisionId: string) {
  if (!isId(decisionId)) return null;
  const [ask] = await db.select().from(decisionRequests).where(eq(decisionRequests.id, decisionId));
  if (!ask?.requestId) return null;
  const [request] = await db.select().from(requests).where(eq(requests.id, ask.requestId));
  const [run] = ask.workflowRunId ? await db.select().from(workflowRuns).where(eq(workflowRuns.id, ask.workflowRunId)) : [];
  const drafts = run
    ? await db.select().from(storyDrafts).where(eq(storyDrafts.workflowRunId, run.id)).orderBy(storyDrafts.featureIndex, storyDrafts.round)
    : [];
  const latest = new Map(drafts.map((d) => [d.featureIndex, d]));
  const triage = (run?.checkpoint as { triage?: { decision?: string; role?: string; features?: string[] } } | undefined)?.triage;
  const features = triage?.decision === "needs-human" ? [] : (triage?.features ?? []);
  return {
    ask,
    request: request!,
    /** For a question about a brief: the PRD as it stands, and what the analyst asked. */
    prd: request!.workflow === "intake" ? ((await latestPrd(db, request!.id)) ?? null) : null,
    questions: askedQuestions(ask),
    /** For a question about one requirement's request: the brief it belongs to. */
    briefId: request!.workflow === "intake" ? request!.id : request!.parentRequestId,
    role: triage?.decision === "needs-human" ? "" : (triage?.role ?? ""),
    features: features.map((feature, i) => ({ feature, draft: latest.get(i) ?? null })),
    findings: ((ask.context as { lastFindings?: string[] }).lastFindings ?? []) as string[],
  };
}

/**
 * Every open question, and the latest `limit` that are no longer open, newest first. An open question is
 * never left out, however old it is and however many were answered since: it is what is waiting on a person.
 * Each comes with the request it is about and the brief that request belongs to: the request itself when it
 * is a brief, its parent when it was made from one, and null for a plain request.
 */
export async function decisionInbox(db: Db, limit = 100) {
  const pick = (open: boolean) =>
    db
      .select({ ask: decisionRequests, request: requests })
      .from(decisionRequests)
      .innerJoin(requests, eq(requests.id, decisionRequests.requestId))
      .where(open ? eq(decisionRequests.status, "open") : ne(decisionRequests.status, "open"))
      .orderBy(desc(decisionRequests.createdAt));
  const rows = [...(await pick(true)), ...(await pick(false).limit(limit))].sort((a, b) => b.ask.createdAt.getTime() - a.ask.createdAt.getTime());
  const briefIds = [...new Set(rows.flatMap(({ request }) => (request.workflow === "intake" ? [request.id] : request.parentRequestId ? [request.parentRequestId] : [])))];
  const briefs = briefIds.length ? await db.select().from(requests).where(inArray(requests.id, briefIds)) : [];
  const titles = await briefTitles(db, briefs);
  const byId = new Map(briefs.map((b) => [b.id, { id: b.id, title: titles.get(b.id) ?? null, body: b.body }]));
  return rows.map((row) => ({ ...row, brief: byId.get(row.request.workflow === "intake" ? row.request.id : (row.request.parentRequestId ?? "")) ?? null }));
}
