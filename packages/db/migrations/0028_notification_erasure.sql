-- ADR-0030: notifikasi menyimpan nama & cuplikan pesan pelanggan → ikut terhapus saat data sumbernya
-- dihapus permanen atau dianonimkan (UU PDP, ADR-0023), lewat jalur apa pun.
CREATE OR REPLACE FUNCTION notif_erase() RETURNS trigger AS $$
BEGIN
  IF TG_TABLE_NAME = 'conversations' THEN
    DELETE FROM notifications WHERE workspace_id = OLD.workspace_id AND (conversation_id = OLD.id OR group_key LIKE '%' || OLD.id || '%');
    RETURN OLD;
  END IF;
  DELETE FROM notifications WHERE workspace_id = OLD.workspace_id AND (
    contact_id = OLD.id
    OR conversation_id IN (SELECT id FROM conversations WHERE contact_id = OLD.id)
    OR group_key IN (SELECT p || t.id FROM tasks t, unnest(ARRAY['task:', 'taskdue:', 'taskover:']) p WHERE t.contact_id = OLD.id)
  );
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER notif_erase_conversation BEFORE DELETE ON conversations FOR EACH ROW EXECUTE FUNCTION notif_erase();
--> statement-breakpoint
CREATE TRIGGER notif_erase_contact_delete BEFORE DELETE ON contacts FOR EACH ROW EXECUTE FUNCTION notif_erase();
--> statement-breakpoint
CREATE TRIGGER notif_erase_contact_anonymize BEFORE UPDATE OF anonymized_at ON contacts FOR EACH ROW WHEN (NEW.anonymized_at IS NOT NULL AND OLD.anonymized_at IS DISTINCT FROM NEW.anonymized_at) EXECUTE FUNCTION notif_erase();
