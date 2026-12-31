import { and, eq, inArray, isNotNull, or, sql, type SQL } from "drizzle-orm";
import type { Db } from "./db/client.js";
import { budgets, projects, requests, users, type BudgetHold } from "./db/schema.js";
import { committedTodayUsd } from "./ledger.js";

export type BudgetPeriod = BudgetHold["period"];
/** Whose limit it is. A brief's limit also covers the requests made from it. */
export type BudgetSubject = "project" | "user" | "brief";
/** The periods a project's or a person's limit can run over. A brief has one total instead. */
export const BUDGET_PERIODS = ["day", "week", "month"] as const;
export const MAX_LIMIT_USD = 100_000;

/** The limit cannot be saved as it is. The message is for the person who typed it. */
export class BudgetError extends Error {
  override readonly name = "BudgetError";
}

/** When the period holding `now` began, in UTC. Weeks start on Monday. A total has no start. */
export function periodStart(period: BudgetPeriod, now = new Date()): Date | null {
  if (period === "total") return null;
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  if (period === "week") start.setUTCDate(start.getUTCDate() - ((start.getUTCDay() + 6) % 7));
  if (period === "month") start.setUTCDate(1);
  return start;
}

/** When the period holding `now` ends and its limit starts again. */
export function periodEnd(period: BudgetPeriod, now = new Date()): Date | null {
  const start = periodStart(period, now);
  if (!start) return null;
  if (period === "day") start.setUTCDate(start.getUTCDate() + 1);
  if (period === "week") start.setUTCDate(start.getUTCDate() + 7);
  if (period === "month") start.setUTCMonth(start.getUTCMonth() + 1);
  return start;
}

/** What a person typed for a limit: nothing means no limit, otherwise dollars, with or without the sign. */
export function parseLimit(raw: string): number | null {
  const text = raw.trim().replace(/^\$\s*/, "").replace(/,/g, "");
  if (text === "") return null;
  if (!/^\d+(\.\d{1,2})?$/.test(text)) throw new BudgetError(`"${raw.trim()}" is not an amount. Write dollars and cents, for example 25 or 7.50, or leave it empty for no limit.`);
  const amount = Number(text);
  if (amount <= 0) throw new BudgetError("A limit must be more than zero. Leave it empty for no limit.");
  if (amount > MAX_LIMIT_USD) throw new BudgetError(`A limit can be at most $${MAX_LIMIT_USD.toLocaleString("en-US")}.`);
  return amount;
}

const column = { project: budgets.projectId, user: budgets.userId, brief: budgets.requestId } as const;

/**
 * Set, change or remove (with null) a person's own limit for a subject and period. A limit a manager set
 * is another row and is never touched here.
 */
export async function setBudget(
  db: Db,
  target: { subject: BudgetSubject; id: string; period: BudgetPeriod },
  limitUsd: number | null,
  setByUserId: string | null,
): Promise<void> {
  const { subject, id, period } = target;
  if ((subject === "brief") !== (period === "total")) throw new BudgetError(subject === "brief" ? "A brief has one limit for all its work." : "Choose a day, a week or a month.");
  if (limitUsd !== null && (!(limitUsd > 0) || limitUsd > MAX_LIMIT_USD)) throw new BudgetError("A limit must be more than zero.");
  if (subject === "brief") {
    const [brief] = await db.select({ parent: requests.parentRequestId }).from(requests).where(eq(requests.id, id));
    if (!brief || brief.parent) throw new BudgetError("No such brief.");
  }
  await db.transaction(async (tx) => {
    await tx.delete(budgets).where(and(eq(column[subject], id), eq(budgets.period, period), eq(budgets.managed, false)));
    if (limitUsd !== null) {
      await tx.insert(budgets).values({ [subject === "brief" ? "requestId" : `${subject}Id`]: id, period, limitUsd: limitUsd.toFixed(2), setByUserId });
    }
  });
}

/**
 * Spending by the work of a project, a person or a brief since a time. Work belongs to the brief it came
 * from, or to itself when it was submitted alone. `committed` is what a limit is held against: the cost,
 * plus the full allowance of any step still running or whose cost was lost.
 */
