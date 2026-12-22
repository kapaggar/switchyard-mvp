-- Hosted hardening: RLS on lookup and console tables (idempotent).
DO $$
DECLARE t text;
BEGIN
 FOREACH t IN ARRAY ARRAY['lookup']
 LOOP
  IF to_regclass('public.' || t) IS NULL THEN
   CONTINUE;
  END IF;
  EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
  EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
  IF NOT EXISTS (SELECT FROM pg_policies WHERE schemaname='public' AND tablename=t AND policyname='workspace') THEN
   EXECUTE format(
     'CREATE POLICY workspace ON %I USING (space = current_setting(''app.space'', true)) WITH CHECK (space = current_setting(''app.space'', true))',
     t
   );
  END IF;
 END LOOP;
END $$;

DO $$
DECLARE t text;
BEGIN
 FOREACH t IN ARRAY ARRAY['console_sessions','totp_consumed']
 LOOP
  IF to_regclass('public.' || t) IS NULL THEN
   CONTINUE;
  END IF;
  EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
  EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
  IF NOT EXISTS (SELECT FROM pg_policies WHERE schemaname='public' AND tablename=t AND policyname='switchyard_app') THEN
   EXECUTE format(
     'CREATE POLICY switchyard_app ON %I FOR ALL TO switchyard USING (true) WITH CHECK (true)',
     t
   );
  END IF;
  EXECUTE format('REVOKE ALL ON %I FROM PUBLIC', t);
 END LOOP;
END $$;

GRANT SELECT, INSERT, UPDATE, DELETE ON console_sessions, totp_consumed TO switchyard;