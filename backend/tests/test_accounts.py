from dataclasses import replace

import pytest
from fastapi.testclient import TestClient

from app import papers
from app.config import Settings
from app.main import create_app

INVITE = "invite-code-2026"
ACCOUNT_PASSWORD = "teacher-password-2026"
ADMIN_PASSWORD = "test-only-admin-password-2026"


def production_settings(**overrides):
    return replace(
        Settings(
            environment="production",
            demo_password=ADMIN_PASSWORD,
            registration_code=INVITE,
            enable_api_docs=False,
            upload_requests_per_minute=10,
        ),
        **overrides,
    )


@pytest.fixture
def isolated_data(tmp_path, monkeypatch):
    monkeypatch.setattr(papers, "DATA_DIR", tmp_path / "data")
    return papers.DATA_DIR


def make_client(settings=None):
    return TestClient(create_app(settings or production_settings()))


def register(client, username="teacher", password=ACCOUNT_PASSWORD, invite=INVITE):
    return client.post(
        "/api/auth/register",
        json={"username": username, "password": password, "invite_code": invite},
    )


def test_login_page_is_public_and_browser_pages_redirect(isolated_data):
    client = make_client()
    page = client.get("/login")
    assert page.status_code == 200
    assert "登录" in page.text and "注册" in page.text and "邀请码" in page.text

    redirected = client.get("/", headers={"Accept": "text/html"}, follow_redirects=False)
    assert redirected.status_code == 302
    assert redirected.headers["location"].startswith("/login?next=")
    assert client.get("/api/papers").status_code == 401
    assert client.get("/").headers["www-authenticate"].startswith("Basic ")


def test_register_requires_valid_invite_and_strong_password(isolated_data):
    client = make_client()
    wrong = register(client, invite="wrong")
    assert wrong.status_code == 403
    assert wrong.json()["detail"] == "邀请码不正确。"

    weak = register(client, username="other", password="short")
    assert weak.status_code == 422

    invalid_name = register(client, username="bad name")
    assert invalid_name.status_code == 422

    missing_invite = register(client, username="other", invite="")
    assert missing_invite.status_code == 403


def test_registration_disabled_without_invite(isolated_data):
    client = make_client(production_settings(registration_code=""))
    response = register(client, invite="")
    assert response.status_code == 403
    assert "未开放注册" in response.json()["detail"]


def test_register_login_logout_and_persistent_session(isolated_data):
    client = make_client()
    created = register(client, username="Teacher")
    assert created.status_code == 201
    assert created.json()["username"] == "teacher"
    assert "ts_session" in client.cookies
    assert client.get("/api/auth/me").json()["authenticated"] is True
    assert client.get("/api/papers").json() == {"items": [], "total": 0}

    client.post("/api/auth/logout")
    assert client.get("/api/auth/me").json()["authenticated"] is False
    assert client.get("/api/papers").status_code == 401

    logged_in = client.post(
        "/api/auth/login", json={"username": "teacher", "password": ACCOUNT_PASSWORD},
    )
    assert logged_in.status_code == 200
    assert client.get("/api/auth/me").json()["username"] == "teacher"

    token = client.cookies.get("ts_session")
    assert token
    restarted = TestClient(create_app(production_settings()))
    me = restarted.get("/api/auth/me", headers={"Cookie": f"ts_session={token}"})
    assert me.json()["authenticated"] is True


def test_duplicate_name_and_wrong_password(isolated_data):
    client = make_client()
    assert register(client).status_code == 201
    assert register(client).status_code == 409

    other_user = register(client, username="second-user")
    assert other_user.status_code == 201
    fresh = make_client()
    wrong = fresh.post(
        "/api/auth/login",
        json={"username": "second-user", "password": "wrong-password-2026"},
    )
    assert wrong.status_code == 401


def test_password_is_hashed_on_disk(isolated_data):
    client = make_client()
    assert register(client, username="hashed-user").status_code == 201
    raw = (isolated_data / "users.json").read_text(encoding="utf-8")
    assert ACCOUNT_PASSWORD not in raw
    assert '"hash"' in raw and '"salt"' in raw
    assert (isolated_data / "sessions.json").exists()


def test_session_cookie_is_secure_behind_tls_proxy(isolated_data):
    client = make_client()
    response = client.post(
        "/api/auth/register",
        json={"username": "tls-user", "password": ACCOUNT_PASSWORD, "invite_code": INVITE},
        headers={"X-Forwarded-Proto": "https"},
    )
    assert response.status_code == 201
    assert "secure" in response.headers["set-cookie"].lower()


def test_basic_demo_account_still_works(isolated_data):
    client = make_client()
    client.auth = ("viewer", ADMIN_PASSWORD)
    assert client.get("/api/papers").status_code == 200
