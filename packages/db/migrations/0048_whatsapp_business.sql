CREATE TABLE "wa_label_chats" (
	"channel_id" uuid NOT NULL,
	"label_id" text NOT NULL,
	"identifier" text NOT NULL,
	"labeled" boolean NOT NULL,
	"applied" boolean DEFAULT false NOT NULL,
	"at" timestamp with time zone NOT NULL,
	CONSTRAINT "wa_label_chats_channel_id_label_id_identifier_pk" PRIMARY KEY("channel_id","label_id","identifier")
);
--> statement-breakpoint
CREATE TABLE "wa_labels" (
	"channel_id" uuid NOT NULL,
	"label_id" text NOT NULL,
	"name" text,
	"deleted" boolean DEFAULT false NOT NULL,
	"tag_id" uuid,
	"auto_link" boolean DEFAULT true NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "wa_labels_channel_id_label_id_pk" PRIMARY KEY("channel_id","label_id")
);
--> statement-breakpoint
ALTER TABLE "channels" ADD COLUMN "wa_limits" jsonb;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "wa_product_id" text;--> statement-breakpoint
ALTER TABLE "wa_label_chats" ADD CONSTRAINT "wa_label_chats_channel_id_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channels"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wa_labels" ADD CONSTRAINT "wa_labels_channel_id_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channels"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wa_labels" ADD CONSTRAINT "wa_labels_tag_id_tags_id_fk" FOREIGN KEY ("tag_id") REFERENCES "public"."tags"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "wa_labels_channel_tag_uq" ON "wa_labels" USING btree ("channel_id","tag_id");--> statement-breakpoint
CREATE UNIQUE INDEX "products_ws_wa_uq" ON "products" USING btree ("workspace_id","wa_product_id");