import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { and, asc, desc, eq, inArray, isNull, ne } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "./db/client.js";
import { BRIEF_PATHS, decisionRequests, prds, requests, requirements, storyDrafts, users, workflowRuns, type DecisionRequest, type PrdVersion, type Request, type Requirement, type User } from "./db/schema.js";
import { prdGate } from "./gates/prd.js";
import { findSecrets, REDACTED } from "./gates/secrets.js";
import { storyGate } from "./gates/story.js";
import { isAllowed, type AllowList } from "./auth.js";
import { briefTitles, canonicalJson, currentPrd, latestPrd, prdHash, type Answer } from "./prds.js";
import { MAX_REQUEST_CHARS } from "./requests.js";
import { reword } from "./rewording.js";
import { ExplanationSchema, MAX_PROBLEMS, MAX_QUESTIONS, PrdSchema, type Explanation, type Prd } from "./schemas.js";

/** Stops caused by the factory rather than by what the request says. "Continue" fits only these. */
export const OPERATIONAL_STOPS: ReadonlySet<string> = new Set(["runtime_failure", "budget", "internal_error", "escalation_cap"]);

export const MAX_FEATURES = 20;

const text = z.string().trim().min(1);

/**
 * What a person decided. "proceed" replaces the plan: these features, with any stories given used as written.
 * "answer" replies to the Intake Analyst's questions, in their order; an empty answer means "I do not know".
 * "approve_prd" approves exactly the PRD it carries, which may be the agents' draft or the person's edit of it.
 * "choose_path" says whether a brief gets a PRD first or is one epic, whatever the agent suggested.
 * "reword" puts the person's own words in place of the ones that stopped the work: one new wording for each
 * problem they chose to fix, by its position in the explanation shown with the question.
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
  z.object({
    action: z.literal("reword"),
    replacements: z.array(z.object({ problem: z.number().int().min(0).max(MAX_PROBLEMS - 1), text: text.max(1000) })).min(1).max(MAX_PROBLEMS),
  }),
]);
export type DecisionPayload = z.infer<typeof DecisionPayloadSchema>;

export class DecisionError extends Error {
  override readonly name = "DecisionError";
}

/** An explanation of a stop, with the text its quotes were taken from: a page highlights them in exactly that text. */
export interface Explained extends Explanation {
  text: string;
}

const ExplainedSchema = ExplanationSchema.extend({ text: z.string() });

/** The explanation stored with a question, if there is one a page can show. */
export function explanationOf(ask: Pick<DecisionRequest, "context">): Explained | null {
  const parsed = ExplainedSchema.safeParse((ask.context as { explanation?: unknown }).explanation);
  return parsed.success ? parsed.data : null;
}

/** The text a "reword" answer makes, or what is wrong with the answer. */
function reworded(ask: Pick<DecisionRequest, "context">, replacements: { problem: number; text: string }[]): { text: string } | { problems: string[] } {
  const explained = explanationOf(ask);
  if (!explained) return { problems: ["That answer does not fit this question. Reload the page and try again."] };
  const result = reword(explained.text, explained.problems.map((p) => p.quote), replacements);
  if ("problems" in result) return result;
  if (result.text === explained.text.trim()) return { problems: ["Nothing would change. Put your own wording in place of at least one of the marked problems."] };
  if (result.text.length > MAX_REQUEST_CHARS) return { problems: [`The reworded text would be longer than ${MAX_REQUEST_CHARS} characters.`] };
  return result;
}

/** A question about a PRD that changed because a person reworded one of its requirements. */
export const PRD_CHANGE = "prd_change";
const PRD_CHANGE_QUESTION = "A requirement was reworded, so the PRD has changed. Do you approve the changed PRD?";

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
        : p.action === "reword"
          ? p.replacements.map((r) => r.text)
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
  } else if (p.action === "reword") {
    const result = reworded(ask, p.replacements);
    if ("problems" in result) problems.push(...result.problems);
  } else {
    // The same code checks (G1) an agent's draft must pass.
    problems.push(...prdGate(p.prd).findings.map((f) => `${f[0]!.toUpperCase()}${f.slice(1)}.`));
  }
  return problems;
}

