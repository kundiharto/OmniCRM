CREATE TABLE "odoo_call_log" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"connection_id" uuid,
	"kind" text DEFAULT 'read' NOT NULL,
	"model" text,
	"method" text NOT NULL,
	"rows" integer,
	"duration_ms" integer NOT NULL,
	"ok" boolean NOT NULL,
	"error" text,
	"attempts" integer DEFAULT 1 NOT NULL,
	"actor_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "odoo_connections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"name" text DEFAULT 'Odoo' NOT NULL,
	"base_url" text NOT NULL,
	"db_name" text NOT NULL,
	"login" text NOT NULL,
	"secret_enc" text,
	"mode" text DEFAULT 'read_only' NOT NULL,
	"allow_private_host" boolean DEFAULT false NOT NULL,
	"min_interval_ms" integer DEFAULT 250 NOT NULL,
	"version" text,
	"status" text DEFAULT 'untested' NOT NULL,
	"last_tested_at" timestamp with time zone,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "odoo_discoveries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"connection_id" uuid NOT NULL,
	"report" jsonb NOT NULL,
	"actor_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "odoo_call_log" ADD CONSTRAINT "odoo_call_log_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "odoo_call_log" ADD CONSTRAINT "odoo_call_log_connection_id_odoo_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."odoo_connections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "odoo_connections" ADD CONSTRAINT "odoo_connections_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "odoo_discoveries" ADD CONSTRAINT "odoo_discoveries_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "odoo_discoveries" ADD CONSTRAINT "odoo_discoveries_connection_id_odoo_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."odoo_connections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "odoo_call_log_ws_idx" ON "odoo_call_log" USING btree ("workspace_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "odoo_connections_ws_uq" ON "odoo_connections" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "odoo_discoveries_ws_idx" ON "odoo_discoveries" USING btree ("workspace_id","created_at");