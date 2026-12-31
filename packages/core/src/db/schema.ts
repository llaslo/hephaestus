import { sql } from "drizzle-orm";
import type { SecretFingerprint } from "../gates/secrets.js";
import type { Prd, PrdAudit, StoryReview } from "../schemas.js";
import {
  pgTable,
  pgEnum,
  uuid,
  text,
  integer,
  numeric,
  timestamp,
  jsonb,
  bigint,
  boolean,
  check,
  index,
  uniqueIndex,
  primaryKey,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";

export const tierEnum = pgEnum("tier", ["haiku", "sonnet", "opus", "fable"]);

export const categoryEnum = pgEnum("operation_category", [
  "strategic_planning",
  "requirements",
  "story_writing",
  "architecture",
  "ui_ux_design",
  "test_generation",
  "code_generation",
  "verification",
  "pr_review",
  "refactor",
  "release",
  "triage",
]);

export const runtimeEnum = pgEnum("runtime", ["managed", "managed_self_hosted", "local", "actions", "messages"]);

export const operationStatusEnum = pgEnum("operation_status", [
  "running",
  "succeeded",
  "failed_gate",
  "failed_error",
  "cancelled",
  "blocked",
]);

export const runStatusEnum = pgEnum("workflow_run_status", [
  "queued",
  "running",
  "blocked",
  "succeeded",
  "failed",
  "cancelled",
]);

export const decisionStatusEnum = pgEnum("decision_status", ["open", "decided", "withdrawn"]);

export const STORY_KINDS = ["story", "epic"] as const;
export type StoryKind = (typeof STORY_KINDS)[number];

/** Mirror of a work item (GitHub issue today) the factory knows about. */
export const stories = pgTable(
  "stories",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ref: text("ref").notNull(), // e.g. github:owner/repo#12
    repo: text("repo").notNull(),
    number: integer("number").notNull(),
    title: text("title").notNull(),
    body: text("body").notNull().default(""),
    labels: jsonb("labels").$type<string[]>().notNull().default([]),
    state: text("state").notNull().default("open"),
    approved: boolean("approved").notNull().default(false),
    storyPoints: integer("story_points"),
    /** An epic is an issue too: the parent of its stories' issues. Nothing is ever built from one. */
    kind: text("kind").$type<StoryKind>().notNull().default("story"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("stories_ref_uq").on(t.ref), check("stories_kind_ck", sql`${t.kind} in ('story', 'epic')`)],
);

/** Someone who has signed in to the web app. Access is decided by the allow-list on every request. */
export const users = pgTable(
  "users",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    githubId: bigint("github_id", { mode: "number" }).notNull(),
    login: text("login").notNull(),
    name: text("name"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    lastSignedInAt: timestamp("last_signed_in_at", { withTimezone: true }).notNull().defaultNow(),
    /** The project this person last worked in: what the lists show and a new brief starts in. */
    currentProjectId: uuid("current_project_id").references((): AnyPgColumn => projects.id, { onDelete: "set null" }),
  },
  (t) => [uniqueIndex("users_github_id_uq").on(t.githubId)],
);

/**
 * A product that briefs are written for. Its description and context are background for the agents;
 * its repositories say what the product is made of. Everyone who can sign in sees every project.
 */
export const projects = pgTable(
  "projects",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    /** Detailed background about the product, in the owner's words. */
    context: text("context").notNull().default(""),
    /** The repository its epics and stories are published to, as issues. Null until someone chooses one. */
    issuesRepo: text("issues_repo"),
    /** Who created it. Null for the project made from the installation's settings. */
    ownerUserId: uuid("owner_user_id").references((): AnyPgColumn => users.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("projects_name_uq").on(sql`lower(${t.name})`)],
);

/** The GitHub repositories a project's product lives in. They describe the product; a story is not sent to one of them. */
export const projectRepos = pgTable(
  "project_repos",
  {
    projectId: uuid("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
    repo: text("repo").notNull(),
    position: integer("position").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.projectId, t.repo] })],
);

/** A signed-in browser. Only a hash of the cookie is stored (keyed with HEPH_SESSION_KEY when that is set), so a copy of this table signs no one in. */
export const sessions = pgTable(
  "sessions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tokenSha256: text("token_sha256").notNull(),
    userId: uuid("user_id").notNull().references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
  },
  (t) => [uniqueIndex("sessions_token_uq").on(t.tokenSha256)],
);

