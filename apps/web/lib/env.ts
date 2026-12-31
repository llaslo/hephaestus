import "server-only";
import { allowList } from "@hephaestus/core";
import "./db"; // loads .env.local

/** Over plain http the session cookie could be read in transit, so only this machine may use it. */
function publicUrlFrom(raw: string | undefined): string {
  const url = (raw || "http://127.0.0.1:3000").replace(/\/$/, "");
  const { protocol, hostname } = new URL(url);
  if (protocol !== "https:" && !(protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(hostname))) {
    throw new Error("HEPH_PUBLIC_URL must start with https:// unless it is an address on this machine");
  }
  return url;
}

/** .env.local is read once, when the server starts: restart it to apply a change, including to the allow-list. */
export function webEnv() {
  const publicUrl = publicUrlFrom(process.env.HEPH_PUBLIC_URL);
  const secureCookies = publicUrl.startsWith("https://");
  const sessionKey = process.env.HEPH_SESSION_KEY || undefined;
  if (sessionKey !== undefined && sessionKey.length < 32) throw new Error("HEPH_SESSION_KEY must be at least 32 characters");
  // Off this machine, a database that someone else can write to must not be enough to sign in.
  if (secureCookies && !sessionKey) throw new Error("HEPH_SESSION_KEY must be set when HEPH_PUBLIC_URL is an https:// address");
  return {
    publicUrl,
    secureCookies,
    /** Keys the stored hash of each session cookie. Changing it signs everyone out. */
    sessionKey,
    clientId: process.env.GITHUB_APP_CLIENT_ID ?? "",
    clientSecret: process.env.GITHUB_APP_CLIENT_SECRET ?? "",
    allowed: allowList(process.env.HEPH_ALLOWED_GITHUB_USERS),
    approvalKey: (process.env.HEPH_APPROVAL_KEY ?? "").length >= 32 ? process.env.HEPH_APPROVAL_KEY : undefined,
    fingerprintKey: (process.env.HEPH_FINGERPRINT_KEY ?? "").length >= 32 ? process.env.HEPH_FINGERPRINT_KEY : undefined,
    /** The ceiling on all spending in one UTC day. The worker enforces it; here it is only shown. */
    dailyLimitUsd: Number(process.env.HEPH_DAILY_BUDGET_USD) > 0 ? Number(process.env.HEPH_DAILY_BUDGET_USD) : 5,
    /** Where a brief's stories can be published. */
    repos: (process.env.HEPH_REPOS ?? "").split(",").map((r) => r.trim()).filter(Boolean),
  };
}
