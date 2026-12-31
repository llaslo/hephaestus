/** The sign-in routes and the check on every page and action, against a real PostgreSQL. GitHub is faked. */
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { allowList, sessionUser } from "@hephaestus/core";
import { jar } from "./setup";

const ALICE = Math.floor(Math.random() * 1e9) + 1;
const BASE = "http://127.0.0.1:3000";

describe.skipIf(!process.env.DATABASE_URL)("sign-in (integration)", async () => {
  const { db } = await import("../lib/db");
  const { sessionCookie, signInCookie } = await import("../lib/session");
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
    expect(await sessionUser(db, jar.get(sessionCookie()), allowList(`${ALICE}`))).toMatchObject({ githubId: ALICE, login: "alice" });
    expect(jar.has(signInCookie())).toBe(false);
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
    const first = jar.get(sessionCookie());
    await signIn();
    const second = jar.get(sessionCookie());
    const allowed = allowList(`${ALICE}`);
    expect(await sessionUser(db, first, allowed)).toBeNull();
    expect(await sessionUser(db, second, allowed)).not.toBeNull();
    await expect(actions.signOutAction()).rejects.toThrow("redirect /login");
    expect(await sessionUser(db, second, allowed)).toBeNull();
    expect(jar.has(sessionCookie())).toBe(false);
  });

  it("over https, uses prefixed cookies and a keyed session hash", async () => {
    const HOSTED = "https://heph.example.com";
    const KEY = "s".repeat(32);
    vi.stubEnv("HEPH_PUBLIC_URL", HOSTED);
    vi.stubEnv("HEPH_SESSION_KEY", KEY);
    const started = new URL((await login.GET()).headers.get("location")!);
    expect([...jar.keys()]).toEqual(["__Secure-heph_sign_in"]);
    const back = new URL(`${HOSTED}/auth/callback`);
    back.searchParams.set("code", "c");
    back.searchParams.set("state", started.searchParams.get("state")!);
    expect((await callback.GET(new NextRequest(back))).headers.get("location")).toBe(`${HOSTED}/decisions`);
    expect([...jar.keys()]).toEqual(["__Host-heph_session"]);
    const token = jar.get("__Host-heph_session");
    const allowed = allowList(`${ALICE}`);
    expect(await sessionUser(db, token, allowed, KEY)).toMatchObject({ githubId: ALICE });
    // The stored hash is useless without the key, and a session made without it is not accepted.
    expect(await sessionUser(db, token, allowed)).toBeNull();
    expect(await sessionUser(db, token, allowed, "t".repeat(32))).toBeNull();
    await expect(actions.signOutAction()).rejects.toThrow("redirect /login");
    expect(await sessionUser(db, token, allowed, KEY)).toBeNull();
    expect(jar.size).toBe(0);
  });

  // Found by pattern, so a page added later without the check fails here.
  const pages = Object.entries(import.meta.glob<{ default: (props: object) => Promise<unknown> }>("../app/**/page.tsx")).filter(([path]) => path !== "../app/login/page.tsx");
  const props = { params: Promise.resolve({ id: crypto.randomUUID() }), searchParams: Promise.resolve({}) };

  it("finds the pages to check", () => expect(pages.length).toBeGreaterThanOrEqual(3));

  it.each(pages)("%s sends a visitor without a valid session to sign-in", async (_path, load) => {
    const page = (await load()).default;
    await expect(page(props)).rejects.toThrow("redirect /login");
    jar.set(sessionCookie(), "made-up");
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

  it("a brief needs a session, is refused politely when it cannot be used, and is saved without its credentials", async () => {
    vi.stubEnv("HEPH_REPOS", "acme/shop");
    vi.stubEnv("HEPH_FINGERPRINT_KEY", "f".repeat(32));
    const core = await import("@hephaestus/core");
    const tag = Math.random().toString(36).slice(2, 8);
    const project = (name: string, issuesRepo: string | null) => core.createProject(db, { name: `${name} ${tag}`, description: "", context: "", repos: [], issuesRepo }, null, ["acme/shop"]);
    const [shop, bare] = [await project("Shop", "acme/shop"), await project("Bare", null)];
    const brief = (text: string, projectId = shop.id, path = "") => {
      const form = new FormData();
      form.set("brief", text);
      form.set("project", projectId);
      form.set("path", path);
      return actions.submitBriefAction({}, form);
    };
    await expect(brief("Leads need to reprint labels.")).rejects.toThrow("redirect /login");
    await signIn();
    expect(await brief("   ")).toEqual({ error: "The brief is empty.", text: "   " });
    expect(await brief("Reprint labels.", "no-such-project")).toMatchObject({ error: "Choose a project." });
    expect((await brief("Reprint labels.", bare.id)).error).toContain("has no repository for its issues yet");

    const to = await brief("Leads need to reprint labels. Test login password: hunter2secret").catch((err: Error) => err.message);
    const id = /^redirect \/briefs\/([0-9a-f-]{36})\?removed=1$/.exec(String(to))?.[1];
    expect(id).toBeDefined();
    const { briefView } = await import("@hephaestus/core");
    const view = await briefView(db, id!);
    const user = await sessionUser(db, jar.get(sessionCookie()), allowList(`${ALICE}`));
    // No path was picked, so an agent will suggest one.
    expect(view!.request).toMatchObject({ workflow: "intake", source: "web", repo: "acme/shop", status: "open", path: null, submittedByUserId: user!.id, projectId: shop.id });
    // The lists and the next brief start in the project this one went to.
    expect(user!.currentProjectId).toBe(shop.id);
    expect(await brief("Reprint labels.", shop.id, "both")).toMatchObject({ error: "Choose a path, or let an agent suggest one." });
    const picked = String(await brief("Change the checkout button to say Place order.", shop.id, "epic").catch((err: Error) => err.message));
    const pickedId = /^redirect \/briefs\/([0-9a-f-]{36})$/.exec(picked)?.[1];
    expect((await briefView(db, pickedId!))!.request.path).toBe("epic");
    expect(view!.request.body).toBe("Leads need to reprint labels. Test login password: [REDACTED]");
    // Not left open for a worker that happens to be running against this database.
    const { schema, eq } = await import("@hephaestus/core");
    await db.update(schema.requests).set({ status: "rejected" }).where(eq(schema.requests.id, id!));
    await db.update(schema.requests).set({ status: "rejected" }).where(eq(schema.requests.id, pickedId!));
  });

  it("limits need a session; a person sets only their own, and a wrong amount changes nothing", async () => {
    const core = await import("@hephaestus/core");
    const limits = (fields: Record<string, string>) => {
      const form = new FormData();
      for (const [k, v] of Object.entries(fields)) form.set(k, v);
      return actions.saveLimitsAction({}, form);
    };
    jar.clear();
    await expect(limits({ subject: "user", id: "x", day: "5" })).rejects.toThrow("redirect /login");
    await signIn();
    const me = (await sessionUser(db, jar.get(sessionCookie()), allowList(`${ALICE}`)))!;
    const other = (await core.signIn(db, { id: Math.floor(Math.random() * 1e9), login: "someone-else" }, allowList("")).catch(() => null))?.user;
    // Whatever id the form carries, a person's limits are saved for the person signed in.
    expect(await limits({ subject: "user", id: other?.id ?? "00000000-0000-4000-8000-000000000000", day: "5", week: "", month: "$40.50" })).toEqual({ saved: true });
    expect((await core.budgetStates(db, "user", me.id)).map((s) => s.limitUsd)).toEqual([5, null, 40.5]);
    // One wrong amount: none of the three is changed.
    expect((await limits({ subject: "user", day: "9", week: "ten", month: "" })).error).toContain('"ten" is not an amount');
    expect((await core.budgetStates(db, "user", me.id)).map((s) => s.limitUsd)).toEqual([5, null, 40.5]);
    expect(await limits({ subject: "project", id: "no-such", day: "5" })).toEqual({ error: "No such project." });
    expect(await limits({ subject: "team", id: "x" })).toEqual({ error: "Choose what the limit is for." });
    expect(await limits({ subject: "user", day: "", week: "", month: "" })).toEqual({ saved: true });
  });

  it.each(["constructor", "nonsense"])("shows an ordinary message for /login?error=%s", async (error) => {
    const page = (await import("../app/login/page")).default;
    const html = JSON.stringify(await page({ searchParams: Promise.resolve({ error }) }));
    expect(html).toContain("Sign-in did not complete");
  });
});
