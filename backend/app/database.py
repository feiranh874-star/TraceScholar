"""Opt-in PostgreSQL schema management. Connection details come from PG*."""
import hashlib
import os
from pathlib import Path


def migrate():
    import psycopg
    paths = sorted(Path(__file__).with_name("migrations").glob("*.sql"))
    if not paths:
        raise RuntimeError("Missing database migrations")
    scripts = [(p.name, p.read_bytes()) for p in paths]
    versions = [(name, hashlib.sha256(sql).hexdigest()) for name, sql in scripts]
    with psycopg.connect(connect_timeout=5) as conn:
        conn.execute("SET LOCAL lock_timeout = '15s'")
        conn.execute("SELECT pg_advisory_xact_lock(812735)")
        conn.execute("""CREATE TABLE IF NOT EXISTS schema_migrations (
            version text PRIMARY KEY, checksum text NOT NULL,
            applied_at timestamptz NOT NULL DEFAULT now())""")
        applied = conn.execute("SELECT version, checksum FROM schema_migrations ORDER BY version").fetchall()
        if applied != versions[:len(applied)]:
            raise RuntimeError("Migration history differs from installed scripts")
        for i in range(len(applied), len(scripts)):
            conn.execute(scripts[i][1].decode("utf-8"))
            conn.execute("INSERT INTO schema_migrations(version,checksum) VALUES (%s,%s)", versions[i])
    return versions[-1][0]


if __name__ == "__main__":
    if os.getenv("TS_POSTGRES") != "1":
        raise SystemExit("Enable TS_POSTGRES first")
    print(migrate())
