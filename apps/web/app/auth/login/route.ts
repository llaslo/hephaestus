import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { githubAuthorizeUrl } from "@hephaestus/core";
import { webEnv } from "../../../lib/env";
import { SIGN_IN_COOKIE } from "../../../lib/session";

export async function GET() {
  const env = webEnv();
  if (!env.clientId || !env.clientSecret) return NextResponse.redirect(`${env.publicUrl}/login?error=setup`);
  const { url, state, verifier } = githubAuthorizeUrl(env.clientId, `${env.publicUrl}/auth/callback`);
  (await cookies()).set(SIGN_IN_COOKIE, `${state}.${verifier}`, {
    httpOnly: true,
    sameSite: "lax",
    secure: env.secureCookies,
    path: "/auth/callback",
    maxAge: 600,
  });
  return NextResponse.redirect(url);
}
