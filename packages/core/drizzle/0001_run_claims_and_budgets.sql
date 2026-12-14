ALTER TABLE "operations" ADD COLUMN "budget_usd" numeric(12, 6);--> statement-breakpoint
ALTER TABLE "workflow_runs" ADD COLUMN "claim_id" uuid;--> statement-breakpoint
ALTER TABLE "workflow_runs" ADD COLUMN "heartbeat_at" timestamp with time zone;--> statement-breakpoint
-- Runs left "running" by earlier versions have no owner or heartbeat; close them so the index can be built.
UPDATE "operations" SET "status" = 'failed_error', "ended_at" = now(), "cost_source" = 'unknown', "error" = 'abandoned before upgrade' WHERE "status" = 'running';--> statement-breakpoint
UPDATE "workflow_runs" SET "status" = 'failed', "ended_at" = now() WHERE "status" = 'running';--> statement-breakpoint
CREATE UNIQUE INDEX "workflow_runs_one_running_uq" ON "workflow_runs" USING btree ("story_id","workflow") WHERE status = 'running';