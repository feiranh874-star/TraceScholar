"""Write-through, single-instance persistence mirror backed by Backblaze B2."""

from __future__ import annotations

import os
import hashlib
import threading
import time
from pathlib import Path, PurePosixPath
from typing import Any

from app import papers

_LOCK = threading.RLock()
_CLIENT: Any = None
_READY = False
_READY_EVENT = threading.Event()
_STOP = threading.Event()
_THREAD: threading.Thread | None = None
_BOOTSTRAP_THREAD: threading.Thread | None = None
_PREFIX = ""
_KNOWN_LOCAL: dict[str, tuple[int, int, int]] = {}
_KNOWN_REMOTE: set[str] = set()
_LAST_ERROR: str | None = None
_SYNC_INTERVAL_SECONDS = 5


def enabled() -> bool:
    return os.getenv("B2_ENABLED", "false").strip().lower() in {"1", "true", "yes", "on"}


def wait_until_ready(timeout: float = 15.0) -> bool:
    """Wait for the initial remote cache restore before reading the library."""
    if not enabled() or _READY:
        return True
    _READY_EVENT.wait(max(0.0, timeout))
    return _READY


def _configuration() -> tuple[str, str, str, str, str, str]:
    endpoint = os.getenv("B2_ENDPOINT_URL", "").strip().rstrip("/")
    region = os.getenv("B2_REGION", "").strip()
    bucket = os.getenv("B2_BUCKET", "").strip()
    access_key = os.getenv("B2_KEY_ID", "").strip()
    secret_key = os.getenv("B2_APPLICATION_KEY", "").strip()
    prefix = os.getenv("B2_PREFIX", "tracescholar/production").strip().strip("/")
    if not all((endpoint, region, bucket, access_key, secret_key)):
        raise RuntimeError(
            "B2 已启用，但 B2_ENDPOINT_URL、B2_REGION、B2_BUCKET、B2_KEY_ID、B2_APPLICATION_KEY 尚未全部配置。"
        )
    if not endpoint.startswith("https://"):
        raise RuntimeError("B2_ENDPOINT_URL 必须使用 HTTPS。")
    if not bucket or any(part in {".", ".."} for part in PurePosixPath(prefix).parts):
        raise RuntimeError("B2_BUCKET 或 B2_PREFIX 配置无效。")
    return endpoint, region, bucket, access_key, secret_key, prefix


def _client():
    global _CLIENT, _PREFIX
    if _CLIENT is None:
        endpoint, region, bucket, access_key, secret_key, prefix = _configuration()
        import boto3
        from botocore.config import Config

        _CLIENT = boto3.client(
            "s3",
            endpoint_url=endpoint,
            region_name=region,
            aws_access_key_id=access_key,
            aws_secret_access_key=secret_key,
            config=Config(
                signature_version="s3v4",
                connect_timeout=10,
                read_timeout=60,
                retries={"max_attempts": 4, "mode": "standard"},
            ),
        )
        _PREFIX = prefix
    return _CLIENT


def _object_key(relative: str) -> str:
    return f"{_PREFIX}/{relative}" if _PREFIX else relative


def _relative_from_key(key: str) -> str | None:
    expected = f"{_PREFIX}/" if _PREFIX else ""
    if expected and not key.startswith(expected):
        return None
    value = key[len(expected):] if expected else key
    path = PurePosixPath(value)
    if not value or path.is_absolute() or path.as_posix() != value or any(part in {"", ".", ".."} for part in path.parts):
        return None
    return value


def _list_objects():
    client = _client()
    prefix = f"{_PREFIX}/" if _PREFIX else ""
    token = None
    while True:
        request = {"Bucket": os.environ["B2_BUCKET"].strip(), "Prefix": prefix}
        if token:
            request["ContinuationToken"] = token
        page = client.list_objects_v2(**request)
        for item in page.get("Contents", []):
            relative = _relative_from_key(item.get("Key", ""))
            if relative:
                yield relative, item
        if not page.get("IsTruncated"):
            break
        token = page.get("NextContinuationToken")
        if not token:
            raise RuntimeError("B2 返回了不完整的对象列表，已停止同步。")


