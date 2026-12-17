"""Local export and conservative merge-restore for the paper library."""

from __future__ import annotations

import hashlib
import hmac
import json
import os
import shutil
import stat
import tempfile
import threading
import time
import uuid
import zipfile
from pathlib import Path, PurePosixPath
from typing import Any
from urllib.parse import quote

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field
from starlette.background import BackgroundTask

from app import jobs, papers

router = APIRouter(prefix="/api/library", tags=["library-backup"])
FORMAT = "tracescholar-library-backup"
FORMAT_VERSION = 1
CHUNK_BYTES = 16 * 1024 * 1024
MAX_MANIFEST_BYTES = 8 * 1024 * 1024
MAX_FILES = 30_000
UPLOAD_TTL_SECONDS = 60 * 60
_UPLOAD_LOCK = threading.RLock()
_UPLOADS: dict[str, dict[str, Any]] = {}


class RestoreStart(BaseModel):
    total_bytes: int = Field(ge=1)


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def _regular_files(root: Path):
    """Yield explicit allow-listed runtime data, never configuration or secrets."""
    papers_dir = root / "papers"
    if papers_dir.exists():
        if papers_dir.is_symlink():
            raise HTTPException(500, "论文资料目录不能是符号链接，备份已取消。")
        for paper_dir in sorted(papers_dir.iterdir()):
            if paper_dir.name.startswith(".") or paper_dir.is_symlink() or not paper_dir.is_dir():
                continue
            try:
                uuid.UUID(paper_dir.name)
            except ValueError:
                continue
            for file in sorted(paper_dir.rglob("*")):
                if file.is_symlink() or not file.is_file() or any(part.startswith(".") for part in file.relative_to(root).parts):
                    continue
                yield file, file.relative_to(root).as_posix()
    for name in ("collections.json", "classification-settings.json", "tracking.json"):
        path = root / name
        if path.is_file() and not path.is_symlink():
            yield path, name
    for folder in ("jobs", "agent-runs"):
        directory = root / folder
        if not directory.exists() or directory.is_symlink() or not directory.is_dir():
            continue
        for path in sorted(directory.glob("*.json")):
            if path.is_file() and not path.is_symlink():
                yield path, path.relative_to(root).as_posix()


def _manifest_and_zip(target: Any) -> tuple[int, dict[str, Any]]:
    entries = []
    total = 0
    from app import ocr
    with ocr._LOCK, jobs._LOCK, papers._STORE_LOCK:
        files = list(_regular_files(papers.DATA_DIR))
        for path, relative in files:
            size = path.stat().st_size
            total += size
            entries.append({"path": relative, "size": size, "sha256": _sha256(path)})
        manifest = {
            "format": FORMAT,
            "version": FORMAT_VERSION,
            "created_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
            "contents": ["论文原 PDF 与解析文件", "收藏夹", "后台任务和 Agent 运行记录", "自动分类偏好"],
            "files": entries,
        }
        with zipfile.ZipFile(target, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=6) as archive:
            archive.writestr("manifest.json", json.dumps(manifest, ensure_ascii=False, indent=2))
            for path, relative in files:
                archive.write(path, relative)
    target.seek(0, os.SEEK_END)
    size = target.tell()
    target.seek(0)
    return size, manifest


@router.get("/backup")
def download_backup():
    """Create a downloadable archive containing user data, excluding secrets."""
    archive_file = tempfile.SpooledTemporaryFile(max_size=16 * 1024 * 1024, mode="w+b")
    size, manifest = _manifest_and_zip(archive_file)
    filename = f"TraceScholar-论文库备份-{time.strftime('%Y%m%d-%H%M%S', time.localtime())}.zip"
    encoded = quote(filename)

    def stream():
        try:
            while chunk := archive_file.read(1024 * 1024):
                yield chunk
        finally:
            archive_file.close()

    return StreamingResponse(
        stream(), media_type="application/zip",
        headers={
            "Content-Length": str(size),
            "Content-Disposition": f"attachment; filename*=UTF-8''{encoded}",
            "Cache-Control": "no-store",
            "X-Backup-Papers": str(sum(1 for item in manifest["files"] if item["path"].endswith("/metadata.json"))),
        },
        background=BackgroundTask(archive_file.close),
    )


