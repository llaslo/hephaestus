"use server";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { BUDGET_PERIODS, BudgetError, chooseProject, createProject, parseLimit, setBudget, decide, DecisionError, getProject, ProjectError, RequestError, signOut, submitRequest, updateProject } from "@hephaestus/core";
import { revalidatePath } from "next/cache";
import { db } from "../lib/db";
import { isPath } from "./briefs/paths";
import { webEnv } from "../lib/env";
import { requireUser, sessionCookie } from "../lib/session";

export async function signOutAction() {
  const jar = await cookies();
  const env = webEnv();
  await signOut(db, jar.get(sessionCookie())?.value, env.sessionKey);
  // A prefixed cookie is only removed by a Set-Cookie that is itself Secure.
  jar.delete({ name: sessionCookie(), path: "/", secure: env.secureCookies });
  redirect("/login");
}

export interface DecideState {
  error?: string;
}

/** The form sends its answer as JSON; core checks every field again. */
export async function decideAction(_prev: DecideState, form: FormData): Promise<DecideState> {
  const user = await requireUser();
  const decisionId = String(form.get("decisionId") ?? "");
  let payload: unknown;
  try {
    payload = JSON.parse(String(form.get("payload") ?? ""));
  } catch {
    return { error: "The form could not be read. Reload the page and try again." };
  }
  const env = webEnv();
  try {
    await decide(db, { decisionId, user, payload, key: env.approvalKey, allowed: env.allowed });
  } catch (err) {
    if (err instanceof DecisionError) return { error: err.message };
    throw err;
  }
  // A question about a brief returns to the brief, where its progress shows.
  const briefId = String(form.get("briefId") ?? "");
  redirect(UUID.test(briefId) ? `/briefs/${briefId}?answered=1` : `/decisions?answered=${encodeURIComponent(decisionId)}`);
}

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export interface SubmitBriefState {
  error?: string;
  /** What was typed, so a refused brief is not lost. */
  text?: string;
}

/**
 * Store a brief for the worker. The person may pick its path; if they leave that to an agent, the brief
 * stops once for them to confirm the agent's suggestion. Credentials and email addresses are removed before it is saved.
 */
export async function submitBriefAction(_prev: SubmitBriefState, form: FormData): Promise<SubmitBriefState> {
  const user = await requireUser();
  const env = webEnv();
  const text = String(form.get("brief") ?? "");
  const path = String(form.get("path") ?? "");
  const project = await getProject(db, String(form.get("project") ?? ""));
  if (!project) return { error: "Choose a project.", text };
  let limitUsd: number | null;
  try {
    limitUsd = parseLimit(String(form.get("limit") ?? ""));
  } catch (err) {
    if (err instanceof BudgetError) return { error: err.message, text };
    throw err;
  }
  // Its stories are published where the project's issues go.
  const repo = project.issuesRepo ?? "";
  if (!env.repos.includes(repo)) return { error: `"${project.name}" has no repository for its issues yet. Choose one on the project's page, then submit the brief.`, text };
  if (path !== "" && !isPath(path)) return { error: "Choose a path, or let an agent suggest one.", text };
  let saved: Awaited<ReturnType<typeof submitRequest>>;
  try {
    saved = await submitRequest(db, { text, source: "web", repo, workflow: "intake", path: path || undefined, userId: user.id, projectId: project.id }, env.fingerprintKey);
  } catch (err) {
    if (err instanceof RequestError) return { error: `${err.message.replace(/^the request/, "The brief")}.`, text };
    throw err;
  }
  if (limitUsd !== null) await setBudget(db, { subject: "brief", id: saved.request.id, period: "total" }, limitUsd, user.id);
  // The next brief, and the lists, start in the project this one went to.
  await chooseProject(db, user.id, project.id);
  redirect(`/briefs/${saved.request.id}${saved.removed ? `?removed=${saved.removed}` : ""}`);
}

export interface SaveProjectState {
  error?: string;
}

/** Create a project, or change one. Core checks every field again. */
export async function saveProjectAction(_prev: SaveProjectState, form: FormData): Promise<SaveProjectState> {
  const user = await requireUser();
  const env = webEnv();
  const id = String(form.get("id") ?? "");
  const input = {
    name: String(form.get("name") ?? ""),
    description: String(form.get("description") ?? ""),
    context: String(form.get("context") ?? ""),
    repos: String(form.get("repos") ?? "").split("\n").map((r) => r.trim()).filter(Boolean),
    issuesRepo: String(form.get("issuesRepo") ?? "") || null,
  };
  let saved: { id: string };
  try {
    saved = id ? await updateProject(db, id, input, env.repos) : await createProject(db, input, user, env.repos);
  } catch (err) {
    if (err instanceof ProjectError) return { error: err.message };
    throw err;
  }
  // A person who makes a project goes on to work in it.
  if (!id) await chooseProject(db, user.id, saved.id);
  redirect(`/projects/${saved.id}?saved=1`);
}

export interface SaveLimitsState {
  error?: string;
  saved?: boolean;
}

/** Set the spending limits of a project, of the person signed in, or of a brief. An empty box removes the limit. */
export async function saveLimitsAction(_prev: SaveLimitsState, form: FormData): Promise<SaveLimitsState> {
  const user = await requireUser();
  const subject = String(form.get("subject") ?? "");
  if (subject !== "project" && subject !== "user" && subject !== "brief") return { error: "Choose what the limit is for." };
  // A person's own limits are theirs alone to set.
  const id = subject === "user" ? user.id : String(form.get("id") ?? "");
  if (subject === "project" && !(await getProject(db, id))) return { error: "No such project." };
  const periods = subject === "brief" ? (["total"] as const) : BUDGET_PERIODS;
  try {
    // Every amount is read before any is saved, so a mistake in one changes nothing.
    const limits = periods.map((period) => ({ period, limitUsd: parseLimit(String(form.get(period) ?? "")) }));
    for (const { period, limitUsd } of limits) await setBudget(db, { subject, id, period }, limitUsd, user.id);
  } catch (err) {
    if (err instanceof BudgetError) return { error: err.message };
    throw err;
  }
  revalidatePath("/", "layout");
  return { saved: true };
}

/** Switch the project the lists show. `back` is the list the person was on. */
export async function chooseProjectAction(form: FormData): Promise<void> {
  const user = await requireUser();
  await chooseProject(db, user.id, String(form.get("project") ?? ""));
  const back = String(form.get("back") ?? "");
  revalidatePath("/", "layout");
  redirect(back === "/stories" ? "/stories" : "/briefs");
}
