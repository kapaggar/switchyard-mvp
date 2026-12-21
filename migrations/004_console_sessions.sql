-- Hosted console sessions and TOTP replay state (no workspace RLS).
CREATE TABLE IF NOT EXISTS console_sessions (
  key text PRIMARY KEY,
  payload jsonb NOT NULL,
  exp timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS console_sessions_exp ON console_sessions (exp);
CREATE TABLE IF NOT EXISTS totp_consumed (
  name text NOT NULL,
  step bigint NOT NULL,
  at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (name, step)
);
GRANT SELECT, INSERT, UPDATE, DELETE ON console_sessions, totp_consumed TO switchyard;