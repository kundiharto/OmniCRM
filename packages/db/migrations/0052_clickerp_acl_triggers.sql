-- ADR-0050: waktu status pesan, tingkat berhenti (opt-out) dua level, dan event status aman untuk integrasi ERP.
-- Trigger dipakai agar semua jalur (gateway, worker, UI, otomasi) tercatat sama. Outbox hanya menyimpan id & penanda, bukan isi chat.
CREATE OR REPLACE FUNCTION messages_status_times() RETURNS trigger AS $$
BEGIN
  IF NEW.direction <> 'out' OR NEW.is_private_note THEN RETURN NEW; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.api_client_id IS NOT NULL THEN NEW.status_updated_at := coalesce(NEW.status_updated_at, now()); END IF;
    IF NEW.delivery_status = 'sent' THEN NEW.sent_at := coalesce(NEW.sent_at, NEW.created_at, now()); END IF;
    RETURN NEW;
  END IF;
  IF OLD.delivery_status IS DISTINCT FROM NEW.delivery_status THEN
    NEW.status_updated_at := now();
    -- Laporan "sampai"/"dibaca" bisa datang tanpa laporan sebelumnya: tahap yang terlewati memakai waktu yang sama
    IF NEW.delivery_status IN ('sent', 'delivered', 'read') THEN
      NEW.failed_at := NULL;
      NEW.sent_at := coalesce(NEW.sent_at, now());
    END IF;
    IF NEW.delivery_status IN ('delivered', 'read') THEN NEW.delivered_at := coalesce(NEW.delivered_at, now()); END IF;
    IF NEW.delivery_status = 'read' THEN NEW.read_at := coalesce(NEW.read_at, now()); END IF;
    IF NEW.delivery_status = 'failed' THEN NEW.failed_at := now(); END IF;
  END IF;
  IF OLD.replied_at IS DISTINCT FROM NEW.replied_at THEN NEW.status_updated_at := now(); END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER messages_status_times BEFORE INSERT OR UPDATE OF delivery_status, replied_at ON messages FOR EACH ROW EXECUTE FUNCTION messages_status_times();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION webhook_v1_message_status() RETURNS trigger AS $$
BEGIN
  IF OLD.delivery_status IS DISTINCT FROM NEW.delivery_status AND NEW.delivery_status <> 'pending' THEN
    PERFORM webhook_v1_push(NEW.workspace_id, 'message_status.' || NEW.delivery_status::text, NEW.id, jsonb_build_object('status', NEW.delivery_status::text));
  END IF;
  IF OLD.replied_at IS NULL AND NEW.replied_at IS NOT NULL THEN
    PERFORM webhook_v1_push(NEW.workspace_id, 'message_status.replied', NEW.id);
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER webhook_v1_message_status AFTER UPDATE OF delivery_status, replied_at ON messages FOR EACH ROW WHEN (NEW.api_client_id IS NOT NULL) EXECUTE FUNCTION webhook_v1_message_status();
--> statement-breakpoint
-- Berhenti total selalu mencakup berhenti promosi, sehingga pemeriksaan lama atas consent_status tetap aman.
CREATE OR REPLACE FUNCTION contacts_opt_out_sync() RETURNS trigger AS $$
BEGIN
  IF NEW.transactional_opt_out THEN
    NEW.consent_status := 'opted_out';
    NEW.opted_out_at := coalesce(NEW.opted_out_at, now());
    NEW.transactional_opt_out_at := coalesce(NEW.transactional_opt_out_at, now());
  ELSE
    NEW.transactional_opt_out_at := NULL;
  END IF;
  IF TG_OP = 'UPDATE' THEN NEW.updated_at := now(); END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER contacts_opt_out_sync BEFORE INSERT OR UPDATE ON contacts FOR EACH ROW EXECUTE FUNCTION contacts_opt_out_sync();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION webhook_v1_opt_out() RETURNS trigger AS $$
DECLARE
  old_level text := 'none';
  new_level text := CASE WHEN NEW.transactional_opt_out THEN 'all' WHEN NEW.consent_status = 'opted_out' THEN 'marketing' ELSE 'none' END;
BEGIN
  IF NEW.is_group OR NEW.merged_into_id IS NOT NULL OR NEW.deleted_at IS NOT NULL THEN RETURN NULL; END IF;
  IF TG_OP = 'UPDATE' THEN
    old_level := CASE WHEN OLD.transactional_opt_out THEN 'all' WHEN OLD.consent_status = 'opted_out' THEN 'marketing' ELSE 'none' END;
  END IF;
  IF old_level <> new_level THEN
    PERFORM webhook_v1_push(NEW.workspace_id, 'contact.opt_out_changed', NEW.id, jsonb_build_object('previous_level', old_level, 'level', new_level));
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER webhook_v1_opt_out AFTER INSERT OR UPDATE ON contacts FOR EACH ROW EXECUTE FUNCTION webhook_v1_opt_out();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION webhook_v1_handover_changed() RETURNS trigger AS $$
DECLARE
  ws uuid;
BEGIN
  IF TG_OP = 'UPDATE' AND (OLD.released_at IS NULL) = (NEW.released_at IS NULL) THEN RETURN NULL; END IF;
  SELECT workspace_id INTO ws FROM conversations WHERE id = NEW.conversation_id;
  IF ws IS NOT NULL THEN
    PERFORM webhook_v1_push(ws, 'conversation.handover_changed', NEW.id, jsonb_build_object('active', NEW.released_at IS NULL));
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER webhook_v1_handover_changed AFTER INSERT OR UPDATE OF released_at ON assignment_log FOR EACH ROW WHEN (NEW.reason = 'ai_handover') EXECUTE FUNCTION webhook_v1_handover_changed();
