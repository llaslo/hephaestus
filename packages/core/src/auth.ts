import { createHash, createHmac, randomBytes } from "node:crypto";
import { and, eq, gt, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import type { Db } from "./db/client.js";
import { sessions, users, type User } from "./db/schema.js";

export const SESSION_DAYS = 7;

/** GitHub account IDs that may sign in. */
export type AllowList = ReadonlySet<number>;

/**
 * HEPH_ALLOWED_GITHUB_USERS: comma-separated `id:username`, such as `12345:alice`. Empty lets no one in.
 * Only the ID is checked. A username can be given up and claimed by someone else, so here it is just a
 * note for the reader, and an entry without an ID is an error.
 */
export function allowList(raw: string | undefined): AllowList {
  const ids = (raw ?? "").split(",").map((s) => s.trim()).filter(Boolean).map((entry) => {
    const id = /^([1-9]\d{0,14})(:[a-z\d_-]+)?$/i.exec(entry)?.[1];
    if (!id) throw new Error(`HEPH_ALLOWED_GITHUB_USERS: "${entry}" must be a GitHub account ID and username, such as 12345:alice`);
    return Number(id);
  });
  return new Set(ids);
}

export const isAllowed = (allowed: AllowList, githubId: number) => allowed.has(githubId);

/**
 * What is stored for a session cookie. With a key (HEPH_SESSION_KEY), someone who can write to the database
 * cannot add a row that matches a cookie of their own making. Without one it is a plain hash, which is
 * enough while the app is reachable only from this machine.
 */
const tokenHash = (token: string, key: string | undefined) =>
  key ? createHmac("sha256", key).update(token).digest("hex") : createHash("sha256").update(token).digest("hex");
const randomToken = () => randomBytes(32).toString("base64url");

/**
 * Record a sign-in and start a session. Returns the value for the session cookie.
 * `previousToken` is the session this browser already had, if any: it ends here.
 * Sessions that have expired or ended are deleted on the way, so the table holds only live ones.
 */
export async function signIn(
  db: Db,
  github: { id: number; login: string; name?: string | null },
  allowed: AllowList,
  previousToken?: string,
  sessionKey?: string,
) {
  if (!isAllowed(allowed, github.id)) throw new NotAllowedError(github);
  const [user] = await db
    .insert(users)
    .values({ githubId: github.id, login: github.login, name: github.name ?? null })
    .onConflictDoUpdate({ target: users.githubId, set: { login: github.login, name: github.name ?? null, lastSignedInAt: new Date() } })
    .returning();
  await signOut(db, previousToken, sessionKey);
  await deleteDeadSessions(db);
  const token = randomToken();
  await db.insert(sessions).values({
    tokenSha256: tokenHash(token, sessionKey),
    userId: user!.id,
    expiresAt: new Date(Date.now() + SESSION_DAYS * 86_400_000),
  });
  return { user: user!, token };
}

export class NotAllowedError extends Error {
  override readonly name = "NotAllowedError";
  constructor(github: { id: number; login: string }) {
    super(`${github.id}:${github.login} is not on the allow-list`);
  }
}

/** The signed-in user, or null. Checks the allow-list it is given, so a session does not outlive its owner's place on it. */
export async function sessionUser(db: Db, token: string | undefined, allowed: AllowList, sessionKey?: string): Promise<User | null> {
  if (!token) return null;
  const [row] = await db
    .select({ user: users })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(and(eq(sessions.tokenSha256, tokenHash(token, sessionKey)), isNull(sessions.endedAt), gt(sessions.expiresAt, sql`now()`)));
  return row && isAllowed(allowed, row.user.githubId) ? row.user : null;
}

export async function signOut(db: Db, token: string | undefined, sessionKey?: string): Promise<void> {
  if (token) await db.update(sessions).set({ endedAt: new Date() }).where(eq(sessions.tokenSha256, tokenHash(token, sessionKey)));
}

/** Remove sessions that can no longer sign anyone in. Returns how many. */
export async function deleteDeadSessions(db: Db): Promise<number> {
  const gone = await db.delete(sessions).where(or(isNotNull(sessions.endedAt), lt(sessions.expiresAt, sql`now()`))).returning({ id: sessions.id });
  return gone.length;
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

/** An error page instead of JSON reads as an empty answer, so the checks below refuse it. A timeout still throws. */
async function json(res: Response): Promise<object> {
  const body = await res.text();
  try {
    return (JSON.parse(body) as object | null) ?? {};
  } catch {
    return {};
  }
}

/**
 * Finish GitHub's web sign-in: swap the code for a token, and use it once to learn who signed in.
 * The token is not kept. Throws on any mismatch, or if GitHub takes longer than `timeoutMs` to answer either call.
 */
export async function githubIdentity(
  args: { clientId: string; clientSecret: string; redirectUri: string; code: string; verifier: string },
  fetchImpl: typeof fetch = fetch,
  timeoutMs = 10_000,
): Promise<{ id: number; login: string; name: string | null }> {
  const res = await fetchImpl("https://github.com/login/oauth/access_token", {
    method: "POST",
    signal: AbortSignal.timeout(timeoutMs),
    headers: { accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify({
      client_id: args.clientId,
      client_secret: args.clientSecret,
      code: args.code,
      redirect_uri: args.redirectUri,
      code_verifier: args.verifier,
    }),
  });
  const token = (await json(res)) as { access_token?: string; error?: string };
  if (!res.ok || !token.access_token) throw new Error(`GitHub sign-in failed: ${token.error ?? res.status}`);
  const me = await fetchImpl("https://api.github.com/user", {
    signal: AbortSignal.timeout(timeoutMs),
    headers: { authorization: `Bearer ${token.access_token}`, accept: "application/vnd.github+json", "user-agent": "hephaestus" },
  });
  const user = (await json(me)) as { id?: unknown; login?: unknown; name?: unknown };
  if (!me.ok || typeof user.id !== "number" || typeof user.login !== "string") throw new Error(`GitHub user lookup failed: ${me.status}`);
  return { id: user.id, login: user.login, name: typeof user.name === "string" ? user.name : null };
}
