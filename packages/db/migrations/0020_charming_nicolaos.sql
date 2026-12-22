ALTER TABLE "contact_field_defs" ADD COLUMN "group" text DEFAULT 'Lainnya' NOT NULL;--> statement-breakpoint
ALTER TABLE "contact_field_defs" ADD COLUMN "help_text" text;--> statement-breakpoint
ALTER TABLE "contact_field_defs" ADD COLUMN "placeholder" text;--> statement-breakpoint
ALTER TABLE "contact_field_defs" ADD COLUMN "show_in_list" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "contact_field_defs" ADD COLUMN "show_in_panel" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "contact_field_defs" ADD COLUMN "preset" boolean DEFAULT false NOT NULL;