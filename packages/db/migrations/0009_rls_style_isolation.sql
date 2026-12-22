-- ADR-0013: isolasi gaya per user dengan Row-Level Security.
-- Kode aplikasi mengakses tabel ini hanya lewat withUserScope(): SET LOCAL ROLE omni_app + app.user_id.
-- omni_app bukan superuser, sehingga RLS selalu berlaku di dalam scope tersebut.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'omni_app') THEN
    CREATE ROLE omni_app NOLOGIN;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  EXECUTE format('GRANT omni_app TO %I', current_user);
END $$;
--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO omni_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON agent_style_profiles, agent_style_examples, ai_feedback_events TO omni_app;
--> statement-breakpoint
GRANT SELECT ON ai_suggestions, ai_suggestion_sets TO omni_app;
--> statement-breakpoint
ALTER TABLE agent_style_profiles ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE agent_style_profiles FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE agent_style_examples ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE agent_style_examples FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE ai_feedback_events ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE ai_feedback_events FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY style_owner_only ON agent_style_profiles
  USING (user_id::text = current_setting('app.user_id', true))
  WITH CHECK (user_id::text = current_setting('app.user_id', true));
--> statement-breakpoint
CREATE POLICY style_owner_only ON agent_style_examples
  USING (user_id::text = current_setting('app.user_id', true))
  WITH CHECK (user_id::text = current_setting('app.user_id', true));
--> statement-breakpoint
CREATE POLICY style_owner_only ON ai_feedback_events
  USING (user_id::text = current_setting('app.user_id', true))
  WITH CHECK (user_id::text = current_setting('app.user_id', true));
