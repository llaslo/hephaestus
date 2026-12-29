ALTER TYPE "public"."request_status" ADD VALUE 'prd_approved';--> statement-breakpoint
CREATE TABLE "prds" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"request_id" uuid NOT NULL,
	"workflow_run_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"content" jsonb NOT NULL,
	"content_sha256" text NOT NULL,
	"writer_operation_id" uuid,
	"audit" jsonb,
	"audit_operation_id" uuid,
	"approved_at" timestamp with time zone,
	"approved_by_user_id" uuid,
	"approval_decision_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "requirements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"prd_id" uuid NOT NULL,
	"ref" text NOT NULL,
	"position" integer NOT NULL,
	"text" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "requests" ADD COLUMN "workflow" text DEFAULT 'refine' NOT NULL;--> statement-breakpoint
ALTER TABLE "requests" ADD COLUMN "submitted_by_user_id" uuid;--> statement-breakpoint
ALTER TABLE "prds" ADD CONSTRAINT "prds_request_id_requests_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."requests"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prds" ADD CONSTRAINT "prds_workflow_run_id_workflow_runs_id_fk" FOREIGN KEY ("workflow_run_id") REFERENCES "public"."workflow_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prds" ADD CONSTRAINT "prds_writer_operation_id_operations_id_fk" FOREIGN KEY ("writer_operation_id") REFERENCES "public"."operations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prds" ADD CONSTRAINT "prds_audit_operation_id_operations_id_fk" FOREIGN KEY ("audit_operation_id") REFERENCES "public"."operations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prds" ADD CONSTRAINT "prds_approved_by_user_id_users_id_fk" FOREIGN KEY ("approved_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prds" ADD CONSTRAINT "prds_approval_decision_id_decision_requests_id_fk" FOREIGN KEY ("approval_decision_id") REFERENCES "public"."decision_requests"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "requirements" ADD CONSTRAINT "requirements_prd_id_prds_id_fk" FOREIGN KEY ("prd_id") REFERENCES "public"."prds"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "prds_version_uq" ON "prds" USING btree ("request_id","version");--> statement-breakpoint
CREATE UNIQUE INDEX "prds_one_approved_uq" ON "prds" USING btree ("request_id") WHERE approved_at is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "requirements_ref_uq" ON "requirements" USING btree ("prd_id","ref");--> statement-breakpoint
ALTER TABLE "requests" ADD CONSTRAINT "requests_submitted_by_user_id_users_id_fk" FOREIGN KEY ("submitted_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;