import hashlib
import io
import json
import shutil
import zipfile

import pymupdf
import pytest
from fastapi.testclient import TestClient

from app import papers
from app.main import app


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setattr(papers, "DATA_DIR", tmp_path / "data")
    return TestClient(app)


def make_pdf(text="A complete research paper with a readable paragraph for backup and restore testing."):
    with pymupdf.open() as document:
        document.new_page().insert_text((72, 72), text)
        document.set_metadata({"title": "Backup Test", "author": "TraceScholar"})
        return document.tobytes()


def restore_archive(client, payload, chunk_size=1024 * 1024):
    started = client.post("/api/library/backup/restore/start", json={"total_bytes": len(payload)})
    assert started.status_code == 201, started.text
    upload_id = started.json()["upload_id"]
    for offset in range(0, len(payload), chunk_size):
        response = client.put(
            f"/api/library/backup/restore/{upload_id}?offset={offset}",
            content=payload[offset:offset + chunk_size],
            headers={"Content-Type": "application/octet-stream"},
        )
        assert response.status_code == 200, response.text
    return client.post(f"/api/library/backup/restore/{upload_id}/finish")


def test_backup_round_trip_restores_papers_pages_collections_and_preference(client):
    uploaded = client.post("/api/papers", files={"file": ("backup-test.pdf", make_pdf(), "application/pdf")}).json()
    collection = client.post("/api/library/collections", json={"name": "备份测试"}).json()
    updated = client.patch(
        f"/api/papers/{uploaded['paper_id']}/organization",
        json={"notes": "重要测试论文", "collection_ids": [collection["id"]]},
    )
    assert updated.status_code == 200
    assert client.put("/api/library/classification-settings", json={"enabled": True}).status_code == 200
    job_id = "00000000-0000-4000-8000-000000000001"
    job_dir = papers.DATA_DIR / "jobs"
    job_dir.mkdir(parents=True, exist_ok=True)
    job_record = {"id": job_id, "kind": "translation", "paper_ids": [uploaded["paper_id"]], "status": "done"}
    (job_dir / f"{job_id}.json").write_text(json.dumps(job_record), encoding="utf-8")
    papers.DATA_DIR.mkdir(parents=True, exist_ok=True)
    (papers.DATA_DIR / "private-api-key.json").write_text('{"api_key":"must-not-export"}', encoding="utf-8")

    response = client.get("/api/library/backup")
    assert response.status_code == 200
    assert response.headers["content-type"].startswith("application/zip")
    payload = response.content
    with zipfile.ZipFile(io.BytesIO(payload)) as archive:
        names = set(archive.namelist())
        manifest = json.loads(archive.read("manifest.json"))
        assert f"papers/{uploaded['paper_id']}/source.pdf" in names
        assert "collections.json" in names
        assert "classification-settings.json" in names
        assert f"jobs/{job_id}.json" in names
        assert not any("private-api-key" in name for name in names)
        for entry in manifest["files"]:
            assert hashlib.sha256(archive.read(entry["path"])).hexdigest() == entry["sha256"]

    shutil.rmtree(papers._papers_dir())
    (papers.DATA_DIR / "collections.json").unlink(missing_ok=True)
    (papers.DATA_DIR / "classification-settings.json").unlink(missing_ok=True)
    shutil.rmtree(papers.DATA_DIR / "jobs")
    restored = restore_archive(client, payload)
    assert restored.status_code == 200, restored.text
    assert restored.json()["restored_papers"] == 1
    assert restored.json()["skipped_papers"] == 0
    paper = client.get(f"/api/papers/{uploaded['paper_id']}").json()
    assert paper["notes"] == "重要测试论文"
    assert paper["collection_ids"] == [collection["id"]]
    assert client.get(f"/api/papers/{uploaded['paper_id']}/pages/1").status_code == 200
    assert client.get("/api/library/collections").json()["items"][0]["name"] == "备份测试"
    assert client.get("/api/library/classification-settings").json()["enabled"] is True
    assert json.loads((papers.DATA_DIR / "jobs" / f"{job_id}.json").read_text(encoding="utf-8")) == job_record

    assert client.patch(
        f"/api/papers/{uploaded['paper_id']}/organization",
        json={"notes": "保留线上备注", "collection_ids": []},
    ).status_code == 200
    repeated = restore_archive(client, payload)
    assert repeated.status_code == 200, repeated.text
    assert repeated.json()["restored_papers"] == 0
    assert repeated.json()["skipped_papers"] == 1
    assert client.get(f"/api/papers/{uploaded['paper_id']}").json()["collection_ids"] == [collection["id"]]


def test_restore_conflict_does_not_replace_a_different_existing_pdf(client):
    uploaded = client.post("/api/papers", files={"file": ("same-id.pdf", make_pdf(), "application/pdf")}).json()
    payload = client.get("/api/library/backup").content
    paper_dir = papers._papers_dir() / uploaded["paper_id"]
    (paper_dir / "source.pdf").write_bytes(make_pdf("A different file for the same paper ID."))
    current = (paper_dir / "source.pdf").read_bytes()

    response = restore_archive(client, payload)
    assert response.status_code == 409
    assert "论文标识冲突" in response.json()["detail"]
    assert (paper_dir / "source.pdf").read_bytes() == current


def test_restore_rejects_path_traversal_before_writing_anything(client, tmp_path):
    payload_io = io.BytesIO()
    malicious = b"should not be written"
    manifest = {
        "format": "tracescholar-library-backup", "version": 1,
        "files": [{"path": "../escape.txt", "size": len(malicious), "sha256": hashlib.sha256(malicious).hexdigest()}],
    }
    with zipfile.ZipFile(payload_io, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("manifest.json", json.dumps(manifest))
        archive.writestr("../escape.txt", malicious)
    response = restore_archive(client, payload_io.getvalue())
    assert response.status_code == 400
    assert not (papers.DATA_DIR.parent / "escape.txt").exists()
    assert client.get("/api/papers").json()["total"] == 0


def test_restore_rejects_corrupt_archive_and_keeps_existing_library(client):
    uploaded = client.post("/api/papers", files={"file": ("existing.pdf", make_pdf(), "application/pdf")}).json()
    response = restore_archive(client, b"not a zip archive")
    assert response.status_code == 400
    assert client.get(f"/api/papers/{uploaded['paper_id']}").status_code == 200

