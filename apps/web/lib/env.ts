import "server-only";
import { allowList } from "@hephaestus/core";
import "./db"; // loads .env.local

/** Read on every call, so a change to the allow-list needs no rebuild. */
export function webEnv() {
  const publicUrl = (process.env.HEPH_PUBLIC_URL || "http://127.0.0.1:3000").replace(/\/$/, "");
  return {
    publicUrl,
    secureCookies: publicUrl.startsWith("https://"),
    clientId: process.env.GITHUB_APP_CLIENT_ID ?? "",
    clientSecret: process.env.GITHUB_APP_CLIENT_SECRET ?? "",
    allowed: allowList(process.env.HEPH_ALLOWED_GITHUB_USERS),
    approvalKey: (process.env.HEPH_APPROVAL_KEY ?? "").length >= 32 ? process.env.HEPH_APPROVAL_KEY : undefined,
  };
}
