import "server-only";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { sessionUser, type User } from "@hephaestus/core";
import { db } from "./db";
import { webEnv } from "./env";

export const SESSION_COOKIE = "heph_session";
export const SIGN_IN_COOKIE = "heph_sign_in";

export async function currentUser(): Promise<User | null> {
  return sessionUser(db, (await cookies()).get(SESSION_COOKIE)?.value, webEnv().allowed);
}

/** For every page and every action: drawing a page is not a security check, so actions call this too. */
export async function requireUser(): Promise<User> {
  const user = await currentUser();
  if (!user) redirect("/login");
  return user;
}
