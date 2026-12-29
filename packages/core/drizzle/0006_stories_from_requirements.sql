ALTER TYPE "public"."request_status" ADD VALUE 'published';--> statement-breakpoint
ALTER TABLE "requests" ADD COLUMN "requirement_id" uuid;--> statement-breakpoint
ALTER TABLE "requests" ADD COLUMN "parent_request_id" uuid;--> statement-breakpoint
ALTER TABLE "story_drafts" ADD COLUMN "story_id" uuid;--> statement-breakpoint
ALTER TABLE "requests" ADD CONSTRAINT "requests_requirement_id_requirements_id_fk" FOREIGN KEY ("requirement_id") REFERENCES "public"."requirements"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "requests" ADD CONSTRAINT "requests_parent_request_id_requests_id_fk" FOREIGN KEY ("parent_request_id") REFERENCES "public"."requests"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "story_drafts" ADD CONSTRAINT "story_drafts_story_id_stories_id_fk" FOREIGN KEY ("story_id") REFERENCES "public"."stories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "requests_requirement_uq" ON "requests" USING btree ("requirement_id");--> statement-breakpoint
CREATE INDEX "requests_parent_idx" ON "requests" USING btree ("parent_request_id");