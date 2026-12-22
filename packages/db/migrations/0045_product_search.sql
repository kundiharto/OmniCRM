ALTER TABLE "products" ADD COLUMN "category" text;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "brand" text;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "keywords" text;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "unit" text;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "search_text" text GENERATED ALWAYS AS (lower(coalesce(name,'') || ' ' || coalesce(sku,'') || ' ' || coalesce(category,'') || ' ' || coalesce(brand,'') || ' ' || coalesce(keywords,'') || ' ' || coalesce(description,'') || ' ' || regexp_replace(lower(coalesce(name,'') || coalesce(sku,'')), '[^a-z0-9]', '', 'g'))) STORED;--> statement-breakpoint
CREATE INDEX "products_search_trgm" ON "products" USING gin ("search_text" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "products_ws_category_idx" ON "products" USING btree ("workspace_id","category");