def _cleanup_uploads() -> None:
    now = time.time()
    for identifier, entry in list(_UPLOADS.items()):
        if now - entry["created_at"] <= UPLOAD_TTL_SECONDS:
            continue
        entry["path"].unlink(missing_ok=True)
        _UPLOADS.pop(identifier, None)


@router.post("/backup/restore/start", status_code=201)
def start_restore(body: RestoreStart):
    """Begin a bounded chunk upload so large archives need not fit one request."""
    try:
        total_bytes = int(body.total_bytes)
    except (TypeError, ValueError):
        total_bytes = 0
    maximum = papers.MAX_STORAGE_BYTES + 8 * 1024 * 1024
    if total_bytes < 1 or total_bytes > maximum:
        raise HTTPException(413, f"备份文件超过当前资料容量及 ZIP 清单允许的上限（{maximum // (1024 * 1024)} MiB）。")
    with _UPLOAD_LOCK:
        _cleanup_uploads()
        if len(_UPLOADS) >= 2:
            raise HTTPException(429, "已有备份正在上传，请完成后重试。")
        identifier = str(uuid.uuid4())
        staging = papers.DATA_DIR / ".backup-staging"
        staging.mkdir(parents=True, exist_ok=True)
        for orphan in staging.glob("*.zip"):
            try:
                if time.time() - orphan.stat().st_mtime > UPLOAD_TTL_SECONDS:
                    orphan.unlink(missing_ok=True)
            except OSError:
                continue
        path = staging / f"{identifier}.zip"
        path.touch(exist_ok=False)
        _UPLOADS[identifier] = {"path": path, "total_bytes": total_bytes, "next_offset": 0, "created_at": time.time()}
    return {"upload_id": identifier, "chunk_bytes": CHUNK_BYTES, "total_bytes": total_bytes}


@router.put("/backup/restore/{upload_id}")
async def upload_restore_chunk(upload_id: uuid.UUID, offset: int, request: Request):
    chunk = await request.body()
    if not chunk or len(chunk) > CHUNK_BYTES:
        raise HTTPException(413, "备份分块大小无效，请重新选择备份文件。")
    with _UPLOAD_LOCK:
        entry = _UPLOADS.get(str(upload_id))
        if not entry:
            raise HTTPException(404, "备份上传已过期，请重新开始。")
        if offset != entry["next_offset"] or offset + len(chunk) > entry["total_bytes"]:
            raise HTTPException(409, "备份分块顺序不正确，请重新开始上传。")
        with entry["path"].open("ab") as stream:
            stream.write(chunk)
        entry["next_offset"] += len(chunk)
        return {"received_bytes": entry["next_offset"], "total_bytes": entry["total_bytes"]}


@router.delete("/backup/restore/{upload_id}", status_code=204)
def cancel_restore(upload_id: uuid.UUID):
    with _UPLOAD_LOCK:
        entry = _UPLOADS.pop(str(upload_id), None)
    if entry:
        entry["path"].unlink(missing_ok=True)
    return None


def _safe_archive_path(value: str) -> str:
    if not value or "\\" in value or "\x00" in value:
        raise HTTPException(400, "备份包含无效的文件路径，未恢复任何资料。")
    path = PurePosixPath(value)
    if path.is_absolute() or path.as_posix() != value or any(part in {"", ".", ".."} for part in path.parts):
        raise HTTPException(400, "备份包含不安全的文件路径，未恢复任何资料。")
    if value in {"collections.json", "classification-settings.json", "tracking.json"}:
        return value
    if len(path.parts) == 2 and path.parts[0] in {"jobs", "agent-runs"} and path.parts[1].endswith(".json"):
        try:
            uuid.UUID(path.parts[1][:-5])
        except ValueError as error:
            raise HTTPException(400, "备份中的任务标识无效，未恢复任何资料。") from error
        return value
    if len(path.parts) < 3 or path.parts[0] != "papers":
        raise HTTPException(400, "备份包含不支持的文件，未恢复任何资料。")
    try:
        canonical_id = str(uuid.UUID(path.parts[1]))
    except ValueError as error:
        raise HTTPException(400, "备份中的论文标识无效，未恢复任何资料。") from error
    if canonical_id != path.parts[1] or any(part.startswith(".") for part in path.parts[2:]):
        raise HTTPException(400, "备份包含不安全的文件路径，未恢复任何资料。")
    relative = path.parts[2:]
    simple_files = {"source.pdf", "metadata.json", "structure.json", "ocr-job.json"}
    if len(relative) == 1 and relative[0] in simple_files:
        return value
    if len(relative) == 2 and relative[0] in {"pages", "vision"} and relative[1].endswith(".json"):
        if len(relative[1]) == 11 and relative[1][:6].isdigit() and relative[1] == f"{int(relative[1][:6]):06d}.json":
            return value
    if (len(relative) == 3 and relative[0] == "translations" and relative[1] in {"zh", "en"}
            and len(relative[2]) == 11 and relative[2][:6].isdigit() and relative[2].endswith(".json")):
        return value
    raise HTTPException(400, "备份包含不支持的论文文件，未恢复任何资料。")


