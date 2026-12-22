CREATE TABLE "profanity_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"channel_id" uuid,
	"conversation_id" uuid,
	"message_id" uuid,
	"contact_id" uuid,
	"direction" text NOT NULL,
	"source" text NOT NULL,
	"level" text NOT NULL,
	"severity" integer NOT NULL,
	"match_count" integer DEFAULT 1 NOT NULL,
	"categories" text[] DEFAULT '{}'::text[] NOT NULL,
	"custom" boolean DEFAULT false NOT NULL,
	"action" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "profanity_terms" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"term" text NOT NULL,
	"severity" integer,
	"scope" text DEFAULT 'both' NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "profanity_events" ADD CONSTRAINT "profanity_events_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "profanity_terms" ADD CONSTRAINT "profanity_terms_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "profanity_events_ws_idx" ON "profanity_events" USING btree ("workspace_id","created_at");--> statement-breakpoint
CREATE INDEX "profanity_events_conv_idx" ON "profanity_events" USING btree ("conversation_id");--> statement-breakpoint
CREATE UNIQUE INDEX "profanity_terms_uq" ON "profanity_terms" USING btree ("workspace_id","kind","term");