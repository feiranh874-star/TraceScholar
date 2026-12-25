CREATE INDEX notes_recent ON notes(owner_id,updated_at DESC);
CREATE INDEX jobs_recent ON jobs(owner_id,status,updated_at DESC);
CREATE INDEX session_expiry ON sessions(expires_at);
CREATE INDEX paper_memberships ON collection_papers(owner_id,paper_id);
