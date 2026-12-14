CREATE TYPE "public"."request_status" AS ENUM('open', 'stories_ready', 'needs_human');--> statement-breakpoint
CREATE TABLE "requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"body" text NOT NULL,
	"source" text NOT NULL,
	"repo" text,
	"status" "request_status" DEFAULT 'open' NOT NULL,
	"secret_fingerprints" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"secret_key_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "story_drafts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"request_id" uuid NOT NULL,
	"workflow_run_id" uuid NOT NULL,
	"feature_index" integer NOT NULL,
	"round" integer NOT NULL,
	"role" text NOT NULL,
	"feature" text NOT NULL,
	"body" text NOT NULL,
	"writer_operation_id" uuid NOT NULL,
	"review" jsonb,
	"review_operation_id" uuid,
	"approved_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "decision_requests" ALTER COLUMN "story_ref" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "workflow_runs" ALTER COLUMN "story_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "decision_requests" ADD COLUMN "request_id" uuid;--> statement-breakpoint
ALTER TABLE "operations" ADD COLUMN "step" text;--> statement-breakpoint
ALTER TABLE "workflow_runs" ADD COLUMN "request_id" uuid;--> statement-breakpoint
ALTER TABLE "story_drafts" ADD CONSTRAINT "story_drafts_request_id_requests_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."requests"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "story_drafts" ADD CONSTRAINT "story_drafts_workflow_run_id_workflow_runs_id_fk" FOREIGN KEY ("workflow_run_id") REFERENCES "public"."workflow_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "story_drafts" ADD CONSTRAINT "story_drafts_writer_operation_id_operations_id_fk" FOREIGN KEY ("writer_operation_id") REFERENCES "public"."operations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "story_drafts" ADD CONSTRAINT "story_drafts_review_operation_id_operations_id_fk" FOREIGN KEY ("review_operation_id") REFERENCES "public"."operations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "requests_status_idx" ON "requests" USING btree ("status","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "story_drafts_round_uq" ON "story_drafts" USING btree ("workflow_run_id","feature_index","round");--> statement-breakpoint
CREATE INDEX "story_drafts_request_idx" ON "story_drafts" USING btree ("request_id");--> statement-breakpoint
ALTER TABLE "decision_requests" ADD CONSTRAINT "decision_requests_request_id_requests_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."requests"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workflow_runs" ADD CONSTRAINT "workflow_runs_request_id_requests_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."requests"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "workflow_runs_one_running_request_uq" ON "workflow_runs" USING btree ("request_id","workflow") WHERE status = 'running';--> statement-breakpoint
ALTER TABLE "workflow_runs" ADD CONSTRAINT "workflow_runs_one_subject" CHECK (num_nonnulls("workflow_runs"."story_id", "workflow_runs"."request_id") = 1);--> statement-breakpoint
-- Retries are now counted per step; a hello run that is paused during the upgrade must keep its count.
UPDATE "operations" SET "step" = 'build' WHERE "persona" = 'hello';
