import { z } from "zod";
import { OPERATION_CATEGORIES } from "./router.js";
import { TIERS } from "./models.js";
import { RUNTIMES } from "./placement.js";

/** What a persona returns. How each one is written and checked is in outputs.ts. */
export const OUTPUT_NAMES = ["change_proposal", "triage", "story", "story_review", "intake", "prd_audit", "epics", "sizing", "explanation"] as const;
export type OutputName = (typeof OUTPUT_NAMES)[number];

const PersonaFields = z.strictObject({
  name: z.string().min(1),
  version: z.number().int().positive(),
  category: z.enum(OPERATION_CATEGORIES),
  defaultTier: z.enum(TIERS).optional(),
  runtime: z.enum(RUNTIMES).optional(),
  maxTurns: z.number().int().positive().default(20),
  budgetUsd: z.number().positive().default(0.5),
  timeoutSeconds: z.number().int().positive().default(900),
  tools: z.array(z.string()).default([]),
  /** Most tokens one Messages API call may write, thinking included. The budget can lower it. */
  maxOutputTokens: z.number().int().positive().default(16_000),
  /** Fixed instructions, sent as the system prompt. The flow builds the user message. */
  system: z.string().min(1).optional(),
  /** Or: a prompt file with {{variables}}, sent as a single user message with no system prompt. */
  prompt: z.string().min(1).optional(),
  output: z.enum(OUTPUT_NAMES),
});

/** A persona definition, stored as factory/agents/<name>.yaml. */
export const PersonaSchema = PersonaFields.superRefine((p, ctx) => {
  const reject = (message: string) => ctx.addIssue({ code: "custom", message });
  if ((p.system === undefined) === (p.prompt === undefined)) reject("set exactly one of system and prompt");
  if (p.runtime === "messages" && p.tools.length) reject("the messages runtime has no tools");
  // Other runtimes add their own system prompt, which would change an evaluated prompt.
  if (p.prompt !== undefined && p.runtime !== "messages") reject("a prompt file needs runtime: messages");
});

export type Persona = z.infer<typeof PersonaFields> & {
  /** Text of the `prompt` file, filled in by loadPersonas. */
  promptTemplate?: string;
};

/** Output of the Phase 0 "hello" persona: a small change proposal. */
export const ChangeProposalSchema = z.object({
  summary: z.string().min(1).max(2000),
  files: z
    .array(
      z.object({
        path: z
          .string()
          .min(1)
          .refine((p) => !p.startsWith("/") && !p.split("/").includes(".."), "path must be relative and inside the repo"),
        content: z.string(),
      }),
    )
    .min(1)
    .max(20),
  claims: z.object({
    filesChanged: z.array(z.string()),
    acceptanceCriteriaMet: z.array(z.string()).default([]),
  }),
});
export type ChangeProposal = z.infer<typeof ChangeProposalSchema>;

const text = z.string().trim().min(1);

export const HUMAN_REASONS = ["vague", "conflict", "security", "out-of-scope"] as const;

/** Route for one feature request: build it, split it, or stop for a person. */
export const TriageSchema = z.discriminatedUnion("decision", [
  z.object({ decision: z.literal("ready"), role: text, features: z.array(text).length(1), reason: text }),
  z.object({ decision: z.literal("split"), role: text, features: z.array(text).min(2), reason: text }),
  z.object({ decision: z.literal("needs-human"), human_reason: z.enum(HUMAN_REASONS), reason: text }),
]);
export type Triage = z.infer<typeof TriageSchema>;

const storyFinding = z.object({
  type: z.enum(["invention", "coverage", "unmet-condition", "secret", "format", "judgment", "source"]),
  detail: z.string(),
});

/** Adversarial review of a story against the request it was written from. */
export const StoryReviewSchema = z.discriminatedUnion("verdict", [
  z.object({ verdict: z.literal("approve"), findings: z.array(storyFinding).length(0) }),
  z.object({ verdict: z.literal("revise"), findings: z.array(storyFinding).min(1) }),
  z.object({ verdict: z.literal("escalate"), findings: z.array(storyFinding).min(1) }),
]);
export type StoryReview = z.infer<typeof StoryReviewSchema>;

