ALTER TYPE "public"."runtime" ADD VALUE 'messages';--> statement-breakpoint
ALTER TABLE "operations" ADD COLUMN "prompt_version" integer;--> statement-breakpoint
ALTER TABLE "operations" ADD COLUMN "prompt_sha256" text;