def _inspect_archive(archive_path: Path):
    try:
        archive = zipfile.ZipFile(archive_path, "r")
        infos = archive.infolist()
    except (OSError, zipfile.BadZipFile) as error:
        raise HTTPException(400, "备份文件损坏或不是 TraceScholar 备份 ZIP。") from error
    if len(infos) > MAX_FILES + 1:
        archive.close()
        raise HTTPException(413, "备份中的文件数量超出限制。")
    by_name = {}
    total_uncompressed = 0
    for info in infos:
        name = _safe_archive_path(info.filename) if info.filename != "manifest.json" else info.filename
        if info.is_dir() or name in by_name or info.flag_bits & 0x1:
            archive.close()
            raise HTTPException(400, "备份包含重复、加密或不支持的 ZIP 条目。")
        mode = (info.external_attr >> 16) & 0xFFFF
        if stat.S_ISLNK(mode):
            archive.close()
            raise HTTPException(400, "备份中包含符号链接，未恢复任何资料。")
        total_uncompressed += info.file_size
        if total_uncompressed > papers.MAX_STORAGE_BYTES + MAX_MANIFEST_BYTES:
            archive.close()
            raise HTTPException(413, "备份解压后的资料超过当前存储上限。")
        by_name[name] = info
    manifest_info = by_name.get("manifest.json")
    if manifest_info is None or manifest_info.file_size > MAX_MANIFEST_BYTES:
        archive.close()
        raise HTTPException(400, "备份清单缺失或过大。")
    try:
        manifest = json.loads(archive.read(manifest_info))
    except (json.JSONDecodeError, UnicodeDecodeError, OSError) as error:
        archive.close()
        raise HTTPException(400, "备份清单无法读取，未恢复任何资料。") from error
    if not isinstance(manifest, dict) or manifest.get("format") != FORMAT or manifest.get("version") != FORMAT_VERSION or not isinstance(manifest.get("files"), list):
        archive.close()
        raise HTTPException(400, "备份格式不受支持。")
    declared = {}
    for item in manifest["files"]:
        if not isinstance(item, dict) or not isinstance(item.get("path"), str):
            archive.close()
            raise HTTPException(400, "备份清单内容无效。")
        name = _safe_archive_path(item["path"])
        if name in declared or name == "manifest.json":
            archive.close()
            raise HTTPException(400, "备份清单包含重复文件。")
        declared[name] = item
    if set(by_name) != {"manifest.json", *declared}:
        archive.close()
        raise HTTPException(400, "备份清单与 ZIP 文件不一致。")
    for name, item in declared.items():
        info = by_name[name]
        expected_size = item.get("size")
        expected_hash = item.get("sha256")
        if (not isinstance(expected_size, int) or isinstance(expected_size, bool) or expected_size != info.file_size
                or not isinstance(expected_hash, str) or len(expected_hash) != 64
                or any(char not in "0123456789abcdef" for char in expected_hash.lower())):
            archive.close()
            raise HTTPException(400, "备份文件大小或校验信息无效。")
        digest = hashlib.sha256()
        with archive.open(info) as source:
            for block in iter(lambda: source.read(1024 * 1024), b""):
                digest.update(block)
        if not hmac.compare_digest(digest.hexdigest(), expected_hash):
            archive.close()
            raise HTTPException(400, f"备份文件校验失败：{name}。未恢复任何资料。")
    archive.close()
    return manifest, declared


def _json_from_archive(archive_path: Path, filename: str, default: Any):
    try:
        with zipfile.ZipFile(archive_path) as archive:
            info = archive.getinfo(filename)
            if info.file_size > MAX_MANIFEST_BYTES:
                raise HTTPException(413, f"备份中的 {filename} 过大。")
            return json.loads(archive.read(info))
    except KeyError:
        return default
    except (OSError, zipfile.BadZipFile, json.JSONDecodeError, UnicodeDecodeError) as error:
        raise HTTPException(400, f"备份中的 {filename} 无法读取。") from error


