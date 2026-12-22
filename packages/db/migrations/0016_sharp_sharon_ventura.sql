CREATE TABLE "ai_extractions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"conversation_id" uuid,
	"contact_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"payload" jsonb NOT NULL,
	"label" text NOT NULL,
	"evidence" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"resolved_by" uuid,
	"resolved_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ai_sources" ALTER COLUMN "purposes" SET DEFAULT '["copilot","simulate","autopilot","classify","summarize","extract","compose"]'::jsonb;--> statement-breakpoint
ALTER TABLE "ai_extractions" ADD CONSTRAINT "ai_extractions_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_extractions" ADD CONSTRAINT "ai_extractions_contact_id_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contacts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ai_extractions_contact_idx" ON "ai_extractions" USING btree ("contact_id","status");--> statement-breakpoint
-- Sumber AI yang sudah boleh classify/summarize kini juga boleh extract/compose (ADR-0021, ADR-0022)
UPDATE "ai_sources" SET "purposes" = "purposes" || '["extract"]'::jsonb WHERE "purposes" ? 'classify' AND NOT "purposes" ? 'extract';
--> statement-breakpoint
UPDATE "ai_sources" SET "purposes" = "purposes" || '["compose"]'::jsonb WHERE "purposes" ? 'summarize' AND NOT "purposes" ? 'compose';
