import { z } from "zod";
import { allowList } from "./auth.js";
import { RUNTIMES } from "./placement.js";

const csv = z
  .string()
  .default("")
  .transform((s) =>
    s
      .split(",")
      .map((x) => x.trim())
      .filter(Boolean),
  );

/** Optional, but at least 32 characters when set. */
const secretKey = z
  .string()
  .optional()
  .transform((s) => s || undefined)
  .refine((s) => s === undefined || s.length >= 32, "must be at least 32 characters");

export const ConfigSchema = z.object({
  DATABASE_URL: z.string().url(),
  ANTHROPIC_API_KEY: z.string().min(1),
  MANAGED_ENVIRONMENT_ID: z.string().optional(),
  GITHUB_APP_ID: z.string().min(1),
  GITHUB_APP_PRIVATE_KEY_PATH: z.string().min(1),
  HEPH_REPOS: csv,
  HEPH_PINNED_REPOS: csv,
  HEPH_APPROVED_LABEL: z.string().default("factory:approved"),
  /** Put on the issues the factory proposes. A person swaps it for the approved label. */
  HEPH_PROPOSED_LABEL: z.string().min(1).default("factory:proposed"),
  /** Put on an epic's issue, beside the proposed label. An issue that carries it is never built, whatever else it carries. */
  HEPH_EPIC_LABEL: z.string().min(1).default("factory:epic"),
  HEPH_POLL_SECONDS: z.coerce.number().int().positive().default(60),
  HEPH_DEFAULT_RUNTIME: z.enum(RUNTIMES).default("managed"),
  HEPH_MAX_LOCAL_WAIT_SECONDS: z.coerce.number().int().nonnegative().default(300),
  LOCAL_RUNNER_SLOTS: z.coerce.number().int().nonnegative().default(2),
  LOCAL_RUNNER_IMAGE: z.string().default("hephaestus-runner"),
  /** Keys the fingerprints of credentials removed from requests. Keep it out of the database. */
  HEPH_FINGERPRINT_KEY: secretKey,
  /** Signs each human decision, so the worker applies only what a signed-in person approved. */
  HEPH_APPROVAL_KEY: secretKey,
  /** The worker checks it again before acting on an answer. */
  HEPH_ALLOWED_GITHUB_USERS: z.string().optional().transform((s, ctx) => {
    try {
      return allowList(s);
    } catch (err) {
      ctx.addIssue({ code: "custom", message: (err as Error).message.replace(/^\w+: /, "") });
      return z.NEVER;
    }
  }),
  HEPH_DAILY_BUDGET_USD: z.coerce.number().positive().default(5),
  HEPH_RUN_BUDGET_USD: z.coerce.number().positive().default(1),
});
export type Config = z.infer<typeof ConfigSchema>;

/** Publishing must never approve: an issue proposed with the approved label would be built without a person's say. */
const checked = ConfigSchema.refine((c) => c.HEPH_PROPOSED_LABEL !== c.HEPH_APPROVED_LABEL, {
  path: ["HEPH_PROPOSED_LABEL"],
  message: "must differ from HEPH_APPROVED_LABEL",
})
  // The epic label is what keeps an epic from being built, so it cannot double as either of the others.
  .refine((c) => c.HEPH_EPIC_LABEL !== c.HEPH_APPROVED_LABEL && c.HEPH_EPIC_LABEL !== c.HEPH_PROPOSED_LABEL, {
    path: ["HEPH_EPIC_LABEL"],
    message: "must differ from HEPH_APPROVED_LABEL and HEPH_PROPOSED_LABEL",
  });

/** Validate env at startup; fail fast with every problem listed. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = checked.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  ${i.path.join(".")}: ${i.message}`).join("\n");
    throw new Error(`Invalid configuration (.env.local):\n${issues}`);
  }
  return parsed.data;
}