/** The Intake Analyst's questions that a "clarify" decision answers. */
export const askedQuestions = (ask: Pick<DecisionRequest, "context">): string[] => (ask.context as { questions?: string[] }).questions ?? [];

type Tx = Pick<Db, "select" | "insert" | "update">;

/**
 * What rewording a request means for a PRD. A request made from a requirement of the PRD in force cannot
 * simply change: the PRD says what was approved. So its new text makes a new version of the PRD, which is
 * approved again. Null for any other request, whose own text is all there is to change.
 */
async function requirementChange(tx: Tx, request: Request, newText: string, lock = false) {
  if (!request.requirementId || !request.parentRequestId) return null;
  const [requirement] = await tx.select().from(requirements).where(eq(requirements.id, request.requirementId));
  const found = tx.select().from(requests).where(eq(requests.id, request.parentRequestId));
  // Locked while it is applied: two requirements reworded at once must not both build on the same version.
  const [brief] = lock ? await found.for("update") : await found;
  if (!requirement || !brief || (brief.status !== "writing" && brief.status !== "needs_human")) return null;
  const current = await currentPrd(tx, brief.id);
  // The newest version: the one in force, or a change to it that is still waiting for approval.
  const latest = await latestPrd(tx, brief.id);
  if (!current || !latest || current.id !== requirement.prdId) return null;
  const content: Prd = { ...latest.content, requirements: latest.content.requirements.map((r) => (r.id === requirement.ref ? { ...r, text: newText } : r)) };
  return { brief, requirement, latest, content };
}

/** The requests made from a brief that are written again once its changed PRD is approved. */
const rerunOf = (ask: Pick<DecisionRequest, "context">): string[] => (ask.context as { rerun?: string[] }).rerun ?? [];

/**
 * What an approval of a changed PRD may not do. The stories of the other requirements stand, and each was
 * placed in an epic, so only the reworded requirements may differ from the PRD in force.
 */
async function changeProblems(tx: Tx, ask: Pick<DecisionRequest, "requestId" | "context">, prd: Prd, current: PrdVersion): Promise<string[]> {
  const old = await tx.select().from(requirements).where(eq(requirements.prdId, current.id)).orderBy(asc(requirements.position));
  if (prd.requirements.length !== old.length || prd.requirements.some((r, i) => r.id !== old[i]!.ref)) {
    return ["Stories are already being written from this PRD, so a requirement cannot be added or removed here. Submit a new brief for anything new."];
  }
  const children = await tx.select().from(requests).where(eq(requests.parentRequestId, ask.requestId!));
  const rerun = rerunOf(ask);
  const open = (r: Requirement) => children.some((c) => c.requirementId === r.id && rerun.includes(c.id));
  const editable = old.filter(open).map((r) => r.ref);
  return prd.requirements.flatMap((r, i) =>
    r.text === old[i]!.text || open(old[i]!) ? [] : [`${r.id} cannot be changed here: its stories are already written or being written. Only ${editable.join(", ")} can be changed.`],
  );
}

