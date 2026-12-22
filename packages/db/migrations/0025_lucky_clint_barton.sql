CREATE TABLE "region_meta" (
	"id" text PRIMARY KEY NOT NULL,
	"version" text NOT NULL,
	"meta" jsonb NOT NULL,
	"imported_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "regions" (
	"code" text PRIMARY KEY NOT NULL,
	"parent_code" text,
	"level" smallint NOT NULL,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"search" text NOT NULL,
	"postal_code" text,
	"active" boolean DEFAULT true NOT NULL
);
--> statement-breakpoint
ALTER TABLE "contacts" ADD COLUMN "country_code" text;--> statement-breakpoint
ALTER TABLE "contacts" ADD COLUMN "region_code" text;--> statement-breakpoint
ALTER TABLE "contacts" ADD COLUMN "postal_code" text;--> statement-breakpoint
ALTER TABLE "contacts" ADD COLUMN "address_legacy" jsonb;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "shipping_country_code" text;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "shipping_region_code" text;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "shipping_postal_code" text;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "shipping_address" jsonb;--> statement-breakpoint
CREATE INDEX "regions_parent_idx" ON "regions" USING btree ("parent_code","name");--> statement-breakpoint
CREATE INDEX "regions_postal_idx" ON "regions" USING btree ("postal_code");--> statement-breakpoint
CREATE INDEX "regions_search_trgm" ON "regions" USING gin ("search" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "regions_level_search_idx" ON "regions" USING btree ("level","search");--> statement-breakpoint
ALTER TABLE "contacts" ADD CONSTRAINT "contacts_region_code_regions_code_fk" FOREIGN KEY ("region_code") REFERENCES "public"."regions"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_shipping_region_code_regions_code_fk" FOREIGN KEY ("shipping_region_code") REFERENCES "public"."regions"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "contacts_region_idx" ON "contacts" USING btree ("workspace_id","region_code" text_pattern_ops);--> statement-breakpoint
CREATE INDEX "orders_ship_region_idx" ON "orders" USING btree ("workspace_id","shipping_region_code" text_pattern_ops);--> statement-breakpoint
-- ADR-0029: referensi wilayah adalah data global (tanpa RLS); role RLS cukup boleh membaca.
GRANT SELECT ON regions, region_meta TO omni_app;
--> statement-breakpoint
-- Provinsi kini dipilih dari referensi wilayah, bukan daftar pilihan statis pada definisi field.
UPDATE contact_field_defs SET type = 'text', options = '{}' WHERE preset AND key = 'provinsi';
