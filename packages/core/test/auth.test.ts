import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { allowList, githubAuthorizeUrl, githubIdentity, isAllowed } from "../src/index.js";

describe("allow-list", () => {
  it("matches account IDs, and lets no one in when empty", () => {
    const allowed = allowList(" 12345:alice , 678 ");
    expect([12345, 678, 1234].map((id) => isAllowed(allowed, id))).toEqual([true, true, false]);
    expect(allowList("").size + allowList(undefined).size).toBe(0);
  });
});

describe("allow-list entries", () => {
  it.each(["alice", "alice:12345", "0:alice", "12345:", "12345 alice", "1e3:alice", "12345:a:b"])("refuses %j, which has no clear account ID", (entry) => {
    expect(() => allowList(`1:ok,${entry}`)).toThrow("such as 12345:alice");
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

  it("fails on an error page instead of JSON", async () => {
    const page = (async () => new Response("<html>Unicorn!</html>", { status: 502 })) as unknown as typeof fetch;
    await expect(githubIdentity(args, page)).rejects.toThrow("GitHub sign-in failed: 502");
  });

  it.each(["access_token", "api.github.com"])("gives up when GitHub does not answer (%s)", async (slow) => {
    const impl = ((url: string, init?: RequestInit) =>
      url.includes(slow)
        ? new Promise((_, reject) => init!.signal!.addEventListener("abort", () => reject(init!.signal!.reason)))
        : Promise.resolve(Response.json({ access_token: "t" }))) as unknown as typeof fetch;
    await expect(githubIdentity(args, impl, 20)).rejects.toMatchObject({ name: "TimeoutError" });
  });
});
