CREATE TABLE "ai_conversation_summaries" (
	"conversation_id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"summary" text NOT NULL,
	"covered_count" integer DEFAULT 0 NOT NULL,
	"source" text DEFAULT 'extractive' NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ai_efficiency_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"purpose" text DEFAULT 'copilot' NOT NULL,
	"conversation_id" uuid,
	"tokens_avoided" integer DEFAULT 0 NOT NULL,
	"cost_avoided_micro_usd" integer DEFAULT 0 NOT NULL,
	"meta" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ai_quick_replies" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"variant" text DEFAULT 'friendly' NOT NULL,
	"text" text NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ai_semantic_cache" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"question_norm" text NOT NULL,
	"stamp" text NOT NULL,
	"suggestions" jsonb NOT NULL,
	"knowledge_refs" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"hits" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_hit_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "agent_style_profiles" ADD COLUMN "ai_style_summary" text;--> statement-breakpoint
ALTER TABLE "agent_style_profiles" ADD COLUMN "ai_style_summary_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "agent_style_profiles" ADD COLUMN "sent_since_summary" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "ai_requests" ADD COLUMN "tier" text;--> statement-breakpoint
ALTER TABLE "ai_sources" ADD COLUMN "tier" text DEFAULT 'standard' NOT NULL;--> statement-breakpoint
ALTER TABLE "ai_conversation_summaries" ADD CONSTRAINT "ai_conversation_summaries_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_quick_replies" ADD CONSTRAINT "ai_quick_replies_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_semantic_cache" ADD CONSTRAINT "ai_semantic_cache_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ai_efficiency_events_ws_idx" ON "ai_efficiency_events" USING btree ("workspace_id","created_at");--> statement-breakpoint
CREATE INDEX "ai_quick_replies_ws_idx" ON "ai_quick_replies" USING btree ("workspace_id","kind");--> statement-breakpoint
CREATE INDEX "ai_semantic_cache_ws_idx" ON "ai_semantic_cache" USING btree ("workspace_id","created_at");