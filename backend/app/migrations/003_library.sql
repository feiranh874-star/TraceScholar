ALTER TABLE collections ADD COLUMN created_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE collection_papers ADD COLUMN position integer NOT NULL DEFAULT 0;
-- Shared library owner only. No login credentials.
INSERT INTO users(id, username, password_hash)
VALUES ('00000000-0000-0000-0000-000000000001', '@shared', '!');
