-- Platform migrate hook. Application schema and role grants run at process start
-- because they depend on generated hosted credentials stored in hosted_private.
CREATE TABLE IF NOT EXISTS hosted_private (
  id int PRIMARY KEY CHECK (id = 1),
  payload jsonb NOT NULL,
  enrollment jsonb NOT NULL,
  setup_open boolean NOT NULL DEFAULT true
);
