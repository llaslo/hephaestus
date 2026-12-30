CREATE TABLE "epics" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"request_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"title" text NOT NULL,
	"summary" text NOT NULL,
	"planner_operation_id" uuid,
	"story_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "requests" ALTER COLUMN "status" SET DATA TYPE text;--> statement-breakpoint
ALTER TABLE "requests" ALTER COLUMN "status" SET DEFAULT 'open'::text;--> statement-breakpoint
UPDATE "requests" SET "status" = 'writing' WHERE "status" = 'prd_approved';--> statement-breakpoint
DROP TYPE "public"."request_status";--> statement-breakpoint
CREATE TYPE "public"."request_status" AS ENUM('open', 'stories_ready', 'needs_human', 'rejected', 'writing', 'published');--> statement-breakpoint
ALTER TABLE "requests" ALTER COLUMN "status" SET DEFAULT 'open'::"public"."request_status";--> statement-breakpoint
ALTER TABLE "requests" ALTER COLUMN "status" SET DATA TYPE "public"."request_status" USING "status"::"public"."request_status";--> statement-breakpoint
ALTER TABLE "requests" ADD COLUMN "epic_id" uuid;--> statement-breakpoint
ALTER TABLE "requests" ADD COLUMN "path" text;--> statement-breakpoint
ALTER TABLE "requirements" ADD COLUMN "epic_id" uuid;--> statement-breakpoint
ALTER TABLE "stories" ADD COLUMN "kind" text DEFAULT 'story' NOT NULL;--> statement-breakpoint
ALTER TABLE "epics" ADD CONSTRAINT "epics_request_id_requests_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."requests"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "epics" ADD CONSTRAINT "epics_planner_operation_id_operations_id_fk" FOREIGN KEY ("planner_operation_id") REFERENCES "public"."operations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "epics" ADD CONSTRAINT "epics_story_id_stories_id_fk" FOREIGN KEY ("story_id") REFERENCES "public"."stories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "epics_position_uq" ON "epics" USING btree ("request_id","position");--> statement-breakpoint
ALTER TABLE "requests" ADD CONSTRAINT "requests_epic_id_epics_id_fk" FOREIGN KEY ("epic_id") REFERENCES "public"."epics"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "requirements" ADD CONSTRAINT "requirements_epic_id_epics_id_fk" FOREIGN KEY ("epic_id") REFERENCES "public"."epics"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "requests_epic_uq" ON "requests" USING btree ("epic_id") WHERE epic_id is not null and requirement_id is null;--> statement-breakpoint
CREATE INDEX "requirements_epic_idx" ON "requirements" USING btree ("epic_id");--> statement-breakpoint
ALTER TABLE "requests" ADD CONSTRAINT "requests_path_ck" CHECK ("requests"."path" in ('prd', 'epic'));--> statement-breakpoint
ALTER TABLE "stories" ADD CONSTRAINT "stories_kind_ck" CHECK ("stories"."kind" in ('story', 'epic'));