import "server-only";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { sessionUser, type User } from "@hephaestus/core";
import { db } from "./db";
import { webEnv } from "./env";

/**
 * Cookie names. Over https they carry a prefix that makes the browser refuse one set without Secure:
 * `__Host-` also ties the session cookie to this exact host and to the whole site, so a sibling subdomain
 * cannot plant one. The sign-in cookie is limited to the callback path, which `__Host-` does not allow.
 */
export const sessionCookie = () => (webEnv().secureCookies ? "__Host-heph_session" : "heph_session");
export const signInCookie = () => (webEnv().secureCookies ? "__Secure-heph_sign_in" : "heph_sign_in");

export async function currentUser(): Promise<User | null> {
  return sessionUser(db, (await cookies()).get(sessionCookie())?.value, webEnv().allowed, webEnv().sessionKey);
}

/** For every page and every action: drawing a page is not a security check, so actions call this too. */
export async function requireUser(): Promise<User> {
  const user = await currentUser();
  if (!user) redirect("/login");
  return user;
}
