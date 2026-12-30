import type { NextConfig } from "next";
import { config as loadEnv } from "dotenv";
import { join } from "node:path";

// The same file lib/db.ts reads; this one runs first, when the server starts.
loadEnv({ path: join(process.cwd(), "../../.env.local"), quiet: true });

const config: NextConfig = {
  // The DB driver must run on the server only.
  serverExternalPackages: ["postgres"],
  // The signed-in user sits at the bottom left, where the development indicator would cover them.
  devIndicators: { position: "bottom-right" },
  headers: async () => [
    {
      source: "/:path*",
      headers: [
        // No other site may show these pages in a frame, where it could trick someone into clicking Approve.
        { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
        { key: "X-Frame-Options", value: "DENY" },
        { key: "X-Content-Type-Options", value: "nosniff" },
        // Not "no-referrer": that blanks the Origin header Next.js checks on every form.
        { key: "Referrer-Policy", value: "same-origin" },
        // Once hosted, a browser that has been here must never come back over plain http, where the session cookie is not sent
        // and a sign-in could be intercepted. Not sent for an address on this machine, which has no certificate.
        ...((process.env.HEPH_PUBLIC_URL ?? "").startsWith("https://") ? [{ key: "Strict-Transport-Security", value: "max-age=31536000" }] : []),
      ],
    },
  ],
};

export default config;