def _iter_local_files():
    root = papers.DATA_DIR
    if not root.exists():
        return
    for path in root.rglob("*"):
        try:
            relative = path.relative_to(root)
            if any(part.startswith(".") for part in relative.parts) or path.is_symlink() or not path.is_file():
                continue
            if path.name.endswith((".tmp", ".part", ".rollback")):
                continue
            yield path, relative.as_posix()
        except OSError:
            continue


def _signature(path: Path) -> tuple[int, int, int]:
    stat = path.stat()
    return stat.st_size, stat.st_mtime_ns, stat.st_ctime_ns


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as source:
        for block in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def _upload(path: Path, relative: str) -> None:
    before = _signature(path)
    checksum = _sha256(path)
    # Avoid marking a moving file as synchronized. Atomic writers normally
    # replace whole files, but OCR and task workers can update nearby records.
    if _signature(path) != before:
        _KNOWN_LOCAL.pop(relative, None)
        return
    _client().upload_file(
        str(path), os.environ["B2_BUCKET"].strip(), _object_key(relative),
        ExtraArgs={"Metadata": {"sha256": checksum}},
    )
    _KNOWN_REMOTE.add(relative)
    if _signature(path) == before:
        _KNOWN_LOCAL[relative] = before
    else:
        _KNOWN_LOCAL.pop(relative, None)


def _delete_remote_keys(keys: list[str]) -> None:
    """Delete remote objects and retain bookkeeping for any failed keys."""
    if not keys:
        return
    client = _client()
    bucket = os.environ["B2_BUCKET"].strip()
    for start in range(0, len(keys), 1000):
        batch = keys[start:start + 1000]
        result = client.delete_objects(
            Bucket=bucket,
            Delete={"Objects": [{"Key": _object_key(key)} for key in batch], "Quiet": True},
        )
        errors = result.get("Errors", [])
        deleted_keys = {
            _relative_from_key(item.get("Key", ""))
            for item in result.get("Deleted", [])
        }
        if not errors:
            # Quiet responses may omit Deleted entries on S3-compatible APIs.
            deleted_keys.update(batch)
        for key in deleted_keys:
            if key:
                _KNOWN_REMOTE.discard(key)
                _KNOWN_LOCAL.pop(key, None)
        if errors:
            raise RuntimeError("B2 未能删除全部对象，已保留失败对象的同步记录。")


def sync_file(path: Path) -> None:
    """Write through a single completed file update when remote persistence is active."""
    global _LAST_ERROR
    if not enabled() or not _READY:
        return
    try:
        path = Path(path)
        relative = path.relative_to(papers.DATA_DIR).as_posix()
        if any(part.startswith(".") for part in PurePosixPath(relative).parts) or path.name.endswith((".tmp", ".part", ".rollback")):
            return
        if not path.is_file() or path.is_symlink():
            return
        with _LOCK:
            current = _signature(path)
            if _KNOWN_LOCAL.get(relative) != current:
                _upload(path, relative)
            _LAST_ERROR = None
    except Exception as error:
        _LAST_ERROR = str(error)
        from fastapi import HTTPException
        raise HTTPException(503, "资料已在当前实例写入，但尚未同步到远程存储。请检查 B2 配置后重试。") from error


def sync_path(path: Path) -> None:
    """Synchronously persist a completed file or directory tree."""
    path = Path(path)
    if path.is_file():
        sync_file(path)
    elif path.is_dir():
        for file, _ in _iter_local_files():
            if file == path or path in file.parents:
                sync_file(file)


def delete_path(path: Path) -> None:
    """Delete matching remote objects before deleting the local source."""
    global _LAST_ERROR
    if not enabled() or not _READY:
        return
    path = Path(path)
    try:
        relative = path.relative_to(papers.DATA_DIR).as_posix()
    except ValueError:
        return
    if any(part.startswith(".") for part in PurePosixPath(relative).parts):
        return
    with _LOCK:
        targets = [name for name in _KNOWN_REMOTE if name == relative or name.startswith(relative.rstrip("/") + "/")]
        try:
            _delete_remote_keys(targets)
        except Exception as error:
            _LAST_ERROR = str(error)
            from fastapi import HTTPException
            raise HTTPException(503, "远程资料尚未删除成功，本地资料已保留。请检查 B2 连接后重试。") from error
        _LAST_ERROR = None


def delete_file(path: Path) -> None:
    delete_path(path)
    Path(path).unlink(missing_ok=True)


