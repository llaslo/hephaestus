import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { allowList, githubAuthorizeUrl, githubIdentity, isAllowed } from "../src/index.js";

describe("allow-list", () => {
  it("matches logins without regard to case, and lets no one in when empty", () => {
    const allowed = allowList(" Llaslo , other ");
    expect(isAllowed(allowed, "llaslo")).toBe(true);
    expect(isAllowed(allowed, "LLASLO")).toBe(true);
    expect(isAllowed(allowed, "llaslo2")).toBe(false);
    expect(allowList("").size + allowList(undefined).size).toBe(0);
  });
});

describe("GitHub sign-in", () => {
  it("asks GitHub for a PKCE sign-in with fresh state each time", () => {
    const a = githubAuthorizeUrl("Iv1.abc", "http://127.0.0.1:3000/auth/callback");
    const b = githubAuthorizeUrl("Iv1.abc", "http://127.0.0.1:3000/auth/callback");
    const q = new URL(a.url).searchParams;
    expect(Object.fromEntries(q)).toMatchObject({ client_id: "Iv1.abc", redirect_uri: "http://127.0.0.1:3000/auth/callback", state: a.state, code_challenge_method: "S256" });
    expect(q.get("code_challenge")).toBe(createHash("sha256").update(a.verifier).digest("base64url"));
    expect(q.get("code_challenge")).toHaveLength(43);
    expect(a.state).not.toBe(b.state);
    expect(a.url).not.toContain(a.verifier);
  });

  const args = { clientId: "id", clientSecret: "secret", redirectUri: "r", code: "c", verifier: "v" };
  const fake = (token: unknown, user: unknown, userStatus = 200) => {
    const calls: { url: string; init?: RequestInit }[] = [];
    const impl = (async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      return url.includes("access_token") ? Response.json(token) : Response.json(user, { status: userStatus });
    }) as unknown as typeof fetch;
    return { impl, calls };
  };

  it("swaps the code with the verifier, and reads who signed in", async () => {
    const { impl, calls } = fake({ access_token: "gho_x" }, { id: 7, login: "llaslo", name: "P" });
    expect(await githubIdentity(args, impl)).toEqual({ id: 7, login: "llaslo", name: "P" });
    expect(JSON.parse(String(calls[0]!.init!.body))).toMatchObject({ code: "c", code_verifier: "v", client_secret: "secret" });
    expect((calls[1]!.init!.headers as Record<string, string>).authorization).toBe("Bearer gho_x");
  });

  it("fails on a refused code or an unreadable user", async () => {
    await expect(githubIdentity(args, fake({ error: "bad_verification_code" }, {}).impl)).rejects.toThrow("bad_verification_code");
    await expect(githubIdentity(args, fake({ access_token: "t" }, { message: "nope" }, 401).impl)).rejects.toThrow("401");
  });
});