def _restore(archive_path: Path, upload_id: str) -> dict[str, Any]:
    manifest, declared = _inspect_archive(archive_path)
    paper_files: dict[str, list[str]] = {}
    auxiliary_files: list[str] = []
    for name in declared:
        if name.startswith("papers/"):
            paper_id = name.split("/", 2)[1]
            paper_files.setdefault(paper_id, []).append(name)
        elif name.startswith(("jobs/", "agent-runs/")):
            auxiliary_files.append(name)
    archive = zipfile.ZipFile(archive_path, "r")
    try:
        backup_collections = _json_from_archive(archive_path, "collections.json", {"items": []})
        if not isinstance(backup_collections, dict) or not isinstance(backup_collections.get("items", []), list):
            raise HTTPException(400, "备份中的收藏夹数据无效。")
        incoming_collections = backup_collections.get("items", [])
        seen_ids, seen_names = set(), set()
        for item in incoming_collections:
            if not isinstance(item, dict) or not isinstance(item.get("name"), str):
                raise HTTPException(400, "备份中的收藏夹数据无效。")
            try:
                identifier = str(uuid.UUID(item["id"]))
            except (ValueError, TypeError, KeyError) as error:
                raise HTTPException(400, "备份中的收藏夹标识无效。") from error
            name = item["name"].strip()
            if not name or len(name) > 80 or identifier in seen_ids or name.casefold() in seen_names:
                raise HTTPException(400, "备份中的收藏夹名称或标识重复。")
            item["id"] = identifier
            item["name"] = name
            seen_ids.add(identifier)
            seen_names.add(name.casefold())

        backup_classification = _json_from_archive(archive_path, "classification-settings.json", None)
        if backup_classification is not None and (not isinstance(backup_classification, dict) or not isinstance(backup_classification.get("enabled"), bool)):
            raise HTTPException(400, "备份中的自动分类设置无效。")

        backup_tracking = _json_from_archive(archive_path, "tracking.json", None)
        if backup_tracking is not None:
            if not isinstance(backup_tracking, dict) or not isinstance(backup_tracking.get("subscriptions", []), list) or not isinstance(backup_tracking.get("feedback", {}), dict):
                raise HTTPException(400, "备份中的追踪记录无效。")
            if any(not isinstance(item, dict) or not isinstance(item.get("id"), str) or not isinstance(item.get("query"), str) for item in backup_tracking.get("subscriptions", [])):
                raise HTTPException(400, "备份中的追踪主题无效。")

        metadata_by_id = {}
        pdf_hash_by_id = {}
        for paper_id, names in paper_files.items():
            metadata_name = f"papers/{paper_id}/metadata.json"
            pdf_name = f"papers/{paper_id}/source.pdf"
            if metadata_name not in declared or pdf_name not in declared:
                raise HTTPException(400, f"论文 {paper_id} 缺少元数据或原始 PDF。")
            metadata = _json_from_archive(archive_path, metadata_name, None)
            if not isinstance(metadata, dict) or metadata.get("paper_id") != paper_id:
                raise HTTPException(400, f"论文 {paper_id} 的元数据标识不匹配。")
            if (not isinstance(metadata.get("sha256"), str)
                    or not hmac.compare_digest(metadata["sha256"], declared[pdf_name]["sha256"])
                    or not isinstance(metadata.get("page_count"), int)
                    or isinstance(metadata.get("page_count"), bool)
                    or not 1 <= metadata["page_count"] <= papers.MAX_PDF_PAGES):
                raise HTTPException(400, f"论文 {paper_id} 的元数据与 PDF 不匹配。")
            if not isinstance(metadata.get("collection_ids", []), list) or any(not isinstance(value, str) for value in metadata.get("collection_ids", [])):
                raise HTTPException(400, f"论文 {paper_id} 的收藏夹信息无效。")
            try:
                papers.PaperMetadataRecord.model_validate(metadata)
            except Exception as error:
                raise HTTPException(400, f"论文 {paper_id} 的元数据格式无效。") from error
            expected_pages = {f"papers/{paper_id}/pages/{number:06d}.json" for number in range(1, metadata["page_count"] + 1)}
            actual_pages = {name for name in names if name.startswith(f"papers/{paper_id}/pages/")}
            if actual_pages != expected_pages or f"papers/{paper_id}/structure.json" not in declared:
                raise HTTPException(400, f"论文 {paper_id} 的页码解析或章节结构不完整。")
            for page_name in expected_pages:
                page_record = _json_from_archive(archive_path, page_name, None)
                if not isinstance(page_record, dict) or page_record.get("page") != int(PurePosixPath(page_name).stem):
                    raise HTTPException(400, f"论文 {paper_id} 的逐页解析标识无效。")
                try:
                    papers.PageRecord.model_validate(page_record)
                except Exception as error:
                    raise HTTPException(400, f"论文 {paper_id} 的逐页解析格式无效。") from error
            metadata_by_id[paper_id] = metadata
            pdf_hash_by_id[paper_id] = declared[pdf_name]["sha256"]
            with archive.open(pdf_name) as pdf:
                if pdf.read(5) != papers.PDF_MAGIC:
                    raise HTTPException(400, f"论文 {paper_id} 的原始文件不是有效 PDF。")
                pdf.seek(0)
                try:
                    with papers.fitz.open(stream=pdf.read(), filetype="pdf") as document:
                        if document.needs_pass or document.page_count != metadata["page_count"]:
                            raise HTTPException(400, f"论文 {paper_id} 的 PDF 页数与元数据不匹配。")
                except HTTPException:
                    raise
                except Exception as error:
                    raise HTTPException(400, f"论文 {paper_id} 的 PDF 无法读取。") from error

        auxiliary_records = {}
        for name in auxiliary_files:
            entry_id = PurePosixPath(name).stem
            record = _json_from_archive(archive_path, name, None)
            key = "id"
            if not isinstance(record, dict) or record.get(key) != entry_id:
                raise HTTPException(400, f"备份记录 {name} 的标识不匹配。")
            auxiliary_records[name] = record

        from app import ocr
        with ocr._LOCK, jobs._LOCK, papers._STORE_LOCK:
            if ocr._ACTIVE or jobs._ACTIVE:
                raise HTTPException(409, "当前有 OCR 或后台论文任务正在运行，请完成后再恢复备份。")
            collections_path = papers.DATA_DIR / "collections.json"
            existing_collections_data = papers._read_metadata(collections_path)
            if collections_path.exists() and (not isinstance(existing_collections_data, dict) or not isinstance(existing_collections_data.get("items"), list)):
                raise HTTPException(409, "线上收藏夹数据无法读取，未修改任何资料。请先修复或备份线上数据。")
            existing_collections = (existing_collections_data or {}).get("items", [])
            if any(not isinstance(item, dict) or not isinstance(item.get("id"), str) or not isinstance(item.get("name"), str) for item in existing_collections):
                raise HTTPException(409, "线上收藏夹数据格式异常，未修改任何资料。")
            by_id = {item["id"]: item for item in existing_collections if isinstance(item, dict) and item.get("id")}
            by_name = {str(item.get("name", "")).casefold(): item for item in existing_collections if isinstance(item, dict)}
            id_map = {}
            for item in incoming_collections:
                same_id = by_id.get(item["id"])
                same_name = by_name.get(item["name"].casefold())
                if same_id:
                    if same_id.get("name", "").casefold() != item["name"].casefold():
                        raise HTTPException(409, f"收藏夹标识冲突：{item['name']}。线上资料未更改。")
                    id_map[item["id"]] = item["id"]
                elif same_name:
                    id_map[item["id"]] = same_name["id"]
                else:
                    id_map[item["id"]] = item["id"]

            skipped = []
            to_restore = []
            papers_dir = papers._papers_dir()
            if papers_dir.is_symlink():
                raise HTTPException(409, "论文资料目录不能是符号链接，未恢复任何资料。")
            for paper_id in paper_files:
                destination = papers_dir / paper_id
                if destination.exists() or destination.is_symlink():
                    current_pdf = destination / "source.pdf"
                    if destination.is_symlink() or not current_pdf.is_file() or _sha256(current_pdf) != pdf_hash_by_id[paper_id]:
                        raise HTTPException(409, f"论文标识冲突：{metadata_by_id[paper_id].get('title') or paper_id}。线上资料未更改。")
                    skipped.append(paper_id)
                else:
                    to_restore.append(paper_id)

            auxiliary_restore = []
            auxiliary_skipped = 0
            for name in auxiliary_files:
                destination = papers.DATA_DIR / Path(*PurePosixPath(name).parts)
                if destination.exists() or destination.is_symlink():
                    if destination.is_symlink() or not destination.is_file() or _sha256(destination) != declared[name]["sha256"]:
                        raise HTTPException(409, f"运行记录标识冲突：{name}。线上资料未更改。")
                    auxiliary_skipped += 1
                else:
                    auxiliary_restore.append(name)

            additional_bytes = (sum(declared[name]["size"] for paper_id in to_restore for name in paper_files[paper_id])
                                + sum(declared[name]["size"] for name in auxiliary_restore))
            if papers._storage_usage_bytes() + additional_bytes > papers.MAX_STORAGE_BYTES:
                raise HTTPException(507, "恢复后会超过当前存储容量上限，线上资料未更改。")

            stage_root = papers.DATA_DIR / f".restore-stage-{upload_id}"
            stage_root.mkdir(parents=True, exist_ok=False)
            created_dirs: list[Path] = []
            created_files: list[Path] = []
            updated_metadata: list[tuple[Path, bytes]] = []
            collection_bytes = collections_path.read_bytes() if collections_path.is_file() else None
            class_path = papers.DATA_DIR / "classification-settings.json"
            class_bytes = class_path.read_bytes() if class_path.is_file() else None
            tracking_path = papers.DATA_DIR / "tracking.json"
            tracking_bytes = tracking_path.read_bytes() if tracking_path.is_file() else None
            collections_changed = False
            classification_changed = False
            tracking_changed = False
            try:
                for paper_id in to_restore:
                    for name in paper_files[paper_id]:
                        relative = PurePosixPath(name).relative_to(PurePosixPath("papers") / paper_id)
                        destination = stage_root / paper_id / Path(*relative.parts)
                        destination.parent.mkdir(parents=True, exist_ok=True)
                        with archive.open(name) as source, destination.open("xb") as target:
                            shutil.copyfileobj(source, target, length=1024 * 1024)
                    metadata_path = stage_root / paper_id / "metadata.json"
                    metadata = json.loads(metadata_path.read_text(encoding="utf-8"))
                    live_collection_ids = {item.get("id") for item in existing_collections if isinstance(item, dict)}
                    metadata["collection_ids"] = list(dict.fromkeys(
                        id_map[value] if value in id_map else value
                        for value in metadata.get("collection_ids", [])
                        if value in id_map or value in live_collection_ids
                    ))
                    jobs.atomic(metadata_path, metadata)

                for name in auxiliary_restore:
                    destination = stage_root / "auxiliary" / Path(*PurePosixPath(name).parts)
                    destination.parent.mkdir(parents=True, exist_ok=True)
                    with archive.open(name) as source, destination.open("xb") as target:
                        shutil.copyfileobj(source, target, length=1024 * 1024)

                # A duplicate PDF is kept, but its saved folder memberships are
                # merged so restoring a backup also restores organization state.
                for paper_id in skipped:
                    metadata_path = papers_dir / paper_id / "metadata.json"
                    current = papers._read_metadata(metadata_path)
                    if not isinstance(current, dict):
                        raise HTTPException(409, f"论文 {paper_id} 的线上元数据无法读取，未恢复任何资料。")
                    merged_ids = list(dict.fromkeys([
                        *current.get("collection_ids", []),
                        *(id_map[value] for value in metadata_by_id[paper_id].get("collection_ids", []) if value in id_map),
                    ]))
                    if merged_ids != current.get("collection_ids", []):
                        updated_metadata.append((metadata_path, metadata_path.read_bytes()))
                        current["collection_ids"] = merged_ids
                        jobs.atomic(metadata_path, current)

                for paper_id in to_restore:
                    destination = papers_dir / paper_id
                    if destination.exists() or destination.is_symlink():
                        raise HTTPException(409, f"论文 {paper_id} 在恢复时发生冲突，未覆盖现有资料。")
                    os.replace(stage_root / paper_id, destination)
                    created_dirs.append(destination)

                for name in auxiliary_restore:
                    destination = papers.DATA_DIR / Path(*PurePosixPath(name).parts)
                    if destination.exists() or destination.is_symlink():
                        raise HTTPException(409, f"运行记录 {name} 在恢复时发生冲突，未覆盖现有资料。")
                    destination.parent.mkdir(parents=True, exist_ok=True)
                    source = stage_root / "auxiliary" / Path(*PurePosixPath(name).parts)
                    os.replace(source, destination)
                    created_files.append(destination)

                merged_collections = list(existing_collections)
                known_ids = {item.get("id") for item in merged_collections if isinstance(item, dict)}
                for item in incoming_collections:
                    mapped_id = id_map[item["id"]]
                    if mapped_id not in known_ids:
                        merged_collections.append({**item, "id": mapped_id})
                        known_ids.add(mapped_id)
                if merged_collections != existing_collections:
                    jobs.atomic(collections_path, {"items": merged_collections})
                    collections_changed = True
                if backup_classification is not None and not class_path.exists():
                    jobs.atomic(class_path, backup_classification)
                    classification_changed = True
                if backup_tracking is not None:
                    existing_tracking = papers._read_metadata(tracking_path) if tracking_path.exists() else {"subscriptions": [], "feedback": {}}
                    if not isinstance(existing_tracking, dict) or not isinstance(existing_tracking.get("subscriptions", []), list) or not isinstance(existing_tracking.get("feedback", {}), dict):
                        raise HTTPException(409, "线上追踪记录格式异常，未恢复任何资料。")
                    merged_tracking = {**existing_tracking}
                    known_subscriptions = {item.get("id"): item for item in existing_tracking.get("subscriptions", []) if isinstance(item, dict) and item.get("id")}
                    merged_subscriptions = list(existing_tracking.get("subscriptions", []))
                    for item in backup_tracking.get("subscriptions", []):
                        if item.get("id") not in known_subscriptions:
                            merged_subscriptions.append(item)
                    merged_tracking["subscriptions"] = merged_subscriptions
                    merged_feedback = dict(existing_tracking.get("feedback", {}))
                    for paper_id, feedback in backup_tracking.get("feedback", {}).items():
                        if paper_id not in merged_feedback:
                            merged_feedback[paper_id] = feedback
                    merged_tracking["feedback"] = merged_feedback
                    if merged_tracking != existing_tracking:
                        jobs.atomic(tracking_path, merged_tracking)
                        tracking_changed = True
            except Exception:
                for path in reversed(created_files):
                    path.unlink(missing_ok=True)
                for path in reversed(created_dirs):
                    shutil.rmtree(path, ignore_errors=True)
                for metadata_path, original in reversed(updated_metadata):
                    temporary = metadata_path.with_name(metadata_path.name + ".rollback")
                    temporary.write_bytes(original)
                    os.replace(temporary, metadata_path)
                if collections_changed:
                    if collection_bytes is None:
                        collections_path.unlink(missing_ok=True)
                    else:
                        temporary = collections_path.with_name(collections_path.name + ".rollback")
                        temporary.write_bytes(collection_bytes)
                        os.replace(temporary, collections_path)
                if classification_changed:
                    if class_bytes is None:
                        class_path.unlink(missing_ok=True)
                    else:
                        temporary = class_path.with_name(class_path.name + ".rollback")
                        temporary.write_bytes(class_bytes)
                        os.replace(temporary, class_path)
                if tracking_changed:
                    if tracking_bytes is None:
                        tracking_path.unlink(missing_ok=True)
                    else:
                        temporary = tracking_path.with_name(tracking_path.name + ".rollback")
                        temporary.write_bytes(tracking_bytes)
                        os.replace(temporary, tracking_path)
                raise
            finally:
                shutil.rmtree(stage_root, ignore_errors=True)

        return {
            "restored_papers": len(to_restore),
            "skipped_papers": len(skipped),
            "restored_records": len(auxiliary_restore),
            "skipped_records": auxiliary_skipped,
            "collection_count": len(incoming_collections),
            "notice": "已合并备份。线上原有论文没有被覆盖；同 PDF 的重复记录已跳过。",
        }
    finally:
        archive.close()


@router.post("/backup/restore/{upload_id}/finish")
def finish_restore(upload_id: uuid.UUID):
    identifier = str(upload_id)
    with _UPLOAD_LOCK:
        entry = _UPLOADS.get(identifier)
        if not entry:
            raise HTTPException(404, "备份上传已过期，请重新开始。")
        if entry["next_offset"] != entry["total_bytes"]:
            raise HTTPException(409, "备份文件还没有上传完整。")
        _UPLOADS.pop(identifier, None)
    try:
        return _restore(entry["path"], identifier)
    finally:
        entry["path"].unlink(missing_ok=True)

