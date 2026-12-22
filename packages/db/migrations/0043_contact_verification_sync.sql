CREATE TABLE "contact_external_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"external_id" text NOT NULL,
	"etag" text,
	"base" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"last_synced_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "contact_sync_accounts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"label" text NOT NULL,
	"account_email" text,
	"credentials_enc" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"last_error" text,
	"mode" text DEFAULT 'import_only' NOT NULL,
	"scope" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"field_policy" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"consent_attested_at" timestamp with time zone,
	"consent_attested_by" uuid,
	"last_sync_at" timestamp with time zone,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "contact_relationships" ADD COLUMN "inverse_of_id" uuid;--> statement-breakpoint
ALTER TABLE "contacts" ADD COLUMN "verification_status" text DEFAULT 'verified' NOT NULL;--> statement-breakpoint
ALTER TABLE "contacts" ADD COLUMN "channel_display_name" text;--> statement-breakpoint
ALTER TABLE "contacts" ADD COLUMN "verification_decided_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "contacts" ADD COLUMN "verification_decided_by" uuid;--> statement-breakpoint
ALTER TABLE "contact_external_links" ADD CONSTRAINT "contact_external_links_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contact_external_links" ADD CONSTRAINT "contact_external_links_account_id_contact_sync_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."contact_sync_accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contact_external_links" ADD CONSTRAINT "contact_external_links_contact_id_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contacts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contact_sync_accounts" ADD CONSTRAINT "contact_sync_accounts_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "contact_ext_link_remote_uq" ON "contact_external_links" USING btree ("account_id","external_id");--> statement-breakpoint
CREATE UNIQUE INDEX "contact_ext_link_local_uq" ON "contact_external_links" USING btree ("account_id","contact_id");--> statement-breakpoint
CREATE INDEX "contact_sync_accounts_ws_idx" ON "contact_sync_accounts" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "contact_rel_related_idx" ON "contact_relationships" USING btree ("related_contact_id");--> statement-breakpoint
CREATE UNIQUE INDEX "contact_rel_pair_uq" ON "contact_relationships" USING btree ("contact_id","related_contact_id","relation") WHERE related_contact_id is not null;--> statement-breakpoint
CREATE INDEX "contacts_verification_idx" ON "contacts" USING btree ("workspace_id","verification_status") WHERE verification_status <> 'verified';