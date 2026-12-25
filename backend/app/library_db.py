"""Single-worker shared library. Callers serialize mutations with _STORE_LOCK."""
import os
from contextlib import contextmanager
from uuid import UUID

from fastapi import HTTPException

OWNER = UUID(int=1)


def enabled():
    return os.getenv("TS_POSTGRES") == "1" and os.getenv("TS_LIBRARY_DB") == "1"


@contextmanager
def transaction():
    import psycopg
    try:
        with psycopg.connect(connect_timeout=5) as conn:
            yield conn
    except psycopg.IntegrityError as exc:
        raise HTTPException(409, "论文或收藏夹已变化，请刷新后重试。") from exc
    except psycopg.Error as exc:
        raise HTTPException(503, "论文库数据库暂不可用，请稍后重试。") from exc


def records(identifier=None, archived=False):
    sql = """
        SELECT p.metadata, ARRAY(
            SELECT m.collection_id::text FROM collection_papers m
            WHERE m.owner_id=p.owner_id AND m.paper_id=p.id ORDER BY m.position
        ) FROM papers p WHERE p.owner_id=%s
    """
    if identifier is None:
        sql += " AND COALESCE((metadata->>'archived')::boolean,false)=%s"
        arg = archived
    else:
        sql += " AND p.id=%s"
        arg = UUID(str(identifier))
    with transaction() as conn:
        return [dict(data, collection_ids=ids)
                for data, ids in conn.execute(sql, (OWNER, arg))]


def collections():
    with transaction() as conn:
        return [dict(id=str(key), name=name, created_at=created.isoformat())
                for key, name, created in conn.execute(
                    "SELECT id,name,created_at FROM collections WHERE owner_id=%s ORDER BY created_at,id",
                    (OWNER,))]


def save_collections(items):
    with transaction() as conn:
        conn.execute("DELETE FROM collections WHERE owner_id=%s AND NOT (id=ANY(%s::uuid[]))",
                     (OWNER, [UUID(c["id"]) for c in items]))
        for item in items:
            conn.execute("""
                INSERT INTO collections(id,owner_id,name,created_at) VALUES (%s,%s,%s,%s)
                ON CONFLICT(owner_id,id) DO UPDATE SET name=excluded.name
                WHERE collections.name IS DISTINCT FROM excluded.name
            """, (item["id"], OWNER, item["name"], item["created_at"]))


def save(metadata, *, create=False, replacement=None):
    from psycopg.types.json import Jsonb
    data = metadata.copy()
    ids = data.pop("collection_ids", [])
    key = UUID(str(data["paper_id"]))
    with transaction() as conn:
        if create:
            conn.execute("INSERT INTO papers(id,owner_id,storage_key,metadata) VALUES (%s,%s,%s,%s)",
                         (key, OWNER, f"papers/{key}/source.pdf", Jsonb(data)))
        else:
            updated = conn.execute("UPDATE papers SET metadata=%s WHERE owner_id=%s AND id=%s",
                                   (Jsonb(data), OWNER, key))
            if not updated.rowcount:
                raise HTTPException(404, "论文不存在。")
            conn.execute("DELETE FROM collection_papers WHERE owner_id=%s AND paper_id=%s",
                         (OWNER, key))
        for position, folder in enumerate(dict.fromkeys(ids)):
            conn.execute("""
                INSERT INTO collection_papers(owner_id,paper_id,collection_id,position)
                VALUES (%s,%s,%s,%s)
            """, (OWNER, key, folder, position))
        if replacement:
            changed = conn.execute("""
                UPDATE papers SET metadata=metadata || %s WHERE owner_id=%s AND id=%s
            """, (Jsonb(dict(archived=True, replaced_by=str(key))), OWNER, replacement["paper_id"]))
            if not changed.rowcount:
                raise HTTPException(409, "待替换的论文已不存在。")


def delete(key):
    with transaction() as conn:
        conn.execute("DELETE FROM papers WHERE owner_id=%s AND id=%s", (OWNER, key))
