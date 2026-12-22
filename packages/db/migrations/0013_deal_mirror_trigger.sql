-- ADR-0020: contacts.pipeline_stage_id/deal_value = cermin deal terbaru di pipeline default.
-- Trigger menjaga konsistensi untuk SEMUA jalur tulis (UI, Auto-Pilot, otomasi, impor, API).
CREATE OR REPLACE FUNCTION contacts_mirror_default_deal() RETURNS trigger AS $$
DECLARE
  def uuid;
  st_pipeline uuid;
  st_kind text;
  d uuid;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.pipeline_stage_id IS NOT DISTINCT FROM OLD.pipeline_stage_id AND NEW.deal_value IS NOT DISTINCT FROM OLD.deal_value THEN
    RETURN NEW;
  END IF;
  SELECT id INTO def FROM pipelines WHERE workspace_id = NEW.workspace_id AND is_default LIMIT 1;
  IF def IS NULL THEN RETURN NEW; END IF;
  SELECT id INTO d FROM deals WHERE contact_id = NEW.id AND pipeline_id = def ORDER BY updated_at DESC LIMIT 1;
  IF NEW.pipeline_stage_id IS NULL THEN
    -- dikeluarkan dari pipeline: hapus deal terbuka (riwayat won/lost tetap)
    IF d IS NOT NULL THEN DELETE FROM deals WHERE id = d AND status = 'open'; END IF;
    RETURN NEW;
  END IF;
  SELECT pipeline_id, kind::text INTO st_pipeline, st_kind FROM pipeline_stages WHERE id = NEW.pipeline_stage_id;
  IF st_pipeline IS DISTINCT FROM def THEN RETURN NEW; END IF;
  IF d IS NULL THEN
    INSERT INTO deals (workspace_id, pipeline_id, stage_id, contact_id, value, status, owner_id, closed_at)
    VALUES (NEW.workspace_id, def, NEW.pipeline_stage_id, NEW.id, NEW.deal_value,
            CASE st_kind WHEN 'won' THEN 'won' WHEN 'lost' THEN 'lost' ELSE 'open' END,
            NEW.owner_user_id, CASE WHEN st_kind IN ('won', 'lost') THEN now() END);
  ELSE
    UPDATE deals SET
      stage_id = NEW.pipeline_stage_id,
      value = NEW.deal_value,
      status = CASE st_kind WHEN 'won' THEN 'won' WHEN 'lost' THEN 'lost' ELSE 'open' END,
      closed_at = CASE WHEN st_kind IN ('won', 'lost') THEN coalesce(closed_at, now()) ELSE NULL END,
      updated_at = now()
    WHERE id = d AND (stage_id IS DISTINCT FROM NEW.pipeline_stage_id OR value IS DISTINCT FROM NEW.deal_value);
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
DROP TRIGGER IF EXISTS contacts_mirror_default_deal ON contacts;
--> statement-breakpoint
CREATE TRIGGER contacts_mirror_default_deal AFTER INSERT OR UPDATE OF pipeline_stage_id, deal_value ON contacts
FOR EACH ROW EXECUTE FUNCTION contacts_mirror_default_deal();
