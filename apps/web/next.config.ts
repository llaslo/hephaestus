import type { NextConfig } from "next";

const config: NextConfig = {
  // The DB driver must run on the server only.
  serverExternalPackages: ["postgres"],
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
      ],
    },
  ],
};

export default config;
