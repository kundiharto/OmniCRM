-- BCC Pusat Approval: keputusan & Decision Log bersifat append-only (seperti audit_logs, ADR-0023).
CREATE OR REPLACE FUNCTION bcc_append_only() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION '% bersifat append-only', TG_TABLE_NAME;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER approval_decisions_no_change BEFORE UPDATE OR DELETE ON approval_decisions FOR EACH ROW EXECUTE FUNCTION bcc_append_only();
--> statement-breakpoint
CREATE TRIGGER decision_log_no_change BEFORE UPDATE OR DELETE ON decision_log FOR EACH ROW EXECUTE FUNCTION bcc_append_only();
--> statement-breakpoint
CREATE TRIGGER approval_decisions_no_truncate BEFORE TRUNCATE ON approval_decisions FOR EACH STATEMENT EXECUTE FUNCTION bcc_append_only();
--> statement-breakpoint
CREATE TRIGGER decision_log_no_truncate BEFORE TRUNCATE ON decision_log FOR EACH STATEMENT EXECUTE FUNCTION bcc_append_only();