async function spending(db: Db, subject: BudgetSubject, id: string, since: Date | null): Promise<{ spentUsd: number; committedUsd: number }> {
  const whose: SQL = subject === "project" ? sql`root.project_id = ${id}` : subject === "user" ? sql`root.submitted_by_user_id = ${id}` : sql`root.id = ${id}`;
  const rows = await db.execute<{ spent: string; committed: string }>(sql`
    select coalesce(sum(o.cost_usd), 0) as spent,
           coalesce(sum(case when o.status = 'running' or o.cost_source = 'unknown'
                             then greatest(coalesce(o.budget_usd, 0), o.cost_usd) else o.cost_usd end), 0) as committed
    from operations o
    join workflow_runs r on r.id = o.workflow_run_id
    join requests q on q.id = r.request_id
    join requests root on root.id = coalesce(q.parent_request_id, q.id)
    where ${whose} ${since ? sql`and o.started_at >= ${since.toISOString()}::timestamptz` : sql``}`);
  return { spentUsd: Number(rows[0]?.spent ?? 0), committedUsd: Number(rows[0]?.committed ?? 0) };
}

/** One limit and how much of it is used in the period that holds `now`. */
export interface LimitState {
  subject: BudgetHold["subject"];
  subjectId: string | null;
  name: string | null;
  period: BudgetPeriod;
  limitUsd: number;
  spentUsd: number;
  committedUsd: number;
  resumesAt: Date | null;
  managed: boolean;
}

/** What a subject has spent in each period, and its limit where one is set. For the pages that show and set limits. */
export async function budgetStates(
  db: Db,
  subject: BudgetSubject,
  id: string,
  now = new Date(),
): Promise<{ period: BudgetPeriod; limitUsd: number | null; spentUsd: number; committedUsd: number; resumesAt: Date | null }[]> {
  const rows = await db.select().from(budgets).where(and(eq(column[subject], id), eq(budgets.managed, false)));
  const periods: BudgetPeriod[] = subject === "brief" ? ["total"] : [...BUDGET_PERIODS];
  return Promise.all(
    periods.map(async (period) => {
      const row = rows.find((r) => r.period === period);
      return { period, limitUsd: row ? Number(row.limitUsd) : null, ...(await spending(db, subject, id, periodStart(period, now))), resumesAt: periodEnd(period, now) };
    }),
  );
}

/**
 * Every limit that applies to a request's next step: the installation's daily ceiling, its project's, those
 * of the person who submitted it, and its brief's.
 */
export async function limitsFor(db: Db, requestId: string, installationDailyUsd: number, now = new Date()): Promise<LimitState[]> {
  const [request] = await db.select({ id: requests.id, parent: requests.parentRequestId }).from(requests).where(eq(requests.id, requestId));
  const installation: LimitState = {
    subject: "installation", subjectId: null, name: null, period: "day", limitUsd: installationDailyUsd,
    spentUsd: 0, committedUsd: await committedTodayUsd(db), resumesAt: periodEnd("day", now), managed: true,
  };
  installation.spentUsd = installation.committedUsd;
  if (!request) return [installation];
  const [root] = await db
    .select({ id: requests.id, projectId: requests.projectId, userId: requests.submittedByUserId, project: projects.name, login: users.login })
    .from(requests)
    .leftJoin(projects, eq(projects.id, requests.projectId))
    .leftJoin(users, eq(users.id, requests.submittedByUserId))
    .where(eq(requests.id, request.parent ?? request.id));
  if (!root) return [installation];
  const rows = await db
    .select()
    .from(budgets)
    .where(or(eq(budgets.requestId, root.id), root.projectId ? eq(budgets.projectId, root.projectId) : undefined, root.userId ? eq(budgets.userId, root.userId) : undefined));
  const states = await Promise.all(
    rows.map(async (row): Promise<LimitState> => {
      const subject: BudgetSubject = row.projectId ? "project" : row.userId ? "user" : "brief";
      const subjectId = (row.projectId ?? row.userId ?? row.requestId)!;
      return {
        subject, subjectId, name: subject === "project" ? root.project : subject === "user" ? root.login : null, period: row.period, limitUsd: Number(row.limitUsd),
        ...(await spending(db, subject, subjectId, periodStart(row.period, now))), resumesAt: periodEnd(row.period, now), managed: row.managed,
      };
    }),
  );
  return [installation, ...states];
}

/**
 * The limit that holds a request's next step back, or null when it may start. The step is assumed to spend
 * its whole allowance. Of the limits it would go over, the one with the least room left is named.
 */
export async function budgetHold(db: Db, requestId: string, nextUsd: number, installationDailyUsd: number, now = new Date()): Promise<BudgetHold | null> {
  const over = (await limitsFor(db, requestId, installationDailyUsd, now))
    .filter((l) => l.committedUsd + nextUsd > l.limitUsd + 1e-9)
    .sort((a, b) => a.limitUsd - a.committedUsd - (b.limitUsd - b.committedUsd));
  const l = over[0];
  if (!l) return null;
  return {
    subject: l.subject, period: l.period, name: l.name, subjectId: l.subjectId, limitUsd: l.limitUsd, committedUsd: l.committedUsd, nextUsd,
    at: now.toISOString(), resumesAt: l.resumesAt?.toISOString() ?? null,
  };
}

