import { timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import { NextResponse, type NextRequest } from "next/server";
import { githubIdentity, NotAllowedError, SESSION_DAYS, signIn } from "@hephaestus/core";
import { db } from "../../../lib/db";
import { webEnv } from "../../../lib/env";
import { sessionCookie, signInCookie } from "../../../lib/session";

/** Compares bytes: two strings of equal length can differ in bytes, and timingSafeEqual throws on that. */
function same(a: string, b: string): boolean {
  const [x, y] = [Buffer.from(a), Buffer.from(b)];
  return x.length === y.length && timingSafeEqual(x, y);
}

export async function GET(req: NextRequest) {
  const env = webEnv();
  const jar = await cookies();
  const [state, verifier] = (jar.get(signInCookie())?.value ?? "").split(".");
  jar.delete({ name: signInCookie(), path: "/auth/callback", secure: env.secureCookies });
  const code = req.nextUrl.searchParams.get("code");
  const returned = req.nextUrl.searchParams.get("state") ?? "";
  const fail = (error: string) => NextResponse.redirect(`${env.publicUrl}/login?error=${error}`);
  // The state must be the one this browser started with, or someone else began this sign-in.
  if (!code || !state || !verifier || !same(state, returned)) return fail("failed");
  try {
    const github = await githubIdentity({
      clientId: env.clientId,
      clientSecret: env.clientSecret,
      redirectUri: `${env.publicUrl}/auth/callback`,
      code,
      verifier,
    });
    const { token } = await signIn(db, github, env.allowed, jar.get(sessionCookie())?.value, env.sessionKey);
    jar.set(sessionCookie(), token, { httpOnly: true, sameSite: "lax", secure: env.secureCookies, path: "/", maxAge: SESSION_DAYS * 86_400 });
    return NextResponse.redirect(`${env.publicUrl}/decisions`);
  } catch (err) {
    if (err instanceof NotAllowedError) {
      console.warn(`sign-in refused: ${err.message}`); // names the entry to add, if they should be let in
      return fail("denied");
    }
    console.error("sign-in failed", err instanceof Error ? err.message : err);
    return fail("failed");
  }
}
