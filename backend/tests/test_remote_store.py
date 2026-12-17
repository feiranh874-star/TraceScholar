import shutil
from pathlib import Path

import pytest

from app import jobs, papers, remote_store


class FakeB2:
    def __init__(self):
        self.objects = {}
        self.fail_deletes = False

    def list_objects_v2(self, Bucket, Prefix, **_kwargs):
        return {
            "IsTruncated": False,
            "Contents": [
                {"Key": key, "Size": len(record["body"])}
                for key, record in sorted(self.objects.items())
                if key.startswith(Prefix)
            ],
        }

    def head_object(self, Bucket, Key):
        record = self.objects[Key]
        return {"Metadata": record["metadata"]}

    def upload_file(self, Filename, Bucket, Key, ExtraArgs=None):
        self.objects[Key] = {
            "body": Path(Filename).read_bytes(),
            "metadata": (ExtraArgs or {}).get("Metadata", {}),
        }

    def download_fileobj(self, Bucket, Key, Fileobj):
        Fileobj.write(self.objects[Key]["body"])

    def delete_objects(self, Bucket, Delete):
        if self.fail_deletes:
            return {"Errors": [{"Key": Delete["Objects"][0]["Key"], "Code": "AccessDenied"}]}
        for item in Delete["Objects"]:
            self.objects.pop(item["Key"], None)
        return {"Deleted": Delete["Objects"]}


@pytest.fixture
def b2(tmp_path, monkeypatch):
    data_dir = tmp_path / "data"
    monkeypatch.setattr(papers, "DATA_DIR", data_dir)
    for name, value in {
        "B2_ENABLED": "true",
        "B2_ENDPOINT_URL": "https://s3.us-east-005.backblazeb2.com",
        "B2_REGION": "us-east-005",
        "B2_BUCKET": "test-bucket",
        "B2_KEY_ID": "test-access",
        "B2_APPLICATION_KEY": "test-secret",
        "B2_PREFIX": "app/test",
    }.items():
        monkeypatch.setenv(name, value)
    fake = FakeB2()
    monkeypatch.setattr(remote_store, "_CLIENT", fake)
    monkeypatch.setattr(remote_store, "_PREFIX", "")
    monkeypatch.setattr(remote_store, "_READY", False)
    monkeypatch.setattr(remote_store, "_LAST_ERROR", None)
    remote_store._KNOWN_LOCAL.clear()
    remote_store._KNOWN_REMOTE.clear()
    yield fake, data_dir
    remote_store._STOP.set()
    remote_store._READY = False
    remote_store._THREAD = None
    remote_store._KNOWN_LOCAL.clear()
    remote_store._KNOWN_REMOTE.clear()


def test_start_migrates_local_files_and_hydrates_them_after_restart(b2, monkeypatch, tmp_path):
    fake, data_dir = b2
    paper_id = "12345678-1234-4234-8234-123456789abc"
    paper_dir = data_dir / "papers" / paper_id
    paper_dir.mkdir(parents=True)
    (paper_dir / "metadata.json").write_text('{"paper_id":"test"}', encoding="utf-8")
    (paper_dir / "source.pdf").write_bytes(b"%PDF-test")
    (data_dir / ".private-env").write_text("must not leave local storage", encoding="utf-8")

    remote_store.start()
    assert "app/test/papers/" + paper_id + "/metadata.json" in fake.objects
    assert "app/test/papers/" + paper_id + "/source.pdf" in fake.objects
    assert not any("private-env" in key for key in fake.objects)

    # Simulate Render starting with a clean ephemeral filesystem.
    restarted_dir = tmp_path / "restarted-data"
    monkeypatch.setattr(papers, "DATA_DIR", restarted_dir)
    remote_store._STOP.set()
    remote_store._THREAD.join(timeout=2)
    remote_store._READY = False
    remote_store._KNOWN_LOCAL.clear()
    remote_store._KNOWN_REMOTE.clear()
    remote_store.start()

    assert (restarted_dir / "papers" / paper_id / "metadata.json").read_text(encoding="utf-8") == '{"paper_id":"test"}'
    assert (restarted_dir / "papers" / paper_id / "source.pdf").read_bytes() == b"%PDF-test"
    assert remote_store.health()["ready"] is True


