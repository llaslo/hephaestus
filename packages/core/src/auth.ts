import { createHash, randomBytes } from "node:crypto";
import { and, eq, gt, isNull, sql } from "drizzle-orm";
import type { Db } from "./db/client.js";
import { sessions, users, type User } from "./db/schema.js";

export const SESSION_DAYS = 7;

/** HEPH_ALLOWED_GITHUB_USERS: comma-separated GitHub logins. Empty lets no one in. */
export function allowList(raw: string | undefined): Set<string> {
  return new Set((raw ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean));
}

export const isAllowed = (allowed: Set<string>, login: string) => allowed.has(login.toLowerCase());

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const randomToken = () => randomBytes(32).toString("base64url");

/** Record a sign-in and start a session. Returns the value for the session cookie. */
export async function signIn(db: Db, github: { id: number; login: string; name?: string | null }, allowed: Set<string>) {
  if (!isAllowed(allowed, github.login)) throw new NotAllowedError(github.login);
  const [user] = await db
    .insert(users)
    .values({ githubId: github.id, login: github.login, name: github.name ?? null })
    .onConflictDoUpdate({ target: users.githubId, set: { login: github.login, name: github.name ?? null, lastSignedInAt: new Date() } })
    .returning();
  const token = randomToken();
  await db.insert(sessions).values({
    tokenSha256: sha256(token),
    userId: user!.id,
    expiresAt: new Date(Date.now() + SESSION_DAYS * 86_400_000),
  });
  return { user: user!, token };
}

export class NotAllowedError extends Error {
  override readonly name = "NotAllowedError";
  constructor(readonly login: string) {
    super(`${login} is not on the allow-list`);
  }
}

/** The signed-in user, or null. Someone removed from the allow-list is signed out at once. */
export async function sessionUser(db: Db, token: string | undefined, allowed: Set<string>): Promise<User | null> {
  if (!token) return null;
  const [row] = await db
    .select({ user: users })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(and(eq(sessions.tokenSha256, sha256(token)), isNull(sessions.endedAt), gt(sessions.expiresAt, sql`now()`)));
  return row && isAllowed(allowed, row.user.login) ? row.user : null;
}

export async function signOut(db: Db, token: string | undefined): Promise<void> {
  if (token) await db.update(sessions).set({ endedAt: new Date() }).where(eq(sessions.tokenSha256, sha256(token)));
}

/** The values for GitHub's web sign-in with PKCE. Keep `state` and `verifier` in a short-lived cookie. */
export function githubAuthorizeUrl(clientId: string, redirectUri: string) {
  const state = randomToken();
  const verifier = randomToken();
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const url = new URL("https://github.com/login/oauth/authorize");
  for (const [k, v] of Object.entries({ client_id: clientId, redirect_uri: redirectUri, state, code_challenge: challenge, code_challenge_method: "S256" })) {
    url.searchParams.set(k, v);
  }
  return { url: url.toString(), state, verifier };
}

/**
 * Finish GitHub's web sign-in: swap the code for a token, and use it once to learn who signed in.
 * The token is not kept. Throws on any mismatch.
 */
export async function githubIdentity(
  args: { clientId: string; clientSecret: string; redirectUri: string; code: string; verifier: string },
  fetchImpl: typeof fetch = fetch,
): Promise<{ id: number; login: string; name: string | null }> {
  const res = await fetchImpl("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify({
      client_id: args.clientId,
      client_secret: args.clientSecret,
      code: args.code,
      redirect_uri: args.redirectUri,
      code_verifier: args.verifier,
    }),
  });
  const token = (await res.json()) as { access_token?: string; error?: string };
  if (!res.ok || !token.access_token) throw new Error(`GitHub sign-in failed: ${token.error ?? res.status}`);
  const me = await fetchImpl("https://api.github.com/user", {
    headers: { authorization: `Bearer ${token.access_token}`, accept: "application/vnd.github+json", "user-agent": "hephaestus" },
  });
  const user = (await me.json()) as { id?: unknown; login?: unknown; name?: unknown };
  if (!me.ok || typeof user.id !== "number" || typeof user.login !== "string") throw new Error(`GitHub user lookup failed: ${me.status}`);
  return { id: user.id, login: user.login, name: typeof user.name === "string" ? user.name : null };
}