/**
 * open: waiting for a worker, or being worked on. The run says which.
 * writing: a brief whose epics are planned and whose stories are being written.
 * published: a brief whose stories are proposed issues.
 */
export const requestStatusEnum = pgEnum("request_status", ["open", "stories_ready", "needs_human", "rejected", "writing", "published"]);

/** Which workflow a request goes through. intake: a brief becomes a PRD. refine: one request becomes stories. */
export const REQUEST_WORKFLOWS = ["refine", "intake"] as const;
export type RequestWorkflow = (typeof REQUEST_WORKFLOWS)[number];

/** How a brief becomes stories. prd: a PRD a person approves, then epics, then stories. epic: one epic and its stories, with no PRD. */
export const BRIEF_PATHS = ["prd", "epic"] as const;
export type BriefPath = (typeof BRIEF_PATHS)[number];

/** Something a person asked for, before it is a story. Credentials are removed before it is stored. */
export const requests = pgTable(
  "requests",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    body: text("body").notNull(),
    /** The text as first written, once a person has reworded it. Null while the body is still that text. */
    originalBody: text("original_body"),
    /** Set while a spending limit holds this request's work back; cleared when a step may start again. */
    hold: jsonb("hold").$type<BudgetHold>(),
    source: text("source").notNull(), // e.g. "cli"
    workflow: text("workflow").$type<RequestWorkflow>().notNull().default("refine"),
    /** The project it belongs to. A request made from a brief belongs to the brief's project. */
    projectId: uuid("project_id").references((): AnyPgColumn => projects.id),
    /** Who submitted it, when that was a signed-in person. */
    submittedByUserId: uuid("submitted_by_user_id").references(() => users.id),
    /** Set on a request made from one requirement of an approved PRD: the requirement, and the brief it belongs to. */
    requirementId: uuid("requirement_id").references((): AnyPgColumn => requirements.id),
    parentRequestId: uuid("parent_request_id").references((): AnyPgColumn => requests.id),
    /** Set on the one request made for an epic that has no PRD behind it. That request has no requirement. */
    epicId: uuid("epic_id").references((): AnyPgColumn => epics.id),
    /** On a brief: the path a person confirmed. Null until they have. */
    path: text("path").$type<BriefPath>(),
    /** Where its stories will be published. */
    repo: text("repo"),
    status: requestStatusEnum("status").notNull().default("open"),
    /** Identify the removed credentials without storing them, so no later output can repeat one. */
    secretFingerprints: jsonb("secret_fingerprints").$type<SecretFingerprint[]>().notNull().default([]),
    /** Which HEPH_FINGERPRINT_KEY made them. Null when there are none. */
    secretKeyId: text("secret_key_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("requests_status_idx").on(t.status, t.createdAt),
    // One request per requirement, however often the fan-out runs.
    uniqueIndex("requests_requirement_uq").on(t.requirementId),
    index("requests_parent_idx").on(t.parentRequestId),
    index("requests_project_idx").on(t.projectId, t.createdAt),
    // An epic without a PRD gets one request, however often the fan-out runs.
    uniqueIndex("requests_epic_uq").on(t.epicId).where(sql`epic_id is not null and requirement_id is null`),
    check("requests_path_ck", sql`${t.path} in ('prd', 'epic')`),
  ],
);

/** One attempt to take a story or a request through its workflow. */
export const workflowRuns = pgTable(
  "workflow_runs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    storyId: uuid("story_id").references(() => stories.id),
    requestId: uuid("request_id").references(() => requests.id),
    workflow: text("workflow").notNull(), // e.g. "hello"
    stage: text("stage").notNull(),
    status: runStatusEnum("status").notNull().default("queued"),
    checkpoint: jsonb("checkpoint").$type<Record<string, unknown>>().notNull().default({}),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    /** Token of the worker that owns a running row. A worker that loses it must stop. */
    claimId: uuid("claim_id"),
    /** Refreshed while a worker owns the run; a running row with an old heartbeat is abandoned. */
    heartbeatAt: timestamp("heartbeat_at", { withTimezone: true }),
  },
  // The database, not a label or a queue, guarantees one live run per subject and workflow.
  (t) => [
    uniqueIndex("workflow_runs_one_running_uq").on(t.storyId, t.workflow).where(sql`status = 'running'`),
    uniqueIndex("workflow_runs_one_running_request_uq").on(t.requestId, t.workflow).where(sql`status = 'running'`),
    check("workflow_runs_one_subject", sql`num_nonnulls(${t.storyId}, ${t.requestId}) = 1`),
  ],
);

