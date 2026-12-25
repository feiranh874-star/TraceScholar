CREATE TABLE users (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 username text NOT NULL UNIQUE CHECK (username = lower(username)),
 password_hash text NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE sessions (
 token_hash text PRIMARY KEY, owner_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
 expires_at timestamptz NOT NULL
);
CREATE TABLE papers (
 id uuid PRIMARY KEY, owner_id uuid NOT NULL REFERENCES users,
 storage_key text NOT NULL UNIQUE, metadata jsonb NOT NULL DEFAULT '{}',
 UNIQUE(owner_id,id)
);
CREATE TABLE collections (
 id uuid PRIMARY KEY, owner_id uuid NOT NULL REFERENCES users, name text NOT NULL,
 UNIQUE(owner_id,id), UNIQUE(owner_id,name)
);
CREATE TABLE collection_papers (
 owner_id uuid NOT NULL, collection_id uuid NOT NULL, paper_id uuid NOT NULL,
 PRIMARY KEY(owner_id,collection_id,paper_id),
 FOREIGN KEY(owner_id,collection_id) REFERENCES collections(owner_id,id) ON DELETE CASCADE,
 FOREIGN KEY(owner_id,paper_id) REFERENCES papers(owner_id,id) ON DELETE CASCADE
);
CREATE TABLE notes (
 id uuid PRIMARY KEY, owner_id uuid NOT NULL REFERENCES users, title text NOT NULL,
 html text NOT NULL, revision bigint NOT NULL DEFAULT 1, updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE jobs (
 id uuid PRIMARY KEY, owner_id uuid NOT NULL REFERENCES users, kind text NOT NULL,
 status text NOT NULL, progress jsonb NOT NULL DEFAULT '{}', updated_at timestamptz NOT NULL DEFAULT now()
);
