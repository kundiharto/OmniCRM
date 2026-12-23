-- ADR-0049: outbox webhook /api/v1. Trigger menangkap perubahan dari SEMUA jalur tulis (UI, API, otomasi, gateway).
-- Hanya menulis bila workspace punya webhook v1 yang aktif; yang disimpan hanya id & penanda status, bukan isi record.
CREATE INDEX IF NOT EXISTS "webhooks_v1_active_idx" ON "webhooks" ("workspace_id") WHERE active AND api_version = 'v1';
--> statement-breakpoint
CREATE OR REPLACE FUNCTION webhook_v1_push(ws uuid, ev text, rid uuid, d jsonb DEFAULT '{}'::jsonb) RETURNS void AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM webhooks WHERE workspace_id = ws AND active AND api_version = 'v1' AND events && ARRAY[ev, '*']) THEN
    INSERT INTO webhook_events (workspace_id, event, row_id, data) VALUES (ws, ev, rid, d);
  END IF;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION webhook_v1_conversations() RETURNS trigger AS $$
BEGIN
  IF NEW.quarantined OR NEW.deleted_at IS NOT NULL THEN RETURN NULL; END IF;
  IF TG_OP = 'INSERT' THEN
    PERFORM webhook_v1_push(NEW.workspace_id, 'conversation.created', NEW.id);
    IF NEW.assignee_id IS NOT NULL THEN
      PERFORM webhook_v1_push(NEW.workspace_id, 'conversation.assigned', NEW.id, jsonb_build_object('previous_assignee_id', NULL, 'assignee_id', NEW.assignee_id));
    END IF;
    RETURN NULL;
  END IF;
  IF OLD.assignee_id IS DISTINCT FROM NEW.assignee_id THEN
    PERFORM webhook_v1_push(NEW.workspace_id, 'conversation.assigned', NEW.id, jsonb_build_object('previous_assignee_id', OLD.assignee_id, 'assignee_id', NEW.assignee_id));
  END IF;
  IF NEW.status = 'resolved' AND OLD.status IS DISTINCT FROM NEW.status THEN
    PERFORM webhook_v1_push(NEW.workspace_id, 'conversation.resolved', NEW.id);
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER webhook_v1_conversations AFTER INSERT OR UPDATE OF assignee_id, status ON conversations FOR EACH ROW EXECUTE FUNCTION webhook_v1_conversations();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION webhook_v1_contacts() RETURNS trigger AS $$
BEGIN
  IF NEW.is_group THEN RETURN NULL; END IF;
  IF TG_OP = 'INSERT' THEN
    PERFORM webhook_v1_push(NEW.workspace_id, 'contact.created', NEW.id);
  ELSIF NEW.merged_into_id IS NOT NULL AND OLD.merged_into_id IS DISTINCT FROM NEW.merged_into_id THEN
    PERFORM webhook_v1_push(NEW.workspace_id, 'contact.merged', NEW.merged_into_id, jsonb_build_object('merged_contact_id', NEW.id));
  ELSIF NEW.merged_into_id IS NULL AND NEW.deleted_at IS NULL
    AND (OLD.name, OLD.phone, OLD.email, OLD.company, OLD.company_id, OLD.salutation, OLD.lead_status_id, OLD.consent_status, OLD.is_vip, OLD.custom_attrs, OLD.external_id, OLD.source)
      IS DISTINCT FROM (NEW.name, NEW.phone, NEW.email, NEW.company, NEW.company_id, NEW.salutation, NEW.lead_status_id, NEW.consent_status, NEW.is_vip, NEW.custom_attrs, NEW.external_id, NEW.source) THEN
    PERFORM webhook_v1_push(NEW.workspace_id, 'contact.updated', NEW.id);
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER webhook_v1_contacts AFTER INSERT OR UPDATE ON contacts FOR EACH ROW EXECUTE FUNCTION webhook_v1_contacts();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION webhook_v1_deals() RETURNS trigger AS $$
DECLARE
  k text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM webhook_v1_push(NEW.workspace_id, 'deal.created', NEW.id);
    RETURN NULL;
  END IF;
  IF OLD.stage_id IS DISTINCT FROM NEW.stage_id THEN
    PERFORM webhook_v1_push(NEW.workspace_id, 'deal.stage_changed', NEW.id, jsonb_build_object('previous_stage_id', OLD.stage_id, 'stage_id', NEW.stage_id));
    SELECT kind::text INTO k FROM pipeline_stages WHERE id = NEW.stage_id;
    IF k IN ('won', 'lost') THEN PERFORM webhook_v1_push(NEW.workspace_id, 'deal.' || k, NEW.id); END IF;
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER webhook_v1_deals AFTER INSERT OR UPDATE OF stage_id ON deals FOR EACH ROW EXECUTE FUNCTION webhook_v1_deals();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION webhook_v1_tickets() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM webhook_v1_push(NEW.workspace_id, 'ticket.created', NEW.id);
  ELSIF NEW.status = 'resolved' AND OLD.status IS DISTINCT FROM NEW.status THEN
    PERFORM webhook_v1_push(NEW.workspace_id, 'ticket.resolved', NEW.id);
  ELSIF (OLD.title, OLD.description, OLD.category, OLD.priority, OLD.status, OLD.assignee_id, OLD.team_id, OLD.due_at)
    IS DISTINCT FROM (NEW.title, NEW.description, NEW.category, NEW.priority, NEW.status, NEW.assignee_id, NEW.team_id, NEW.due_at) THEN
    PERFORM webhook_v1_push(NEW.workspace_id, 'ticket.updated', NEW.id);
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER webhook_v1_tickets AFTER INSERT OR UPDATE ON tickets FOR EACH ROW EXECUTE FUNCTION webhook_v1_tickets();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION webhook_v1_orders() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM webhook_v1_push(NEW.workspace_id, 'order.created', NEW.id);
  ELSIF OLD.status IS DISTINCT FROM NEW.status AND NEW.status IN ('paid', 'cancelled') THEN
    PERFORM webhook_v1_push(NEW.workspace_id, 'order.' || NEW.status, NEW.id);
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER webhook_v1_orders AFTER INSERT OR UPDATE OF status ON orders FOR EACH ROW EXECUTE FUNCTION webhook_v1_orders();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION webhook_v1_campaigns() RETURNS trigger AS $$
BEGIN
  IF OLD.status IS DISTINCT FROM NEW.status AND NEW.status = 'completed' THEN
    PERFORM webhook_v1_push(NEW.workspace_id, 'broadcast.completed', NEW.id);
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER webhook_v1_campaigns AFTER UPDATE OF status ON campaigns FOR EACH ROW EXECUTE FUNCTION webhook_v1_campaigns();
--> statement-breakpoint
-- Serah terima AI → manusia berakhir bila percakapan selesai atau AI diaktifkan lagi (dari jalur mana pun).
CREATE OR REPLACE FUNCTION handover_release() RETURNS trigger AS $$
BEGIN
  UPDATE assignment_log SET released_at = now() WHERE conversation_id = NEW.id AND reason = 'ai_handover' AND released_at IS NULL;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER handover_release AFTER UPDATE OF status, ai_mode ON conversations FOR EACH ROW
  WHEN ((NEW.status = 'resolved' AND OLD.status IS DISTINCT FROM NEW.status) OR (NEW.ai_mode = 'auto' AND OLD.ai_mode IS DISTINCT FROM NEW.ai_mode))
  EXECUTE FUNCTION handover_release();
