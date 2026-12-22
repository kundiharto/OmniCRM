-- ADR-0030: tangkap perubahan penting dari SEMUA jalur tulis (UI, API publik, aksi otomatis, gateway) ke outbox.
-- Hanya id & satu kolom yang disalin — tidak ada isi record.
CREATE OR REPLACE FUNCTION notif_capture() RETURNS trigger AS $$
DECLARE
  col text := TG_ARGV[0];
  o text := CASE WHEN TG_OP = 'UPDATE' THEN to_jsonb(OLD) ->> col ELSE NULL END;
  n text := to_jsonb(NEW) ->> col;
BEGIN
  IF TG_OP = 'UPDATE' AND o IS NOT DISTINCT FROM n THEN RETURN NULL; END IF;
  INSERT INTO notification_events (workspace_id, table_name, op, row_id, old_value, new_value)
  VALUES (NEW.workspace_id, TG_TABLE_NAME, TG_OP, NEW.id, o, n);
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER notif_conversations_ins AFTER INSERT ON conversations FOR EACH ROW WHEN (NEW.assignee_id IS NOT NULL) EXECUTE FUNCTION notif_capture('assignee_id');
--> statement-breakpoint
CREATE TRIGGER notif_conversations_upd AFTER UPDATE OF assignee_id ON conversations FOR EACH ROW WHEN (OLD.assignee_id IS DISTINCT FROM NEW.assignee_id AND NEW.assignee_id IS NOT NULL) EXECUTE FUNCTION notif_capture('assignee_id');
--> statement-breakpoint
CREATE TRIGGER notif_tasks_ins AFTER INSERT ON tasks FOR EACH ROW WHEN (NEW.assignee_id IS NOT NULL) EXECUTE FUNCTION notif_capture('assignee_id');
--> statement-breakpoint
CREATE TRIGGER notif_tasks_upd AFTER UPDATE OF assignee_id ON tasks FOR EACH ROW WHEN (OLD.assignee_id IS DISTINCT FROM NEW.assignee_id AND NEW.assignee_id IS NOT NULL) EXECUTE FUNCTION notif_capture('assignee_id');
--> statement-breakpoint
CREATE TRIGGER notif_orders_ins AFTER INSERT ON orders FOR EACH ROW EXECUTE FUNCTION notif_capture('status');
--> statement-breakpoint
CREATE TRIGGER notif_orders_upd AFTER UPDATE OF status ON orders FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status) EXECUTE FUNCTION notif_capture('status');
--> statement-breakpoint
CREATE TRIGGER notif_deals_upd AFTER UPDATE OF stage_id ON deals FOR EACH ROW WHEN (OLD.stage_id IS DISTINCT FROM NEW.stage_id) EXECUTE FUNCTION notif_capture('stage_id');
--> statement-breakpoint
CREATE TRIGGER notif_contacts_upd AFTER UPDATE OF lead_status_id ON contacts FOR EACH ROW WHEN (OLD.lead_status_id IS DISTINCT FROM NEW.lead_status_id AND NEW.lead_status_id IS NOT NULL) EXECUTE FUNCTION notif_capture('lead_status_id');
--> statement-breakpoint
CREATE TRIGGER notif_campaigns_upd AFTER UPDATE OF status ON campaigns FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status) EXECUTE FUNCTION notif_capture('status');
--> statement-breakpoint
CREATE TRIGGER notif_channels_upd AFTER UPDATE OF conn_status ON channels FOR EACH ROW WHEN (OLD.conn_status IS DISTINCT FROM NEW.conn_status) EXECUTE FUNCTION notif_capture('conn_status');
