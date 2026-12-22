CREATE TABLE "odoo_field_mappings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"concept" text NOT NULL,
	"model" text NOT NULL,
	"field" text NOT NULL,
	"confirmed_by" uuid,
	"confirmed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "odoo_records" (
	"workspace_id" uuid NOT NULL,
	"model" text NOT NULL,
	"odoo_id" integer NOT NULL,
	"data" jsonb NOT NULL,
	"odoo_write_date" timestamp with time zone,
	"synced_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "odoo_records_workspace_id_model_odoo_id_pk" PRIMARY KEY("workspace_id","model","odoo_id")
);
--> statement-breakpoint
CREATE TABLE "odoo_sync_state" (
	"workspace_id" uuid NOT NULL,
	"model" text NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"phase" text DEFAULT 'initial' NOT NULL,
	"last_id" integer DEFAULT 0 NOT NULL,
	"cursor" text,
	"started_at" text,
	"status" text DEFAULT 'idle' NOT NULL,
	"rows_total" integer DEFAULT 0 NOT NULL,
	"last_rows" integer DEFAULT 0 NOT NULL,
	"last_run_at" timestamp with time zone,
	"last_ok_at" timestamp with time zone,
	"last_error" text,
	"next_run_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "odoo_sync_state_workspace_id_model_pk" PRIMARY KEY("workspace_id","model")
);
--> statement-breakpoint
ALTER TABLE "odoo_field_mappings" ADD CONSTRAINT "odoo_field_mappings_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "odoo_records" ADD CONSTRAINT "odoo_records_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "odoo_sync_state" ADD CONSTRAINT "odoo_sync_state_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "odoo_field_mappings_uq" ON "odoo_field_mappings" USING btree ("workspace_id","concept");--> statement-breakpoint
CREATE INDEX "odoo_records_model_wd_idx" ON "odoo_records" USING btree ("workspace_id","model","odoo_write_date");