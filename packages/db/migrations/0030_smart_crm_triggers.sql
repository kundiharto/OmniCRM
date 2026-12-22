-- ADR-0031: turunan Smart Contact dijaga di level DB agar SEMUA jalur tulis (UI, API, gateway, otomasi) tercakup.

-- 1) Pesan nyata (masuk, atau balasan manusia) memperbarui interaksi terakhir. Blast, otomasi, dan catatan tidak dihitung.
CREATE OR REPLACE FUNCTION contact_touch(c uuid, at timestamptz) RETURNS void AS $$
  INSERT INTO contact_insights (contact_id, workspace_id, last_interaction_at)
  SELECT id, workspace_id, at FROM contacts WHERE id = c
  ON CONFLICT (contact_id) DO UPDATE SET last_interaction_at = greatest(contact_insights.last_interaction_at, excluded.last_interaction_at);
$$ LANGUAGE sql;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION contact_touch_message() RETURNS trigger AS $$
BEGIN
  PERFORM contact_touch(v.contact_id, NEW.created_at) FROM conversations v WHERE v.id = NEW.conversation_id;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER smart_touch_message AFTER INSERT ON messages FOR EACH ROW
WHEN (NOT NEW.is_private_note AND NEW.kind NOT IN ('note', 'event') AND (NEW.direction = 'in' OR NEW.sender_type IN ('user', 'external')) AND NOT (NEW.meta ? 'campaignId'))
EXECUTE FUNCTION contact_touch_message();
--> statement-breakpoint
-- 2) Tugas komunikasi yang selesai = interaksi (Task → Kontak)
CREATE OR REPLACE FUNCTION contact_touch_task() RETURNS trigger AS $$
BEGIN
  PERFORM contact_touch(NEW.contact_id, coalesce(NEW.done_at, now()));
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER smart_touch_task_ins AFTER INSERT ON tasks FOR EACH ROW
WHEN (NEW.status = 'done' AND NEW.contact_id IS NOT NULL AND NEW.type IN ('call', 'chat', 'meeting', 'followup', 'visit'))
EXECUTE FUNCTION contact_touch_task();
--> statement-breakpoint
CREATE TRIGGER smart_touch_task_upd AFTER UPDATE OF status ON tasks FOR EACH ROW
WHEN (NEW.status = 'done' AND OLD.status IS DISTINCT FROM NEW.status AND NEW.contact_id IS NOT NULL AND NEW.type IN ('call', 'chat', 'meeting', 'followup', 'visit'))
EXECUTE FUNCTION contact_touch_task();
--> statement-breakpoint
-- 3) Tanggal lahir: kolom dob_* (boleh tanpa tahun) <-> custom_attrs.tanggal_lahir (selalu lengkap)
CREATE OR REPLACE FUNCTION contacts_dob_sync() RETURNS trigger AS $$
DECLARE
  txt text := NEW.custom_attrs ->> 'tanggal_lahir';
  from_cols boolean;
  from_attr boolean;
BEGIN
  IF TG_OP = 'INSERT' THEN
    from_cols := NEW.dob_day IS NOT NULL OR NEW.dob_month IS NOT NULL OR NEW.dob_year IS NOT NULL;
    from_attr := NOT from_cols AND txt IS NOT NULL;
  ELSE
    from_cols := (NEW.dob_day, NEW.dob_month, NEW.dob_year) IS DISTINCT FROM (OLD.dob_day, OLD.dob_month, OLD.dob_year);
    from_attr := NOT from_cols AND txt IS DISTINCT FROM (OLD.custom_attrs ->> 'tanggal_lahir');
  END IF;
  IF from_cols THEN
    IF NEW.dob_day IS NOT NULL AND NEW.dob_month IS NOT NULL AND NEW.dob_year IS NOT NULL THEN
      NEW.custom_attrs := NEW.custom_attrs || jsonb_build_object('tanggal_lahir', format('%s-%s-%s', NEW.dob_year, lpad(NEW.dob_month::text, 2, '0'), lpad(NEW.dob_day::text, 2, '0')));
    ELSE
      NEW.custom_attrs := NEW.custom_attrs - 'tanggal_lahir';
    END IF;
  ELSIF from_attr THEN
    IF txt ~ '^\d{4}-\d{2}-\d{2}$' THEN
      NEW.dob_year := substr(txt, 1, 4)::smallint;
      NEW.dob_month := substr(txt, 6, 2)::smallint;
      NEW.dob_day := substr(txt, 9, 2)::smallint;
    ELSE
      NEW.dob_year := NULL;
      NEW.dob_month := NULL;
      NEW.dob_day := NULL;
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER contacts_dob_sync BEFORE INSERT OR UPDATE OF custom_attrs, dob_day, dob_month, dob_year ON contacts
FOR EACH ROW EXECUTE FUNCTION contacts_dob_sync();
--> statement-breakpoint
-- Isi awal (hanya kolom/tabel baru; data lama tidak diubah)
UPDATE contacts SET
  dob_year = substr(custom_attrs ->> 'tanggal_lahir', 1, 4)::smallint,
  dob_month = substr(custom_attrs ->> 'tanggal_lahir', 6, 2)::smallint,
  dob_day = substr(custom_attrs ->> 'tanggal_lahir', 9, 2)::smallint
WHERE custom_attrs ->> 'tanggal_lahir' ~ '^\d{4}-\d{2}-\d{2}$';
--> statement-breakpoint
INSERT INTO contact_insights (contact_id, workspace_id, last_interaction_at)
SELECT c.id, c.workspace_id, max(m.created_at)
FROM messages m JOIN conversations v ON v.id = m.conversation_id JOIN contacts c ON c.id = v.contact_id
WHERE NOT m.is_private_note AND m.kind NOT IN ('note', 'event') AND (m.direction = 'in' OR m.sender_type IN ('user', 'external')) AND NOT (m.meta ? 'campaignId')
GROUP BY c.id, c.workspace_id
ON CONFLICT (contact_id) DO NOTHING;
