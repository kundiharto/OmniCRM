CREATE TABLE "call_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"channel_id" uuid NOT NULL,
	"contact_id" uuid,
	"conversation_id" uuid,
	"message_id" uuid,
	"call_id" text NOT NULL,
	"is_video" boolean DEFAULT false NOT NULL,
	"is_group" boolean DEFAULT false NOT NULL,
	"outcome" text DEFAULT 'ringing' NOT NULL,
	"auto_rejected" boolean DEFAULT false NOT NULL,
	"reject_error" text,
	"reply_sent" boolean DEFAULT false NOT NULL,
	"decision" text,
	"notified_at" timestamp with time zone,
	"handled_at" timestamp with time zone,
	"handled_by" uuid,
	"offline" boolean DEFAULT false NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "call_events" ADD CONSTRAINT "call_events_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "call_events" ADD CONSTRAINT "call_events_channel_id_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channels"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "call_events_channel_call_uq" ON "call_events" USING btree ("channel_id","call_id");--> statement-breakpoint
CREATE INDEX "call_events_ws_idx" ON "call_events" USING btree ("workspace_id","started_at");--> statement-breakpoint
CREATE INDEX "call_events_conv_idx" ON "call_events" USING btree ("conversation_id");