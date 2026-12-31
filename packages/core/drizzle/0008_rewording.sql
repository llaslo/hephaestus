DROP INDEX "prds_one_approved_uq";--> statement-breakpoint
ALTER TABLE "prds" ADD COLUMN "changed_by_user_id" uuid;--> statement-breakpoint
ALTER TABLE "prds" ADD COLUMN "superseded_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "requests" ADD COLUMN "original_body" text;--> statement-breakpoint
ALTER TABLE "prds" ADD CONSTRAINT "prds_changed_by_user_id_users_id_fk" FOREIGN KEY ("changed_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "prds_one_approved_uq" ON "prds" USING btree ("request_id") WHERE approved_at is not null and superseded_at is null;