CREATE TYPE "public"."ai_source_type" AS ENUM('byok', 'custom_endpoint', 'official_subscription');--> statement-breakpoint
CREATE TABLE "ai_assistant_profiles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"status" text NOT NULL,
	"name" text DEFAULT 'Asisten' NOT NULL,
	"persona" text DEFAULT '' NOT NULL,
	"tone" text DEFAULT 'ramah' NOT NULL,
	"language" text DEFAULT 'id' NOT NULL,
	"reply_length" text DEFAULT 'short' NOT NULL,
	"instructions" text DEFAULT '' NOT NULL,
	"forbidden_topics" text DEFAULT '' NOT NULL,
	"handover_rules" text DEFAULT '' NOT NULL,
	"published_by" uuid,
	"published_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ai_feedback_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"suggestion_id" uuid,
	"variant" text,
	"action" text NOT NULL,
	"original_text" text,
	"final_text" text,
	"edit_delta" jsonb,
	"edit_distance" integer,
	"length_ratio_pct" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ai_oauth_tokens" (
	"source_id" uuid PRIMARY KEY NOT NULL,
	"access_token_enc" text NOT NULL,
	"refresh_token_enc" text,
	"expires_at" timestamp with time zone,
	"granted_scopes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"provider_account_ref" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revoked_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "ai_policies" (
	"workspace_id" uuid PRIMARY KEY NOT NULL,
	"data" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ai_price_book" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"source_id" uuid,
	"model_id" text NOT NULL,
	"input_per_mtok_micro" integer DEFAULT 0 NOT NULL,
	"output_per_mtok_micro" integer DEFAULT 0 NOT NULL,
	"cached_input_per_mtok_micro" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ai_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"request_key" text NOT NULL,
	"attempt_no" integer DEFAULT 1 NOT NULL,
	"purpose" text NOT NULL,
	"actor_user_id" uuid,
	"conversation_id" uuid,
	"source_id" uuid,
	"source_type" text,
	"owner_scope" text,
	"adapter_kind" text,
	"host" text,
	"resolved_ip" text,
	"egress_policy" text,
	"model_requested" text,
	"model_served" text,
	"status" text NOT NULL,
	"error_class" text,
	"error_message" text,
	"http_status" integer,
	"latency_ms" integer,
	"ttfb_ms" integer,
	"input_tokens" integer,
	"output_tokens" integer,
	"cached_input_tokens" integer,
	"cost_micro_usd" integer,
	"cost_source" text,
	"fallback_from_attempt" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ai_simulations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"profile_mode" text DEFAULT 'published' NOT NULL,
	"kb_scope" text DEFAULT 'published' NOT NULL,
	"messages" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ai_sources" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"owner_user_id" uuid,
	"source_type" "ai_source_type" NOT NULL,
	"adapter_kind" text NOT NULL,
	"connector_kind" text NOT NULL,
	"name" text NOT NULL,
	"base_url" text,
	"api_key_enc" text,
	"model_id" text NOT NULL,
	"custom_headers_enc" text,
	"timeout_ms" integer DEFAULT 30000 NOT NULL,
	"priority" integer DEFAULT 100 NOT NULL,
	"purposes" jsonb DEFAULT '["copilot","simulate","autopilot","classify","summarize"]'::jsonb NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"disabled_by_admin" boolean DEFAULT false NOT NULL,
	"attestations" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"health" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ai_suggestion_sets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"conversation_id" uuid NOT NULL,
	"trigger_message_id" uuid,
	"user_id" uuid,
	"request_key" text,
	"served_by_source_id" uuid,
	"served_by_name" text,
	"fallback_used" boolean DEFAULT false NOT NULL,
	"knowledge_refs" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ai_suggestions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"set_id" uuid NOT NULL,
	"variant" text NOT NULL,
	"text" text NOT NULL,
	"rank" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "kb_chunks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"document_id" uuid NOT NULL,
	"variant" text NOT NULL,
	"seq" integer NOT NULL,
	"title" text NOT NULL,
	"content" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "kb_documents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"source_ref" text,
	"status" text DEFAULT 'draft' NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"author_id" uuid,
	"reviewer_id" uuid,
	"reviewed_at" timestamp with time zone,
	"review_note" text,
	"published_body" text,
	"published_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ai_assistant_profiles" ADD CONSTRAINT "ai_assistant_profiles_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_feedback_events" ADD CONSTRAINT "ai_feedback_events_suggestion_id_ai_suggestions_id_fk" FOREIGN KEY ("suggestion_id") REFERENCES "public"."ai_suggestions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_oauth_tokens" ADD CONSTRAINT "ai_oauth_tokens_source_id_ai_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."ai_sources"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_policies" ADD CONSTRAINT "ai_policies_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_price_book" ADD CONSTRAINT "ai_price_book_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_price_book" ADD CONSTRAINT "ai_price_book_source_id_ai_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."ai_sources"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_simulations" ADD CONSTRAINT "ai_simulations_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_sources" ADD CONSTRAINT "ai_sources_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_sources" ADD CONSTRAINT "ai_sources_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_suggestion_sets" ADD CONSTRAINT "ai_suggestion_sets_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_suggestions" ADD CONSTRAINT "ai_suggestions_set_id_ai_suggestion_sets_id_fk" FOREIGN KEY ("set_id") REFERENCES "public"."ai_suggestion_sets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kb_chunks" ADD CONSTRAINT "kb_chunks_document_id_kb_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."kb_documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kb_documents" ADD CONSTRAINT "kb_documents_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ai_feedback_user_idx" ON "ai_feedback_events" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "ai_requests_ws_created_idx" ON "ai_requests" USING btree ("workspace_id","created_at");--> statement-breakpoint
CREATE INDEX "ai_requests_source_idx" ON "ai_requests" USING btree ("source_id","created_at");--> statement-breakpoint
CREATE INDEX "ai_sources_owner_idx" ON "ai_sources" USING btree ("workspace_id","owner_user_id","priority");--> statement-breakpoint
CREATE INDEX "kb_chunks_fts" ON "kb_chunks" USING gin (to_tsvector('simple', "title" || ' ' || "content"));--> statement-breakpoint
CREATE INDEX "kb_chunks_trgm" ON "kb_chunks" USING gin ("content" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "kb_chunks_doc_idx" ON "kb_chunks" USING btree ("document_id","variant");