def test_write_through_updates_and_delete_removes_only_the_selected_prefix(b2):
    fake, data_dir = b2
    remote_store.start()
    paper_id = "22345678-1234-4234-8234-123456789abc"
    paper_dir = data_dir / "papers" / paper_id
    paper_dir.mkdir(parents=True)
    source = paper_dir / "source.pdf"
    source.write_bytes(b"first")
    remote_store.sync_file(source)
    key = f"app/test/papers/{paper_id}/source.pdf"
    assert fake.objects[key]["body"] == b"first"

    source.write_bytes(b"updated content")
    remote_store.sync_file(source)
    assert fake.objects[key]["body"] == b"updated content"
    fake.objects["app/another-service/keep.txt"] = {"body": b"keep", "metadata": {}}

    remote_store.delete_path(paper_dir)
    shutil.rmtree(paper_dir)
    assert key not in fake.objects
    assert "app/another-service/keep.txt" in fake.objects


def test_remote_delete_failure_preserves_local_paper(b2):
    fake, data_dir = b2
    remote_store.start()
    paper_id = "42345678-1234-4234-8234-123456789abc"
    paper_dir = data_dir / "papers" / paper_id
    paper_dir.mkdir(parents=True)
    source = paper_dir / "source.pdf"
    source.write_bytes(b"keep unless remote delete succeeds")
    remote_store.sync_file(source)
    fake.fail_deletes = True

    with pytest.raises(Exception, match="远程资料尚未删除成功"):
        remote_store.delete_file(source)

    assert source.exists()
    assert f"app/test/papers/{paper_id}/source.pdf" in fake.objects


def test_application_atomic_writes_are_mirrored_immediately(b2):
    fake, data_dir = b2
    remote_store.start()
    record_id = "32345678-1234-4234-8234-123456789abc"
    path = data_dir / "jobs" / f"{record_id}.json"
    jobs.atomic(path, {"id": record_id, "status": "done"})
    key = f"app/test/jobs/{record_id}.json"
    assert fake.objects[key]["body"].decode("utf-8") == '{"id": "32345678-1234-4234-8234-123456789abc", "status": "done"}'


def test_remote_existing_object_is_authoritative_and_unrelated_prefix_is_untouched(b2):
    fake, data_dir = b2
    fake.objects["app/test/collections.json"] = {"body": b'{"items":[]}', "metadata": {}}
    fake.objects["other/collections.json"] = {"body": b"other", "metadata": {}}

    remote_store.start()

    assert (data_dir / "collections.json").read_bytes() == b'{"items":[]}'
    assert "other/collections.json" in fake.objects


def test_b2_is_disabled_by_default_and_enabled_configuration_is_validated(monkeypatch):
    monkeypatch.setenv("B2_ENABLED", "false")
    assert remote_store.enabled() is False
    monkeypatch.setenv("B2_ENABLED", "true")
    for key in ("B2_ENDPOINT_URL", "B2_REGION", "B2_BUCKET", "B2_KEY_ID", "B2_APPLICATION_KEY"):
        monkeypatch.delenv(key, raising=False)
    with pytest.raises(RuntimeError, match="尚未全部配置"):
        remote_store._configuration()


def test_path_mapping_rejects_traversal_and_other_prefixes(b2):
    remote_store._PREFIX = "app/test"
    assert remote_store._relative_from_key("app/test/papers/a/source.pdf") == "papers/a/source.pdf"
    assert remote_store._relative_from_key("app/other/papers/a/source.pdf") is None
    assert remote_store._relative_from_key("app/test/../secrets.txt") is None
