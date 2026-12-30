import { afterEach, expect, it, vi } from "vitest";
import nextConfig from "../next.config";
import { webEnv } from "../lib/env";

afterEach(() => vi.unstubAllEnvs());

it("accepts plain http only for this machine, and secures cookies over https", () => {
  const at = (url: string) => {
    vi.stubEnv("HEPH_PUBLIC_URL", url);
    return webEnv();
  };
  expect(at("http://127.0.0.1:3000/")).toMatchObject({ publicUrl: "http://127.0.0.1:3000", secureCookies: false });
  expect(() => at("https://heph.example.com")).toThrow("HEPH_SESSION_KEY must be set");
  vi.stubEnv("HEPH_SESSION_KEY", "short");
  expect(() => at("http://127.0.0.1:3000")).toThrow("at least 32 characters");
  vi.stubEnv("HEPH_SESSION_KEY", "s".repeat(32));
  expect(at("https://heph.example.com")).toMatchObject({ secureCookies: true, sessionKey: "s".repeat(32) });
  for (const url of ["http://heph.example.com", "http://127.0.0.1.example.com", "ftp://127.0.0.1"]) expect(() => at(url)).toThrow("https://");
});

it("tells browsers never to show the app inside another site", async () => {
  const [rule] = await nextConfig.headers!();
  expect(rule!.source).toBe("/:path*");
  expect(rule!.headers).toContainEqual({ key: "Content-Security-Policy", value: "frame-ancestors 'none'" });
});

it("tells browsers to use https only, once the app is served over https", async () => {
  const hsts = async () => (await nextConfig.headers!())[0]!.headers.find((h) => h.key === "Strict-Transport-Security")?.value;
  vi.stubEnv("HEPH_PUBLIC_URL", "http://127.0.0.1:3000");
  expect(await hsts()).toBeUndefined();
  vi.stubEnv("HEPH_PUBLIC_URL", "https://heph.example.com");
  expect(await hsts()).toBe("max-age=31536000");
});