/** Effective-dated price list, USD per million tokens. */
export const modelPricing = pgTable(
  "model_pricing",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    model: text("model").notNull(),
    effectiveFrom: timestamp("effective_from", { withTimezone: true }).notNull(),
    inputPerMTok: numeric("input_per_mtok", { precision: 12, scale: 6 }).notNull(),
    outputPerMTok: numeric("output_per_mtok", { precision: 12, scale: 6 }).notNull(),
    cacheReadPerMTok: numeric("cache_read_per_mtok", { precision: 12, scale: 6 }).notNull(),
    cacheWrite5mPerMTok: numeric("cache_write_5m_per_mtok", { precision: 12, scale: 6 }).notNull(),
    cacheWrite1hPerMTok: numeric("cache_write_1h_per_mtok", { precision: 12, scale: 6 }).notNull(),
    /** Prompt length above which `longContextMultiplier` applies (Haiku 5.5: 100K). Null = flat. */
    longContextThreshold: integer("long_context_threshold"),
    longContextMultiplier: numeric("long_context_multiplier", { precision: 6, scale: 3 }),
    source: text("source").notNull(),
  },
  (t) => [index("model_pricing_model_idx").on(t.model, t.effectiveFrom)],
);

/** The ledger: one row per agent invocation. */
export const operations = pgTable(
  "operations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    parentOperationId: uuid("parent_operation_id"),
    workflowRunId: uuid("workflow_run_id").references(() => workflowRuns.id),
    storyRef: text("story_ref"),
    repo: text("repo"),
    persona: text("persona").notNull(),
    /** The persona's version, and a hash of its prompt text before variables are filled in. */
    promptVersion: integer("prompt_version"),
    promptSha256: text("prompt_sha256"),
    category: categoryEnum("category").notNull(),
    description: text("description").notNull(),
    model: text("model").notNull(),
    tier: tierEnum("tier").notNull(),
    runtime: runtimeEnum("runtime").notNull(),
    /** Which step of a multi-agent run this was, e.g. "f2-review-1". Retries are counted per step. */
    step: text("step"),
    attempt: integer("attempt").notNull().default(1),
    escalationLevel: integer("escalation_level").notNull().default(0),
    externalId: text("external_id"), // Managed Agents session id, container id, Actions run id
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    durationMs: integer("duration_ms"),
    sessionRuntimeMs: integer("session_runtime_ms"),
    inputTokens: integer("input_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    cacheReadTokens: integer("cache_read_tokens").notNull().default(0),
    cacheWrite5mTokens: integer("cache_write_5m_tokens").notNull().default(0),
    cacheWrite1hTokens: integer("cache_write_1h_tokens").notNull().default(0),
    /** Authoritative cost: provider-reported where available, else computed. */
    costUsd: numeric("cost_usd", { precision: 12, scale: 6 }).notNull().default("0"),
    /** Our own computation from tokens x pricing, kept for cross-checking. */
    computedCostUsd: numeric("computed_cost_usd", { precision: 12, scale: 6 }),
    costSource: text("cost_source"), // "provider" | "computed" (including a provider figure refined below a cent) | "unknown" (usage was lost; cost_usd is 0)
    /** The most this operation was allowed to spend. Counts against budgets while its cost is unknown. */
    budgetUsd: numeric("budget_usd", { precision: 12, scale: 6 }),
    pricingId: uuid("pricing_id").references(() => modelPricing.id),
    status: operationStatusEnum("status").notNull().default("running"),
    gate: text("gate"),
    gateVerdict: jsonb("gate_verdict").$type<Record<string, unknown>>(),
    artifacts: jsonb("artifacts").$type<Record<string, unknown>>().notNull().default({}),
    error: text("error"),
  },
  (t) => [
    index("operations_story_idx").on(t.storyRef),
    index("operations_started_idx").on(t.startedAt),
    index("operations_run_idx").on(t.workflowRunId),
  ],
);