/** Checks that need the database: what an answer would do to a PRD that stories are already being written from. */
async function contextProblems(tx: Tx, ask: DecisionRequest, p: DecisionPayload): Promise<string[]> {
  if (p.action === "reword") {
    const [request] = await tx.select().from(requests).where(eq(requests.id, ask.requestId!));
    const result = reworded(ask, p.replacements);
    const change = request && "text" in result ? await requirementChange(tx, request, result.text) : null;
    if (!change) return [];
    const prd = PrdSchema.safeParse(change.content);
    if (!prd.success) return [`${change.requirement.ref} would be longer than a requirement may be (1000 characters). Shorten your wording.`];
    return prdGate(prd.data).findings.map((f) => `${f[0]!.toUpperCase()}${f.slice(1)}.`);
  }
  if (p.action === "approve_prd" && ask.type === PRD_CHANGE) {
    const current = await currentPrd(tx, ask.requestId!);
    return current ? changeProblems(tx, ask, p.prd, current) : [];
  }
  return [];
}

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
    const more = await contextProblems(tx, ask, payload);
    if (more.length) throw new DecisionError(more.join("\n"));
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
    // Possibly altered since it was signed, or no longer its author's to make, or no longer possible: never act on it. Ask again instead.
    const refuse = async (why: string) => {
      await tx.update(decisionRequests).set({ status: "withdrawn", consumedAt: new Date(), decision: `refused: ${why}` }).where(eq(decisionRequests.id, ask.id));
      const { id: _id, status: _s, decision: _d, decidedBy: _b, decidedByUserId: _u, payload: _p, signature: _g, decidedAt: _a, consumedAt: _c, createdAt: _t, ...question } = ask;
      await tx.insert(decisionRequests).values({ ...question, status: "open" });
      await tx.update(requests).set({ status: "needs_human", updatedAt: new Date() }).where(eq(requests.id, requestId));
      // Returned, not thrown: throwing would undo the lines above.
      return "refused" as const;
    };
    if (!valid || !author || !isAllowed(allowed, author.githubId)) return refuse(valid ? "no longer on the allow-list" : "signature or content invalid");
    if (!ask.workflowRunId) throw new DecisionError(`decision ${ask.id} has no run to continue`);
    const [old] = await tx.select().from(workflowRuns).where(eq(workflowRuns.id, ask.workflowRunId));
    if (!old) throw new DecisionError(`decision ${ask.id} has no run to continue`);
    const p = payload.data;
    if (p.action === "reject") return "none";

    // The name comes from the account the signature covers, not from the unsigned `decidedBy` column.
    const decidedBy = { userId: author.id, login: author.login };
    const now = new Date();

    if (p.action === "reword") {
      const [request] = await tx.select().from(requests).where(eq(requests.id, requestId)).for("update");
      const result = reworded(ask, p.replacements);
      if (!request || "problems" in result) return refuse("the rewording can no longer be applied");
      const change = await requirementChange(tx, request, result.text, true);
      if (!change) {
        // The request's own text is all there is: it changes, the first wording is kept, and triage reads it afresh,
        // because the story agents were evaluated on a whole request.
        await tx.update(requests).set({ body: result.text, originalBody: request.originalBody ?? request.body, updatedAt: now }).where(eq(requests.id, requestId));
        await tx.insert(workflowRuns).values({ requestId, workflow: old.workflow, stage: "triage", status: "queued", checkpoint: { decisionId: ask.id, decidedBy } });
      } else {
        const { brief, latest, content } = change;
        if (!PrdSchema.safeParse(content).success || !prdGate(content).passed) return refuse("the reworded requirement no longer fits the PRD");
        // A change still waiting for approval is carried into this one: one question covers both.
        const pending = await tx.select().from(decisionRequests).where(and(eq(decisionRequests.requestId, brief.id), eq(decisionRequests.type, PRD_CHANGE), eq(decisionRequests.status, "open")));
        const rerun = [...new Set([...pending.flatMap(rerunOf), request.id])];
        if (pending.length) {
          await tx.update(decisionRequests).set({ status: "withdrawn", consumedAt: now, decision: "replaced: the PRD changed again" }).where(inArray(decisionRequests.id, pending.map((a) => a.id)));
        }
        // No agent works on this: the run only records that the brief stopped, and why.
        const [run] = await tx
          .insert(workflowRuns)
          .values({ requestId: brief.id, workflow: "intake", stage: "audit", status: "blocked", endedAt: now, checkpoint: { decisionId: ask.id, decidedBy } })
          .returning({ id: workflowRuns.id });
        const [version] = await tx
          .insert(prds)
          .values({ requestId: brief.id, workflowRunId: run!.id, version: latest.version + 1, content, contentSha256: prdHash(content), changedByUserId: decidedBy.userId })
          .returning({ id: prds.id, version: prds.version });
        await tx.insert(decisionRequests).values({
          requestId: brief.id,
          workflowRunId: run!.id,
          type: PRD_CHANGE,
          question: PRD_CHANGE_QUESTION,
          context: { lastFindings: [], prdId: version!.id, prdVersion: version!.version, rerun },
          options: [{ key: "approve_prd", label: "Approve the changed PRD" }, { key: "reject", label: "Reject the brief" }],
        });
        // Both wait for the approval: the brief with the question, and the request with nothing to run.
        await tx.update(requests).set({ status: "needs_human", updatedAt: now }).where(inArray(requests.id, [brief.id, request.id]));
      }
      await tx.update(decisionRequests).set({ consumedAt: now }).where(eq(decisionRequests.id, ask.id));
      return "applied";
    }

    if (p.action === "approve_prd") {
      // A PRD already in force means stories are being written from it: this approval is of a change to it.
      const current = await currentPrd(tx, requestId);
      if (current) {
        if ((await changeProblems(tx, ask, p.prd, current)).length) return refuse("the changed PRD adds, removes or changes a requirement it may not");
        await tx.update(prds).set({ supersededAt: now }).where(eq(prds.id, current.id));
      }
      const before = current ? await tx.select().from(requirements).where(eq(requirements.prdId, current.id)) : [];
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
      // A requirement keeps its id, so it keeps its place in the epic it was grouped into.
      const rows = await tx
        .insert(requirements)
        .values(p.prd.requirements.map((r, position) => ({ prdId: approved!.id, ref: r.id, position, text: r.text, epicId: before.find((b) => b.ref === r.id)?.epicId ?? null })))
        .returning();
      if (current) {
        // Each request follows its requirement to the new version. Only the reworded ones are written again:
        // the others keep their stories.
        const children = await tx.select().from(requests).where(eq(requests.parentRequestId, requestId));
        const rerun = rerunOf(ask);
        for (const row of rows) {
          const was = before.find((b) => b.ref === row.ref);
          const child = children.find((c) => c.requirementId === was?.id);
          if (!child) continue;
          const again = rerun.includes(child.id);
          const original = child.originalBody ?? (row.text === child.body ? null : child.body);
          await tx
            .update(requests)
            .set({ requirementId: row.id, ...(again ? { body: row.text, originalBody: original, status: "open" as const, updatedAt: now } : {}) })
            .where(eq(requests.id, child.id));
          if (again) await tx.insert(workflowRuns).values({ requestId: child.id, workflow: "refine", stage: "triage", status: "queued", checkpoint: { decisionId: ask.id, decidedBy } });
        }
        // The epics stand, so there is nothing to plan: the brief goes back to waiting for its stories.
        await tx.update(requests).set({ status: "writing", updatedAt: now }).where(eq(requests.id, requestId));
        await tx.update(decisionRequests).set({ consumedAt: now }).where(eq(decisionRequests.id, ask.id));
        return "applied";
      }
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
  const [requirement] = request!.requirementId ? await db.select().from(requirements).where(eq(requirements.id, request!.requirementId)) : [];
  return {
    ask,
    request: request!,
    /** Which of the person's words stopped the work, why, and better wordings, when the question has that. */
    explanation: explanationOf(ask),
    /** For a question about one requirement's request: the requirement. */
    requirement: requirement ?? null,
    /** For a question about a changed PRD: what changed since the one in force, and which requirements may still be edited. */
    change: ask.type === PRD_CHANGE ? await prdChange(db, ask) : null,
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

/** One requirement as it is in the PRD in force and as the changed PRD has it. */
export interface RequirementChange {
  ref: string;
  before: string;
  after: string;
}

async function prdChange(db: Db, ask: DecisionRequest): Promise<{ changes: RequirementChange[]; editable: string[]; by: string | null } | null> {
  const current = await currentPrd(db, ask.requestId!);
  const prdId = (ask.context as { prdId?: string }).prdId;
  const [changed] = prdId && isId(prdId) ? await db.select().from(prds).where(eq(prds.id, prdId)) : [];
  if (!current || !changed) return null;
  const old = await db.select().from(requirements).where(eq(requirements.prdId, current.id));
  const children = await db.select().from(requests).where(eq(requests.parentRequestId, ask.requestId!));
  const rerun = rerunOf(ask);
  const [by] = changed.changedByUserId ? await db.select().from(users).where(eq(users.id, changed.changedByUserId)) : [];
  return {
    changes: changed.content.requirements.flatMap((r) => {
      const before = current.content.requirements.find((o) => o.id === r.id)?.text ?? "";
      return before === r.text ? [] : [{ ref: r.id, before, after: r.text }];
    }),
    editable: old.filter((o) => children.some((c) => c.requirementId === o.id && rerun.includes(c.id))).map((o) => o.ref),
    by: by?.login ?? null,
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
