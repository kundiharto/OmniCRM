ALTER TYPE "public"."channel_type" ADD VALUE 'custom';--> statement-breakpoint
CREATE TABLE "webhook_events" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"event" text NOT NULL,
	"row_id" uuid NOT NULL,
	"data" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "assignment_log" ADD COLUMN "reason_code" text;--> statement-breakpoint
ALTER TABLE "assignment_log" ADD COLUMN "reason_label" text;--> statement-breakpoint
ALTER TABLE "assignment_log" ADD COLUMN "from_actor_type" text;--> statement-breakpoint
ALTER TABLE "assignment_log" ADD COLUMN "to_team_id" uuid;--> statement-breakpoint
ALTER TABLE "assignment_log" ADD COLUMN "need_summary" text;--> statement-breakpoint
ALTER TABLE "assignment_log" ADD COLUMN "last_status_summary" text;--> statement-breakpoint
ALTER TABLE "assignment_log" ADD COLUMN "sentiment" text;--> statement-breakpoint
ALTER TABLE "assignment_log" ADD COLUMN "metadata" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "assignment_log" ADD COLUMN "released_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "contacts" ADD COLUMN "external_id" text;--> statement-breakpoint
ALTER TABLE "deals" ADD COLUMN "external_id" text;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "external_id" text;--> statement-breakpoint
ALTER TABLE "tickets" ADD COLUMN "external_id" text;--> statement-breakpoint
ALTER TABLE "webhook_deliveries" ADD COLUMN "latency_ms" integer;--> statement-breakpoint
ALTER TABLE "webhook_deliveries" ADD COLUMN "response_body" text;--> statement-breakpoint
ALTER TABLE "webhook_deliveries" ADD COLUMN "last_attempt_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "webhook_deliveries" ADD COLUMN "replay_of" uuid;--> statement-breakpoint
ALTER TABLE "webhooks" ADD COLUMN "api_version" text DEFAULT 'legacy' NOT NULL;--> statement-breakpoint
ALTER TABLE "webhooks" ADD COLUMN "description" text;--> statement-breakpoint
CREATE INDEX "webhook_events_created_idx" ON "webhook_events" USING btree ("created_at");--> statement-breakpoint
ALTER TABLE "assignment_log" ADD CONSTRAINT "assignment_log_to_team_id_teams_id_fk" FOREIGN KEY ("to_team_id") REFERENCES "public"."teams"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "assignment_log_conv_idx" ON "assignment_log" USING btree ("conversation_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "contacts_ws_external_uq" ON "contacts" USING btree ("workspace_id","external_id") WHERE external_id is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "deals_ws_external_uq" ON "deals" USING btree ("workspace_id","external_id") WHERE external_id is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "orders_ws_external_uq" ON "orders" USING btree ("workspace_id","external_id") WHERE external_id is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "tickets_ws_external_uq" ON "tickets" USING btree ("workspace_id","external_id") WHERE external_id is not null;