/** Keep, or with null clear, the limit that holds a request's work back. */
export async function recordHold(db: Db, requestId: string, hold: BudgetHold | null): Promise<void> {
  await db.update(requests).set({ hold }).where(hold ? eq(requests.id, requestId) : and(eq(requests.id, requestId), isNotNull(requests.hold)));
}

const same = (a: BudgetHold, b: BudgetHold) => a.subject === b.subject && a.period === b.period && a.subjectId === b.subjectId;

/** Work a limit holds back now. A request that has finished or is waiting on a person is not held by anything. */
const HELD_STATUSES = ["open", "writing"] as const;

/** The limits holding back a brief or any request made from it, each once, the latest reading of each. */
export async function briefHolds(db: Db, briefId: string): Promise<BudgetHold[]> {
  const rows = await db
    .select({ hold: requests.hold })
    .from(requests)
    .where(and(or(eq(requests.id, briefId), eq(requests.parentRequestId, briefId)), isNotNull(requests.hold), inArray(requests.status, [...HELD_STATUSES])));
  return distinct(rows.map((r) => r.hold!));
}

function distinct(holds: BudgetHold[]): BudgetHold[] {
  const out: BudgetHold[] = [];
  for (const hold of holds.sort((a, b) => b.at.localeCompare(a.at))) if (!out.some((o) => same(o, hold))) out.push(hold);
  return out;
}

/** Every limit holding work back now, with the briefs (or lone requests) it holds. For the inbox. */
export async function currentHolds(db: Db): Promise<{ hold: BudgetHold; briefs: { id: string; workflow: string; body: string }[] }[]> {
  const root = sql`coalesce(${requests.parentRequestId}, ${requests.id})`;
  const rows = await db
    .select({ hold: requests.hold, rootId: sql<string>`${root}` })
    .from(requests)
    .where(and(isNotNull(requests.hold), inArray(requests.status, [...HELD_STATUSES])));
  if (rows.length === 0) return [];
  const roots = await db.select({ id: requests.id, workflow: requests.workflow, body: requests.body }).from(requests).where(inArray(requests.id, [...new Set(rows.map((r) => r.rootId))]));
  return distinct(rows.map((r) => r.hold!)).map((hold) => ({
    hold,
    briefs: roots.filter((b) => rows.some((r) => r.rootId === b.id && same(r.hold!, hold))),
  }));
}

const usd = (n: number) => `$${n.toFixed(2)}`;
const PERIOD_WORDS: Record<BudgetPeriod, string> = { day: "today", week: "this week", month: "this month", total: "in total" };

/** A hold in plain words: which limit, what is used, when work starts again, and where the limit is changed. */
export function holdWords(hold: BudgetHold): { limit: string; used: string; resumes: string; change: { href: string | null; label: string } } {
  const limit =
    hold.subject === "installation" ? `The limit for everything on this installation is ${usd(hold.limitUsd)} a day`
    : hold.subject === "project" ? `The project "${hold.name ?? "this one"}" has a limit of ${usd(hold.limitUsd)} a ${hold.period}`
    : hold.subject === "user" ? `${hold.name ?? "The person who submitted this"} has a limit of ${usd(hold.limitUsd)} a ${hold.period}`
    : `This brief has a limit of ${usd(hold.limitUsd)}`;
  const used = `${usd(hold.committedUsd)} is used ${PERIOD_WORDS[hold.period]}, and the next step could cost up to ${usd(hold.nextUsd)}`;
  const date = hold.resumesAt ? new Date(hold.resumesAt).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" }) : null;
  const resumes = date
    ? `Work starts again by itself on ${date} (00:00 UTC), or within a minute of the limit being raised.`
    : "Work starts again within a minute of the limit being raised or removed.";
  const change =
    hold.subject === "installation" ? { href: null, label: "It is set as HEPH_DAILY_BUDGET_USD in .env.local, and the app must be restarted after a change." }
    : hold.subject === "project" ? { href: `/projects/${hold.subjectId}#limits`, label: "Change the project's limits" }
    : hold.subject === "user" ? { href: "/limits", label: "Change your own limits" }
    : { href: `/briefs/${hold.subjectId}#limit`, label: "Change this brief's limit" };
  return { limit, used, resumes, change };
}
