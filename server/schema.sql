-- Run as migration owner. The application connects as a separate NOBYPASSRLS role.
CREATE TABLE IF NOT EXISTS lookup (hash text PRIMARY KEY, space text NOT NULL);
CREATE TABLE IF NOT EXISTS endpoints (
 id uuid PRIMARY KEY, space text NOT NULL, owner_name text NOT NULL, name text NOT NULL,
 profile text NOT NULL, purpose text NOT NULL, capture text NOT NULL, ack_status int NOT NULL,
 expires_at timestamptz NOT NULL, active boolean NOT NULL DEFAULT true, revision int NOT NULL DEFAULT 1,
 route text NOT NULL UNIQUE, suffix text NOT NULL, key_alias text, active_version uuid, seq bigint NOT NULL DEFAULT 0,
 created_at timestamptz DEFAULT now(), UNIQUE(space,id), UNIQUE(space,key_alias)
);
CREATE TABLE IF NOT EXISTS events (
 id uuid PRIMARY KEY, space text NOT NULL, endpoint_id uuid NOT NULL, received_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 method text NOT NULL, media text NOT NULL, bytes int NOT NULL, ack_status int NOT NULL,
 verified boolean NOT NULL, outcome text NOT NULL, duplicates int NOT NULL DEFAULT 0,
 delivery text, checksum text, projection text, label text, erased boolean DEFAULT false,
 workflow_state text DEFAULT 'none', UNIQUE(space,endpoint_id,delivery), UNIQUE(space,id),
 FOREIGN KEY(space,endpoint_id) REFERENCES endpoints(space,id)
);
CREATE INDEX IF NOT EXISTS recent ON events(space,endpoint_id,received_at DESC,id DESC);
CREATE INDEX IF NOT EXISTS expiry ON events(space,received_at);
CREATE TABLE IF NOT EXISTS feed (
 space text NOT NULL, endpoint_id uuid NOT NULL, seq bigint NOT NULL, event_id uuid NOT NULL, kind text NOT NULL,
 created_at timestamptz DEFAULT now(), PRIMARY KEY(space,endpoint_id,seq)
);
CREATE INDEX IF NOT EXISTS feed_time ON feed(space,created_at);
CREATE TABLE IF NOT EXISTS drafts (
 id uuid PRIMARY KEY, space text NOT NULL, endpoint_id uuid NOT NULL, contributors text[] NOT NULL,
 revision int DEFAULT 1, plan jsonb NOT NULL, evidence text, created_at timestamptz DEFAULT now(),
 FOREIGN KEY(space,endpoint_id) REFERENCES endpoints(space,id)
);
CREATE TABLE IF NOT EXISTS versions (
 version_id uuid PRIMARY KEY, space text NOT NULL, endpoint_id uuid NOT NULL,
 version int NOT NULL, plan jsonb NOT NULL, contributors text[], reviewer text NOT NULL, policy text NOT NULL, digest text NOT NULL,
 UNIQUE(space,endpoint_id,version), UNIQUE(space,version_id), FOREIGN KEY(space,endpoint_id) REFERENCES endpoints(space,id)
);
CREATE TABLE IF NOT EXISTS runs (
 run_id uuid PRIMARY KEY, space text NOT NULL, event_id uuid NOT NULL, version_id uuid NOT NULL, parent uuid,
 state text DEFAULT 'ready', trace jsonb DEFAULT '[]', dry_run boolean DEFAULT false,
 created_at timestamptz DEFAULT now(), available_at timestamptz DEFAULT now(), lease_until timestamptz,
 generation int DEFAULT 0, cursor int DEFAULT 0, attempt int DEFAULT 0, inference text, warned boolean DEFAULT false,
 FOREIGN KEY(space,event_id) REFERENCES events(space,id) ON DELETE CASCADE,
 FOREIGN KEY(space,version_id) REFERENCES versions(space,version_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS single_run ON runs(space,event_id) WHERE NOT dry_run;
CREATE INDEX IF NOT EXISTS ready ON runs(space,available_at) WHERE state IN ('ready','retry_wait','running');
CREATE TABLE IF NOT EXISTS effects (
 space text NOT NULL, event_id uuid NOT NULL, id text PRIMARY KEY, digest text NOT NULL,
 status text NOT NULL, attempts int DEFAULT 0, updated_at timestamptz DEFAULT now(),
 FOREIGN KEY(space,event_id) REFERENCES events(space,id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS audit (
 space text NOT NULL, actor text NOT NULL, action text NOT NULL, resource text,
 at timestamptz DEFAULT clock_timestamp(), context jsonb DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS audits ON audit(space,at DESC);
CREATE TABLE IF NOT EXISTS commands (
 space text NOT NULL, actor text NOT NULL, key uuid NOT NULL, digest text NOT NULL,
 result jsonb, created_at timestamptz DEFAULT now(), PRIMARY KEY(space,actor,key)
);
CREATE TABLE IF NOT EXISTS purges (space text NOT NULL,job_id uuid PRIMARY KEY,event_id uuid NOT NULL,created_at timestamptz DEFAULT now());
-- The session cookie and CSRF token never enter the database.
CREATE TABLE IF NOT EXISTS app_sessions(
 space text NOT NULL, key_hash text NOT NULL, login_name text NOT NULL,
 binding text NOT NULL, expires_at timestamptz NOT NULL,
 PRIMARY KEY(space,key_hash)
);
CREATE INDEX IF NOT EXISTS session_expiry ON app_sessions(space,expires_at);
CREATE TABLE IF NOT EXISTS app_totp_steps(
 space text NOT NULL, actor text NOT NULL, last_step bigint NOT NULL,
 PRIMARY KEY(space,actor)
);
DO $$
DECLARE t text;
BEGIN
 FOREACH t IN ARRAY ARRAY['endpoints','events','feed','drafts','versions','runs','effects','audit','commands','purges','lookup','app_sessions','app_totp_steps']
 LOOP
 EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
 EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
 IF NOT EXISTS (SELECT FROM pg_policies WHERE schemaname='public' AND tablename=t AND policyname='workspace') THEN
 EXECUTE format('CREATE POLICY workspace ON %I USING (space = current_setting(''app.space'', true)) WITH CHECK (space = current_setting(''app.space'', true))',t);
 END IF;
 END LOOP;
END $$;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO switchyard;
GRANT SELECT,INSERT,UPDATE,DELETE ON endpoints,events,drafts,feed,runs,commands,effects,lookup,purges TO switchyard;
GRANT SELECT,INSERT ON versions,audit TO switchyard;
REVOKE ALL ON lookup,app_sessions,app_totp_steps FROM PUBLIC;
GRANT SELECT,INSERT,DELETE ON app_sessions TO switchyard;
GRANT SELECT,INSERT,UPDATE ON app_totp_steps TO switchyard;

-- A volatile, invoker-rights function runs in one implicit transaction. The
-- workspace setting is local to that transaction, even when the pool reuses a socket.
DROP FUNCTION IF EXISTS identify_hook(text);
-- At the unauthenticated boundary, probe only the configured workspaces. No
-- unrestricted lookup privilege, SECURITY DEFINER or global directory scan.
CREATE OR REPLACE FUNCTION identify_route(p_route text,p_candidates text[],p_profile text)
RETURNS TABLE (space text,id uuid,key_alias text,capture text)
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public AS $$
DECLARE s text;
BEGIN
 FOREACH s IN ARRAY p_candidates LOOP
  PERFORM set_config('app.space',s,true);
  RETURN QUERY SELECT e.space,e.id,e.key_alias,e.capture
    FROM endpoints e JOIN lookup l ON l.hash=e.route AND l.space=e.space
    WHERE l.hash=p_route AND e.profile=p_profile AND e.active AND e.expires_at>clock_timestamp();
  IF FOUND THEN RETURN; END IF;
 END LOOP;
END $$;

CREATE OR REPLACE FUNCTION record_hook(
 p_space text,p_route text,p_id uuid,p_method text,p_media text,p_bytes int,p_outcome text,
 p_projection text,p_delivery text,p_checksum text,p_alias text,p_capture text,p_run uuid)
RETURNS TABLE(status int,receipt uuid,duplicate boolean)
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public AS $$
DECLARE ep endpoints%ROWTYPE; old events%ROWTYPE; queue boolean; signed boolean;
BEGIN
 PERFORM set_config('app.space',p_space,true);
 signed := p_delivery IS NOT NULL;
 SELECT * INTO ep FROM endpoints WHERE route=p_route AND active FOR UPDATE;
 IF NOT FOUND OR ep.expires_at<=clock_timestamp() OR ep.profile<>(CASE WHEN signed THEN 'standard-v1' ELSE 'lab' END)
    OR (signed AND (ep.key_alias IS DISTINCT FROM p_alias OR ep.capture IS DISTINCT FROM p_capture))
 THEN RETURN; END IF;
 status:=CASE WHEN p_method='HEAD' THEN 204 ELSE ep.ack_status END;
 receipt:=p_id; duplicate:=false;
 IF signed THEN
  SELECT * INTO old FROM events WHERE endpoint_id=ep.id AND delivery=p_delivery;
  IF FOUND THEN
   IF old.checksum IS DISTINCT FROM p_checksum THEN status:=409; RETURN NEXT; RETURN; END IF;
   UPDATE events SET duplicates=duplicates+1 WHERE id=old.id;
   status:=old.ack_status; receipt:=old.id; duplicate:=true;
   IF old.erased THEN RETURN NEXT; RETURN; END IF;
  END IF;
 END IF;
 IF NOT duplicate THEN
  queue:=signed AND p_projection IS NOT NULL AND ep.active_version IS NOT NULL;
  INSERT INTO events(id,space,endpoint_id,method,media,bytes,ack_status,verified,outcome,delivery,checksum,projection,workflow_state)
   VALUES(p_id,p_space,ep.id,p_method,p_media,p_bytes,status,signed,
    CASE WHEN queue THEN 'queued' WHEN ep.capture='metadata' THEN 'captured' ELSE p_outcome END,
    p_delivery,p_checksum,CASE WHEN ep.capture<>'metadata' THEN p_projection END,CASE WHEN queue THEN 'pending' ELSE 'none' END);
  IF queue THEN
   INSERT INTO runs(space,run_id,event_id,version_id) VALUES(p_space,p_run,p_id,ep.active_version);
  END IF;
 END IF;
 UPDATE endpoints SET seq=seq+1 WHERE id=ep.id;
 INSERT INTO feed(space,endpoint_id,seq,event_id,kind) VALUES(p_space,ep.id,ep.seq+1,receipt,CASE WHEN duplicate THEN 'duplicate' ELSE 'receipt' END);
 RETURN NEXT;
END $$;
REVOKE EXECUTE ON FUNCTION identify_route(text,text[],text),record_hook(text,text,uuid,text,text,int,text,text,text,text,text,text,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION identify_route(text,text[],text),record_hook(text,text,uuid,text,text,int,text,text,text,text,text,text,uuid) TO switchyard;

-- Never keep the endpoint lock across a network call. The worker presents the
-- lease generation at both the authorization and the completion checkpoint.
CREATE OR REPLACE FUNCTION prepare_notice(p_space text,p_ep uuid,p_run uuid,p_gen int,p_effect text,p_sha text)
RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public AS $$
DECLARE ep endpoints%ROWTYPE; job runs%ROWTYPE; prior effects%ROWTYPE;
BEGIN
 PERFORM set_config('app.space',p_space,true);
 SELECT * INTO ep FROM endpoints WHERE id=p_ep FOR UPDATE;
 IF NOT FOUND OR NOT ep.active OR ep.expires_at<=clock_timestamp() THEN RETURN 'blocked'; END IF;
 SELECT * INTO job FROM runs WHERE run_id=p_run AND generation=p_gen AND state='running'
   AND lease_until>clock_timestamp() AND NOT dry_run FOR UPDATE;
 IF NOT FOUND OR NOT EXISTS (SELECT FROM events WHERE id=job.event_id AND endpoint_id=p_ep AND NOT erased)
 THEN RETURN 'blocked'; END IF;
 INSERT INTO effects(space,event_id,id,digest,status) VALUES(p_space,job.event_id,p_effect,p_sha,'pending') ON CONFLICT DO NOTHING;
 SELECT * INTO prior FROM effects WHERE id=p_effect FOR UPDATE;
 IF NOT FOUND OR prior.digest<>p_sha OR prior.event_id<>job.event_id THEN RETURN 'conflict'; END IF;
 IF prior.status='confirmed' THEN RETURN 'confirmed'; END IF;
 IF prior.attempts>=5 THEN RETURN 'exhausted'; END IF;
 UPDATE effects SET attempts=attempts+1,status='in_flight',updated_at=now() WHERE id=p_effect;
 RETURN 'send';
END $$;
CREATE OR REPLACE FUNCTION finish_step(p_space text,p_ep uuid,p_run uuid,p_gen int,p_effect text,p_status text,
 p_state text,p_delay float8,p_trace jsonb,p_advance int,p_attempt int,p_inference text,p_warned boolean,p_flow text,p_tag text,p_emit boolean)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public AS $$
DECLARE ev uuid; new_seq bigint;
BEGIN
 PERFORM set_config('app.space',p_space,true);
 PERFORM 1 FROM endpoints WHERE id=p_ep FOR UPDATE;
 IF NOT FOUND THEN RETURN false; END IF;
 UPDATE runs SET state=p_state,lease_until=NULL,available_at=clock_timestamp()+p_delay*interval '1 second',
   trace=trace||p_trace,cursor=cursor+p_advance,attempt=p_attempt,inference=coalesce(p_inference,inference),warned=warned OR p_warned
   WHERE run_id=p_run AND generation=p_gen AND state='running' AND lease_until>clock_timestamp() AND NOT dry_run
   RETURNING event_id INTO ev;
 IF NOT FOUND THEN RETURN false; END IF;
 IF p_effect<>'' THEN
   UPDATE effects SET status=p_status,updated_at=now() WHERE id=p_effect AND event_id=ev;
 END IF;
 UPDATE events SET workflow_state=p_flow,label=coalesce(p_tag,label) WHERE id=ev AND endpoint_id=p_ep AND NOT erased;
 IF NOT FOUND THEN RAISE EXCEPTION 'Event no longer available'; END IF;
 IF p_emit THEN
  UPDATE endpoints SET seq=seq+1 WHERE id=p_ep RETURNING seq INTO new_seq;
  INSERT INTO feed(space,endpoint_id,seq,event_id,kind) VALUES(p_space,p_ep,new_seq,ev,'run');
 END IF;
 RETURN true;
END $$;
REVOKE EXECUTE ON FUNCTION prepare_notice(text,uuid,uuid,int,text,text),finish_step(text,uuid,uuid,int,text,text,text,float8,jsonb,int,int,text,boolean,text,text,boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION prepare_notice(text,uuid,uuid,int,text,text),finish_step(text,uuid,uuid,int,text,text,text,float8,jsonb,int,int,text,boolean,text,text,boolean) TO switchyard;

-- One round trip per claim. Keep lease acquisition, generation increment and
-- snapshot of the immutable workflow in the same scoped database statement.
CREATE OR REPLACE FUNCTION claim_run(p_candidates text[])
RETURNS TABLE(job runs,projection text,received_at timestamptz,endpoint_id uuid,plan jsonb,policy text)
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public AS $$
DECLARE s text;
BEGIN
 FOREACH s IN ARRAY p_candidates LOOP
  PERFORM set_config('app.space',s,true);
  RETURN QUERY WITH candidate AS (
   SELECT r.run_id FROM runs r JOIN events e ON r.event_id=e.id JOIN endpoints ep ON e.endpoint_id=ep.id
   WHERE r.state IN ('ready','retry_wait','running') AND (r.state!='running' OR r.lease_until<now())
    AND r.available_at<=now() AND ep.active AND ep.expires_at>now() AND NOT e.erased AND NOT r.dry_run
   ORDER BY r.available_at,r.run_id LIMIT 1 FOR UPDATE OF r SKIP LOCKED
  )
  UPDATE runs r SET generation=r.generation+1,state='running',lease_until=now()+interval '30 seconds'
   FROM candidate c,events e,versions v
   WHERE r.run_id=c.run_id AND r.event_id=e.id AND v.version_id=r.version_id
   RETURNING r,e.projection,e.received_at,e.endpoint_id,v.plan,v.policy;
  IF FOUND THEN RETURN; END IF;
 END LOOP;
END $$;
REVOKE EXECUTE ON FUNCTION claim_run(text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION claim_run(text[]) TO switchyard;
