"use server";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { decide, DecisionError, RequestError, signOut, submitRequest } from "@hephaestus/core";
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
  const repo = String(form.get("repo") ?? "");
  const path = String(form.get("path") ?? "");
  if (!env.repos.includes(repo)) return { error: "Choose a repository that Hephaestus watches.", text };
  if (path !== "" && !isPath(path)) return { error: "Choose a path, or let an agent suggest one.", text };
  let saved: Awaited<ReturnType<typeof submitRequest>>;
  try {
    saved = await submitRequest(db, { text, source: "web", repo, workflow: "intake", path: path || undefined, userId: user.id }, env.fingerprintKey);
  } catch (err) {
    if (err instanceof RequestError) return { error: `${err.message.replace(/^the request/, "The brief")}.`, text };
    throw err;
  }
  redirect(`/briefs/${saved.request.id}${saved.removed ? `?removed=${saved.removed}` : ""}`);
}
