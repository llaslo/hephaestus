/** The sign-in routes and the check on every page and action, against a real PostgreSQL. GitHub is faked. */
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { allowList, sessionUser } from "@hephaestus/core";
import { jar } from "./setup";

const ALICE = Math.floor(Math.random() * 1e9) + 1;
const BASE = "http://127.0.0.1:3000";

describe.skipIf(!process.env.DATABASE_URL)("sign-in (integration)", async () => {
  const { db } = await import("../lib/db");
  const { SESSION_COOKIE, SIGN_IN_COOKIE } = await import("../lib/session");
  const login = await import("../app/auth/login/route");
  const callback = await import("../app/auth/callback/route");
  const actions = await import("../app/actions");

  let account: { id: number; login: string };
  const github = vi.fn(async (url: string) => Response.json(url.includes("access_token") ? { access_token: "t" } : account));

  beforeEach(() => {
    vi.stubEnv("HEPH_PUBLIC_URL", BASE);
    vi.stubEnv("GITHUB_APP_CLIENT_ID", "id");
    vi.stubEnv("GITHUB_APP_CLIENT_SECRET", "secret");
    vi.stubEnv("HEPH_ALLOWED_GITHUB_USERS", `${ALICE}:alice`);
    vi.stubEnv("HEPH_APPROVAL_KEY", "a".repeat(32));
    vi.stubGlobal("fetch", github);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    github.mockClear();
    account = { id: ALICE, login: "alice" };
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  /** Start a sign-in, then return from GitHub. `state` replaces the one GitHub would send back. */
  async function signIn(state?: string) {
    const started = new URL((await login.GET()).headers.get("location")!);
    const back = new URL(`${BASE}/auth/callback`);
    back.searchParams.set("code", "c");
    back.searchParams.set("state", state ?? started.searchParams.get("state")!);
    return (await callback.GET(new NextRequest(back))).headers.get("location");
  }

  it("signs in someone on the allow-list, and uses the state once", async () => {
    expect(await signIn()).toBe(`${BASE}/decisions`);
    expect(await sessionUser(db, jar.get(SESSION_COOKIE), allowList(`${ALICE}`))).toMatchObject({ githubId: ALICE, login: "alice" });
    expect(jar.has(SIGN_IN_COOKIE)).toBe(false);
  });

  it("refuses a different account that has taken an allowed username", async () => {
    account = { id: ALICE + 1, login: "alice" };
    expect(await signIn()).toBe(`${BASE}/login?error=denied`);
    expect(jar.size).toBe(0);
  });

  it.each([["wrong", "x".repeat(43)], ["not ASCII", "é".repeat(43)], ["empty", ""]])("refuses a state that is %s, without asking GitHub", async (_why, state) => {
    expect(await signIn(state)).toBe(`${BASE}/login?error=failed`);
    expect(github).not.toHaveBeenCalled();
    expect(jar.size).toBe(0);
  });

  it("refuses a callback this browser did not start", async () => {
    const res = await callback.GET(new NextRequest(`${BASE}/auth/callback?code=c&state=s`));
    expect(res.headers.get("location")).toBe(`${BASE}/login?error=failed`);
  });

  it("returns to the sign-in page when GitHub times out", async () => {
    github.mockRejectedValueOnce(new DOMException("timed out", "TimeoutError"));
    expect(await signIn()).toBe(`${BASE}/login?error=failed`);
    expect(jar.size).toBe(0);
  });

  it("signing in again ends the old session; signing out ends the new one", async () => {
    await signIn();
    const first = jar.get(SESSION_COOKIE);
    await signIn();
    const second = jar.get(SESSION_COOKIE);
    const allowed = allowList(`${ALICE}`);
    expect(await sessionUser(db, first, allowed)).toBeNull();
    expect(await sessionUser(db, second, allowed)).not.toBeNull();
    await expect(actions.signOutAction()).rejects.toThrow("redirect /login");
    expect(await sessionUser(db, second, allowed)).toBeNull();
    expect(jar.has(SESSION_COOKIE)).toBe(false);
  });

  // Found by pattern, so a page added later without the check fails here.
  const pages = Object.entries(import.meta.glob<{ default: (props: object) => Promise<unknown> }>("../app/**/page.tsx")).filter(([path]) => path !== "../app/login/page.tsx");
  const props = { params: Promise.resolve({ id: crypto.randomUUID() }), searchParams: Promise.resolve({}) };

  it("finds the pages to check", () => expect(pages.length).toBeGreaterThanOrEqual(3));

  it.each(pages)("%s sends a visitor without a valid session to sign-in", async (_path, load) => {
    const page = (await load()).default;
    await expect(page(props)).rejects.toThrow("redirect /login");
    jar.set(SESSION_COOKIE, "made-up");
    await expect(page(props)).rejects.toThrow("redirect /login");
  });

  it("an answer needs a session, and one to a malformed question is refused politely", async () => {
    const form = new FormData();
    form.set("decisionId", "-".repeat(36));
    form.set("payload", JSON.stringify({ action: "reject" }));
    await expect(actions.decideAction({}, form)).rejects.toThrow("redirect /login");
    await signIn();
    expect(await actions.decideAction({}, form)).toEqual({ error: "No such question." });
  });

  it.each(["constructor", "nonsense"])("shows an ordinary message for /login?error=%s", async (error) => {
    const page = (await import("../app/login/page")).default;
    const html = JSON.stringify(await page({ searchParams: Promise.resolve({ error }) }));
    expect(html).toContain("Sign-in did not complete");
  });
});