/** Every draft of every story a request turned into. A new round is a new row. */
export const storyDrafts = pgTable(
  "story_drafts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    requestId: uuid("request_id").notNull().references(() => requests.id),
    workflowRunId: uuid("workflow_run_id").notNull().references(() => workflowRuns.id),
    /** Position in the features triage found, from 0. */
    featureIndex: integer("feature_index").notNull(),
    round: integer("round").notNull(),
    role: text("role").notNull(),
    feature: text("feature").notNull(),
    body: text("body").notNull(),
    /** Null for a story a person wrote or edited. */
    writerOperationId: uuid("writer_operation_id").references(() => operations.id),
    /** Null until the draft has been reviewed. */
    review: jsonb("review").$type<StoryReview>(),
    reviewOperationId: uuid("review_operation_id").references(() => operations.id),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    /** Set when a person approved the story, rather than the reviewer. */
    approvedByUserId: uuid("approved_by_user_id").references(() => users.id),
    /** The issue this story was published as. */
    storyId: uuid("story_id").references(() => stories.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("story_drafts_round_uq").on(t.workflowRunId, t.featureIndex, t.round), index("story_drafts_request_idx").on(t.requestId)],
);

/**
 * Every version of a brief's PRD. An agent's draft is a new row; so is a person's edit when they approve.
 * At most one version per request is approved.
 */
export const prds = pgTable(
  "prds",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    requestId: uuid("request_id").notNull().references(() => requests.id),
    workflowRunId: uuid("workflow_run_id").notNull().references(() => workflowRuns.id),
    /** Counts from 1 within the request. */
    version: integer("version").notNull(),
    content: jsonb("content").$type<Prd>().notNull(),
    /** Hash of the content, so an approval names exactly what was approved. */
    contentSha256: text("content_sha256").notNull(),
    /** Null for a version a person edited. */
    writerOperationId: uuid("writer_operation_id").references(() => operations.id),
    /** Null until the Requirements Auditor has read this version. */
    audit: jsonb("audit").$type<PrdAudit>(),
    auditOperationId: uuid("audit_operation_id").references(() => operations.id),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    approvedByUserId: uuid("approved_by_user_id").references(() => users.id),
    /** The signed decision that approved it. */
    approvalDecisionId: uuid("approval_decision_id").references((): AnyPgColumn => decisionRequests.id),
    /** Set on a version made by a person rewording a requirement of the approved PRD: who reworded it. */
    changedByUserId: uuid("changed_by_user_id").references(() => users.id),
    /** Set on an approved version when a later version was approved in its place. Its requirements no longer count. */
    supersededAt: timestamp("superseded_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("prds_version_uq").on(t.requestId, t.version),
    // One PRD is in force at a time. Earlier approved versions are kept, marked as superseded.
    uniqueIndex("prds_one_approved_uq").on(t.requestId).where(sql`approved_at is not null and superseded_at is null`),
  ],
);

/** The requirements of an approved PRD, one row each, so stories can point at the one they came from. */
export const requirements = pgTable(
  "requirements",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    prdId: uuid("prd_id").notNull().references(() => prds.id),
    /** As written in the PRD: R1, R2, ... */
    ref: text("ref").notNull(),
    /** Order within the PRD, from 0. */
    position: integer("position").notNull(),
    text: text("text").notNull(),
    /** The epic it was grouped into. Null until the epics are planned. */
    epicId: uuid("epic_id").references((): AnyPgColumn => epics.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("requirements_ref_uq").on(t.prdId, t.ref), index("requirements_epic_idx").on(t.epicId)],
);

/**
 * A brief's epics: each is the parent of a handful of stories. With a PRD, an epic groups some of its
 * requirements. Without one, the brief has a single epic.
 */
export const epics = pgTable(
  "epics",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** The brief. */
    requestId: uuid("request_id").notNull().references(() => requests.id),
    /** Order within the brief, from 0. */
    position: integer("position").notNull(),
    title: text("title").notNull(),
    summary: text("summary").notNull(),
    plannerOperationId: uuid("planner_operation_id").references(() => operations.id),
    /** The issue this epic was published as. */
    storyId: uuid("story_id").references(() => stories.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("epics_position_uq").on(t.requestId, t.position)],
);

