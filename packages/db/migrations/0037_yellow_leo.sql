ALTER TABLE "tasks" ADD COLUMN "source_system" text;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "source_model" text;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "source_ref" text;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "source_url" text;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "department_id" uuid;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "workflow_status" text;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "sla_due_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_department_id_divisions_id_fk" FOREIGN KEY ("department_id") REFERENCES "public"."divisions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "tasks_dept_idx" ON "tasks" USING btree ("workspace_id","department_id");