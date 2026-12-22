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
 IF to_regprocedure('identify_hook(text)') IS NOT NULL THEN
  EXECUTE 'GRANT EXECUTE ON FUNCTION identify_hook(text) TO switchyard';
  EXECUTE
    'GRANT EXECUTE ON FUNCTION record_hook(text,text,uuid,text,text,int,text,text,text,text,text,text,uuid) TO switchyard';
  EXECUTE
    'GRANT EXECUTE ON FUNCTION prepare_notice(text,uuid,uuid,int,text,text) TO switchyard';
  EXECUTE
    'GRANT EXECUTE ON FUNCTION finish_step(text,uuid,uuid,int,text,text,text,float8,jsonb,int,int,text,boolean,text,text,boolean) TO switchyard';
 END IF;
END $grant$;