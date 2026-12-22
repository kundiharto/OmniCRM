CREATE TABLE "auto_events" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"table_name" text NOT NULL,
	"op" text NOT NULL,
	"row_id" text,
	"old_row" jsonb,
	"new_row" jsonb,
	"changed" text[] DEFAULT '{}'::text[] NOT NULL,
	"run_ctx" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"claimed_at" timestamp with time zone,
	"processed_at" timestamp with time zone,
	"attempts" integer DEFAULT 0 NOT NULL,
	"error" text
);
--> statement-breakpoint
CREATE TABLE "auto_rules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"active" boolean DEFAULT false NOT NULL,
	"model" text NOT NULL,
	"trigger" text NOT NULL,
	"trigger_fields" text[] DEFAULT '{}'::text[] NOT NULL,
	"before_filter" jsonb,
	"filter" jsonb,
	"time" jsonb,
	"webhook_token" text,
	"webhook_secret_enc" text,
	"webhook_lookup" jsonb,
	"actions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"on_error" text DEFAULT 'stop' NOT NULL,
	"cooldown_minutes" integer DEFAULT 0 NOT NULL,
	"max_runs_per_hour" integer DEFAULT 500 NOT NULL,
	"paused_reason" text,
	"recipe" text,
	"sort_order" integer DEFAULT 100 NOT NULL,
	"run_count" integer DEFAULT 0 NOT NULL,
	"fail_count" integer DEFAULT 0 NOT NULL,
	"last_run_at" timestamp with time zone,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "auto_rules_webhook_token_unique" UNIQUE("webhook_token")
);
--> statement-breakpoint
CREATE TABLE "auto_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"rule_id" uuid NOT NULL,
	"model" text NOT NULL,
	"record_id" text,
	"trigger" text NOT NULL,
	"status" text DEFAULT 'running' NOT NULL,
	"steps" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"step_index" integer DEFAULT 0 NOT NULL,
	"resume_at" timestamp with time zone,
	"ctx" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"chain" text DEFAULT '' NOT NULL,
	"error" text,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "auto_rules" ADD CONSTRAINT "auto_rules_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "auto_runs" ADD CONSTRAINT "auto_runs_rule_id_auto_rules_id_fk" FOREIGN KEY ("rule_id") REFERENCES "public"."auto_rules"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "auto_events_pending_idx" ON "auto_events" USING btree ("processed_at","id");--> statement-breakpoint
CREATE INDEX "auto_rules_lookup_idx" ON "auto_rules" USING btree ("workspace_id","model","active");--> statement-breakpoint
CREATE INDEX "auto_runs_rule_idx" ON "auto_runs" USING btree ("rule_id","started_at");--> statement-breakpoint
CREATE INDEX "auto_runs_ws_idx" ON "auto_runs" USING btree ("workspace_id","started_at");--> statement-breakpoint
CREATE INDEX "auto_runs_resume_idx" ON "auto_runs" USING btree ("status","resume_at");