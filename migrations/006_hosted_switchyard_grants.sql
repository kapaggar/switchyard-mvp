-- Idempotent grants for the hosted application role (managed Postgres often omits CONNECT).
DO $grant$
DECLARE dbname text := current_database();
BEGIN
 IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'switchyard') THEN
  RETURN;
 END IF;
 EXECUTE format('GRANT CONNECT ON DATABASE %I TO switchyard', dbname);
 GRANT USAGE ON SCHEMA public TO switchyard;
 GRANT SELECT, INSERT, UPDATE, DELETE ON endpoints, events, drafts, feed, runs, commands, effects, lookup, purges TO switchyard;
 GRANT SELECT, INSERT ON versions, audit TO switchyard;
 GRANT SELECT, INSERT, UPDATE, DELETE ON console_sessions, totp_consumed TO switchyard;
END $grant$;