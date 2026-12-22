-- ADR-0032: booking menyimpan alamat, titik lokasi, dan catatan kebutuhan pelanggan → ikut terhapus saat kontak
-- dihapus permanen atau dianonimkan (UU PDP, ADR-0023), lewat jalur apa pun.
CREATE OR REPLACE FUNCTION booking_erase() RETURNS trigger AS $$
BEGIN
  UPDATE bookings SET location_text = NULL, latitude = NULL, longitude = NULL, region_code = NULL, notes = NULL,
    meeting_url = NULL, cancel_reason = NULL, conversation_id = NULL, token_version = token_version + 1,
    status = CASE WHEN status = 'confirmed' AND starts_at > now() THEN 'cancelled' ELSE status END,
    sync_pending = true, updated_at = now()
  WHERE contact_id = OLD.id;
  DELETE FROM booking_links WHERE contact_id = OLD.id;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  NEW.latitude := NULL;
  NEW.longitude := NULL;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER booking_erase_contact_delete BEFORE DELETE ON contacts FOR EACH ROW EXECUTE FUNCTION booking_erase();
--> statement-breakpoint
CREATE TRIGGER booking_erase_contact_anonymize BEFORE UPDATE OF anonymized_at ON contacts FOR EACH ROW WHEN (NEW.anonymized_at IS NOT NULL AND OLD.anonymized_at IS DISTINCT FROM NEW.anonymized_at) EXECUTE FUNCTION booking_erase();
