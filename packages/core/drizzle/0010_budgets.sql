-- Nothing ever wrote to this table in its first shape.
DELETE FROM "budgets";--> statement-breakpoint
ALTER TABLE "budgets" ADD COLUMN "project_id" uuid;--> statement-breakpoint
ALTER TABLE "budgets" ADD COLUMN "user_id" uuid;--> statement-breakpoint
ALTER TABLE "budgets" ADD COLUMN "request_id" uuid;--> statement-breakpoint
ALTER TABLE "budgets" ADD COLUMN "period" text NOT NULL;--> statement-breakpoint
ALTER TABLE "budgets" ADD COLUMN "managed" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "budgets" ADD COLUMN "set_by_user_id" uuid;--> statement-breakpoint
ALTER TABLE "budgets" ADD COLUMN "updated_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "requests" ADD COLUMN "hold" jsonb;--> statement-breakpoint
ALTER TABLE "budgets" ADD CONSTRAINT "budgets_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "budgets" ADD CONSTRAINT "budgets_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "budgets" ADD CONSTRAINT "budgets_request_id_requests_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."requests"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "budgets" ADD CONSTRAINT "budgets_set_by_user_id_users_id_fk" FOREIGN KEY ("set_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "budgets_project_uq" ON "budgets" USING btree ("project_id","period","managed") WHERE project_id is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "budgets_user_uq" ON "budgets" USING btree ("user_id","period","managed") WHERE user_id is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "budgets_request_uq" ON "budgets" USING btree ("request_id","managed") WHERE request_id is not null;--> statement-breakpoint
ALTER TABLE "budgets" DROP COLUMN "scope";--> statement-breakpoint
ALTER TABLE "budgets" ADD CONSTRAINT "budgets_one_subject" CHECK (num_nonnulls("budgets"."project_id", "budgets"."user_id", "budgets"."request_id") = 1);--> statement-breakpoint
ALTER TABLE "budgets" ADD CONSTRAINT "budgets_period" CHECK (("budgets"."request_id" is not null and "budgets"."period" = 'total') or ("budgets"."request_id" is null and "budgets"."period" in ('day', 'week', 'month')));--> statement-breakpoint
ALTER TABLE "budgets" ADD CONSTRAINT "budgets_limit_positive" CHECK ("budgets"."limit_usd" > 0);