def _bootstrap() -> None:
    global _READY, _LAST_ERROR
    root = papers.DATA_DIR
    root.mkdir(parents=True, exist_ok=True)
    bucket = os.environ["B2_BUCKET"].strip()
    with _LOCK:
        remote = {relative: item for relative, item in _list_objects()}
        local = {relative: path for path, relative in _iter_local_files()}

        # B2 is authoritative for existing object names. A checksum in object
        # metadata avoids downloading files that already match the local cache.
        for relative, item in remote.items():
            destination = root / Path(*PurePosixPath(relative).parts)
            destination.parent.mkdir(parents=True, exist_ok=True)
            remote_meta = _client().head_object(Bucket=bucket, Key=item["Key"]).get("Metadata", {})
            local_matches = (destination.is_file() and not destination.is_symlink()
                             and destination.stat().st_size == item.get("Size")
                             and remote_meta.get("sha256")
                             and _sha256(destination) == remote_meta.get("sha256"))
            if not local_matches:
                temporary = destination.with_name(destination.name + ".b2-download.tmp")
                with temporary.open("wb") as output:
                    _client().download_fileobj(bucket, item["Key"], output)
                os.replace(temporary, destination)
            _KNOWN_LOCAL[relative] = _signature(destination)
            _KNOWN_REMOTE.add(relative)

        # Objects created before B2 was configured are migrated once. New local
        # files are then mirrored individually as the application writes them.
        for relative, path in local.items():
            if relative not in remote:
                _upload(path, relative)
        _READY = True
        _LAST_ERROR = None
        _READY_EVENT.set()


def _sync_changes() -> None:
    global _LAST_ERROR
    with _LOCK:
        current = {}
        for path, relative in _iter_local_files():
            signature = _signature(path)
            current[relative] = signature
            if _KNOWN_LOCAL.get(relative) != signature:
                _upload(path, relative)
        deleted = _KNOWN_REMOTE - current.keys()
        if deleted:
            _delete_remote_keys(list(deleted))
        _LAST_ERROR = None


def _sync_loop() -> None:
    while not _STOP.wait(_SYNC_INTERVAL_SECONDS):
        try:
            _sync_changes()
        except Exception as error:
            global _LAST_ERROR
            _LAST_ERROR = str(error)


def start() -> None:
    global _THREAD, _PREFIX, _READY
    if not enabled():
        return
    _READY = False
    _READY_EVENT.clear()
    _PREFIX = _configuration()[5]
    _bootstrap()
    _STOP.clear()
    _THREAD = threading.Thread(target=_sync_loop, name="tracescholar-b2-sync", daemon=True)
    _THREAD.start()


def _start_background() -> None:
    """Run the initial B2 hydration without blocking web-server startup."""
    global _LAST_ERROR, _BOOTSTRAP_THREAD
    try:
        start()
    except Exception as error:  # Keep the app available if storage is temporarily unavailable.
        _LAST_ERROR = str(error)
        print(f"TraceScholar B2 bootstrap failed: {error}", flush=True)
    finally:
        _READY_EVENT.set()
        _BOOTSTRAP_THREAD = None


def start_background() -> None:
    """Start B2 hydration in a daemon thread and return immediately.

    Render's health check must be able to reach the API while a cold start is
    downloading the paper cache. The bootstrap still uploads local files and
    restores remote files, but it no longer holds the ASGI lifespan open.
    """
    global _BOOTSTRAP_THREAD
    if not enabled():
        return
    if _READY or (_BOOTSTRAP_THREAD and _BOOTSTRAP_THREAD.is_alive()):
        return
    _STOP.clear()
    _BOOTSTRAP_THREAD = threading.Thread(
        target=_start_background,
        name="tracescholar-b2-bootstrap",
        daemon=True,
    )
    _BOOTSTRAP_THREAD.start()


def stop() -> None:
    if not enabled():
        return
    _STOP.set()
    if _BOOTSTRAP_THREAD and _BOOTSTRAP_THREAD.is_alive():
        _BOOTSTRAP_THREAD.join(timeout=10)
    if not _READY:
        return
    if _THREAD:
        _THREAD.join(timeout=10)
    _sync_changes()


def health() -> dict[str, Any]:
    return {"enabled": enabled(), "ready": _READY if enabled() else False, "last_error": _LAST_ERROR}