export const MAX_QUESTIONS = 5;

/**
 * A product requirements document: what a person approves before any story is written.
 * Each requirement is a standalone request that triage can route on its own.
 */
export const PrdSchema = z.object({
  title: text.max(120),
  problem: text.max(1500),
  users: z.array(text.max(80)).min(1).max(10),
  requirements: z.array(z.object({ id: z.string().regex(/^R[1-9]\d*$/, "must look like R1"), text: text.max(1000) })).min(1).max(30),
  out_of_scope: z.array(text.max(500)).max(20),
  /** What nobody has decided yet. Unknowns go here, and are never filled in by an agent. */
  open_questions: z.array(text.max(500)).max(20),
});
export type Prd = z.infer<typeof PrdSchema>;

/** The Intake Analyst either asks what it must know first, or drafts the PRD. */
export const IntakeSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("ask"), questions: z.array(text.max(500)).min(1).max(MAX_QUESTIONS) }),
  z.object({ action: z.literal("draft"), prd: PrdSchema }),
]);
export type Intake = z.infer<typeof IntakeSchema>;

const prdFinding = z.object({
  type: z.enum(["invention", "coverage", "conflict", "ambiguity", "security"]),
  detail: text,
});

/** Adversarial audit of a PRD against the brief it was written from. */
export const PrdAuditSchema = z.discriminatedUnion("verdict", [
  z.object({ verdict: z.literal("approve"), findings: z.array(prdFinding).length(0) }),
  z.object({ verdict: z.literal("revise"), findings: z.array(prdFinding).min(1) }),
]);
export type PrdAudit = z.infer<typeof PrdAuditSchema>;

export const EPIC_TITLE_MAX = 120;

/**
 * A brief's epics. With a PRD, each epic groups some of its requirements by their IDs. Without one,
 * there is a single epic and `requirements` is empty. gates/epics.ts checks which of the two it is.
 */
export const EpicPlanSchema = z.object({
  epics: z
    .array(
      z.object({
        title: text.max(EPIC_TITLE_MAX),
        summary: text.max(1000),
        requirements: z.array(z.string().regex(/^R[1-9]\d*$/, "must look like R1")).max(30),
      }),
    )
    .min(1)
    .max(30),
});
export type EpicPlan = z.infer<typeof EpicPlanSchema>;

/**
 * A suggestion for which path a brief should take: a PRD first, or straight to one epic and its stories.
 * A person confirms or switches it, so the reason is written for them.
 */
export const SizingSchema = z.object({ path: z.enum(["prd", "epic"]), reason: text.max(500) });
export type Sizing = z.infer<typeof SizingSchema>;

/** What can be wrong with what a person wrote, as a short label for them. */
export const PROBLEM_KINDS = ["unmeasurable", "vague", "conflict", "no_actor", "missing_detail", "not_a_feature", "security"] as const;
export const MAX_PROBLEMS = 5;

/**
 * Why work stopped, for the person who must fix it. `quote` is copied from their own text, or empty when
 * something is missing altogether. An example is a wording to use in place of the quote, or a sentence to add
 * when the quote is empty; for a question about a brief, it is an example answer. Examples may hold details
 * the explainer made up: a person chooses one and edits it, and nothing is used unless they do.
 */
export const ExplanationSchema = z.object({
  problems: z
    .array(
      z.object({
        quote: z.string().trim().max(300),
        kind: z.enum(PROBLEM_KINDS),
        explanation: text.max(400),
        examples: z.array(text.max(400)).min(2).max(3),
      }),
    )
    .min(1)
    .max(MAX_PROBLEMS),
});
export type Explanation = z.infer<typeof ExplanationSchema>;

/**
 * Agents return their structured result as the LAST ```json fenced block in their final message.
 * Returns null when no block is found or the JSON does not parse.
 */
export function extractJsonBlock(text: string): unknown | null {
  const blocks = [...text.matchAll(/```json\s*\n([\s\S]*?)\n```/g)];
  const last = blocks.at(-1)?.[1];
  if (last === undefined) return null;
  try {
    return JSON.parse(last);
  } catch {
    return null;
  }
}
