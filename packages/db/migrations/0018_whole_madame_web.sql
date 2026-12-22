ALTER TABLE "conversations" ADD COLUMN "opened_at" timestamp with time zone DEFAULT now();--> statement-breakpoint
ALTER TABLE "conversations" ADD COLUMN "resolved_at" timestamp with time zone;--> statement-breakpoint
UPDATE "conversations" SET "opened_at" = "created_at", "resolved_at" = CASE WHEN "status" = 'resolved' THEN "last_message_at" END;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION conversations_status_times() RETURNS trigger AS $$
BEGIN
  IF NEW.status = 'resolved' AND OLD.status IS DISTINCT FROM 'resolved' THEN
    NEW.resolved_at := now();
  ELSIF NEW.status <> 'resolved' AND OLD.status = 'resolved' THEN
    NEW.opened_at := now();
    NEW.resolved_at := NULL;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER conversations_status_times BEFORE UPDATE OF status ON conversations FOR EACH ROW EXECUTE FUNCTION conversations_status_times();
