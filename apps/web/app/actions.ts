"use server";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { decide, DecisionError, signOut } from "@hephaestus/core";
import { db } from "../lib/db";
import { webEnv } from "../lib/env";
import { requireUser, SESSION_COOKIE } from "../lib/session";

export async function signOutAction() {
  const jar = await cookies();
  await signOut(db, jar.get(SESSION_COOKIE)?.value);
  jar.delete(SESSION_COOKIE);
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
  redirect(`/decisions?answered=${encodeURIComponent(decisionId)}`);
}
