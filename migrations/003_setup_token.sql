ALTER TABLE hosted_private ADD COLUMN IF NOT EXISTS setup_owner text;
ALTER TABLE hosted_private ADD COLUMN IF NOT EXISTS setup_token text;