export const decisionRequests = pgTable("decision_requests", {
  id: uuid("id").primaryKey().defaultRandom(),
  /** Null when the question is about a request that has no story yet. */
  storyRef: text("story_ref"),
  requestId: uuid("request_id").references(() => requests.id),
  workflowRunId: uuid("workflow_run_id").references(() => workflowRuns.id),
  raisedByOperationId: uuid("raised_by_operation_id").references(() => operations.id),
  type: text("type").notNull(),
  severity: text("severity").notNull().default("blocking"),
  question: text("question").notNull(),
  context: jsonb("context").$type<Record<string, unknown>>().notNull().default({}),
  options: jsonb("options").$type<{ key: string; label: string; impact?: string }[]>().notNull(),
  recommendation: text("recommendation"),
  status: decisionStatusEnum("status").notNull().default("open"),
  decision: text("decision"),
  decidedBy: text("decided_by"),
  decidedByUserId: uuid("decided_by_user_id").references(() => users.id),
  /** What the person decided, exactly as the worker will apply it. */
  payload: jsonb("payload").$type<Record<string, unknown>>(),
  /** HMAC over the decision, its author and its payload, made with HEPH_APPROVAL_KEY. */
  signature: text("signature"),
  /** Set when a worker applied the decision. A decision is applied once. */
  consumedAt: timestamp("consumed_at", { withTimezone: true }),
  slaHours: integer("sla_hours").notNull().default(24),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  decidedAt: timestamp("decided_at", { withTimezone: true }),
});

/** A spending limit that held work back, kept with the request so a person can be told which one. */
export interface BudgetHold {
  subject: "installation" | "project" | "user" | "brief";
  period: "day" | "week" | "month" | "total";
  /** The project's name or the person's login. Null for the installation and for a brief. */
  name: string | null;
  subjectId: string | null;
  limitUsd: number;
  /** Spent or set aside when the work was held, and what the next step could have cost. */
  committedUsd: number;
  nextUsd: number;
  at: string;
  /** When the period ends and the limit starts again. Null for a brief's total. */
  resumesAt: string | null;
}

/**
 * A spending limit for a project or a person over a period, or for one brief in total. Every limit that
 * applies to a piece of work is checked, and the lowest wins. `managed` is for a limit a manager sets,
 * which its subject cannot change: none is made yet, and it would be one more row beside the person's own.
 */
export const budgets = pgTable(
  "budgets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "cascade" }),
    userId: uuid("user_id").references((): AnyPgColumn => users.id, { onDelete: "cascade" }),
    requestId: uuid("request_id").references(() => requests.id, { onDelete: "cascade" }),
    period: text("period").$type<BudgetHold["period"]>().notNull(),
    limitUsd: numeric("limit_usd", { precision: 12, scale: 2 }).notNull(),
    managed: boolean("managed").notNull().default(false),
    setByUserId: uuid("set_by_user_id").references((): AnyPgColumn => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("budgets_one_subject", sql`num_nonnulls(${t.projectId}, ${t.userId}, ${t.requestId}) = 1`),
    check("budgets_period", sql`(${t.requestId} is not null and ${t.period} = 'total') or (${t.requestId} is null and ${t.period} in ('day', 'week', 'month'))`),
    check("budgets_limit_positive", sql`${t.limitUsd} > 0`),
    uniqueIndex("budgets_project_uq").on(t.projectId, t.period, t.managed).where(sql`project_id is not null`),
    uniqueIndex("budgets_user_uq").on(t.userId, t.period, t.managed).where(sql`user_id is not null`),
    uniqueIndex("budgets_request_uq").on(t.requestId, t.managed).where(sql`request_id is not null`),
  ],
);

export type Budget = typeof budgets.$inferSelect;
export type Operation = typeof operations.$inferSelect;
export type NewOperation = typeof operations.$inferInsert;
export type Story = typeof stories.$inferSelect;
export type User = typeof users.$inferSelect;
export type Project = typeof projects.$inferSelect;
export type DecisionRequest = typeof decisionRequests.$inferSelect;
export type Request = typeof requests.$inferSelect;
export type StoryDraft = typeof storyDrafts.$inferSelect;
export type PrdVersion = typeof prds.$inferSelect;
export type Requirement = typeof requirements.$inferSelect;
export type Epic = typeof epics.$inferSelect;
export type ModelPricing = typeof modelPricing.$inferSelect;
