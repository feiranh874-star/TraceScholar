"""Self-service accounts, invite-gated registration, and cookie sessions."""

from __future__ import annotations

import hashlib
import hmac
import json
import os
import re
import secrets
import threading
import time
from collections import deque
from datetime import datetime, timezone
from pathlib import Path

from fastapi import APIRouter, HTTPException, Request, Response
from fastapi.responses import RedirectResponse
from pydantic import BaseModel, Field, field_validator

from app import papers

router = APIRouter(prefix="/api/auth", tags=["auth"])
page_router = APIRouter(tags=["auth"])

SESSION_COOKIE = "ts_session"
SESSION_TTL_SECONDS = 30 * 24 * 60 * 60
MIN_PASSWORD_LENGTH = 10
USERNAME_PATTERN = re.compile(r"^[A-Za-z0-9_-]{3,32}$")

_SCRYPT_N = 2 ** 14
_SCRYPT_R = 8
_SCRYPT_P = 1
_SCRYPT_DKLEN = 32
_SCRYPT_MAXMEM = 32 * 1024 * 1024

_LOCK = threading.RLock()
_LOGIN_FAILURES: dict[str, deque] = {}
_LOGIN_FAILURES_LOCK = threading.Lock()
_MAX_LOGIN_FAILURES = 10
_LOGIN_FAILURE_WINDOW_SECONDS = 300


class RegisterRequest(BaseModel):
    username: str = Field(min_length=3, max_length=32)
    password: str = Field(min_length=MIN_PASSWORD_LENGTH, max_length=200)
    invite_code: str = Field(default="", max_length=200)

    @field_validator("username")
    @classmethod
    def normalize_username(cls, value: str) -> str:
        value = value.strip()
        if not USERNAME_PATTERN.fullmatch(value):
            raise ValueError("用户名需为 3-32 位字母、数字、下划线或连字符")
        return value.lower()


class LoginRequest(BaseModel):
    username: str = Field(min_length=1, max_length=32)
    password: str = Field(min_length=1, max_length=200)


def _users_path() -> Path:
    return papers.DATA_DIR / "users.json"


def _sessions_path() -> Path:
    return papers.DATA_DIR / "sessions.json"


def _read_json(path: Path) -> dict:
    try:
        value = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return {}
    return value if isinstance(value, dict) else {}


def _write_json(path: Path, value: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(f"{path.name}.{secrets.token_hex(4)}.tmp")
    try:
        temporary.write_text(json.dumps(value, ensure_ascii=False, sort_keys=True), encoding="utf-8")
        os.replace(temporary, path)
    finally:
        temporary.unlink(missing_ok=True)


def _password_digest(password: str, salt: bytes) -> str:
    return hashlib.scrypt(
        password.encode("utf-8"), salt=salt, n=_SCRYPT_N, r=_SCRYPT_R, p=_SCRYPT_P,
        dklen=_SCRYPT_DKLEN, maxmem=_SCRYPT_MAXMEM,
    ).hex()


def _verify_password(password: str, record: dict) -> bool:
    try:
        salt = bytes.fromhex(record["salt"])
        expected = str(record["hash"])
    except (KeyError, TypeError, ValueError):
        return False
    return hmac.compare_digest(_password_digest(password, salt), expected)


def _token_hash(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def cookie_token(cookie_header: str) -> str:
    for part in cookie_header.split(";"):
        name, separator, value = part.strip().partition("=")
        if separator and name == SESSION_COOKIE:
            return value.strip()
    return ""


def session_username(cookie_header: str) -> str | None:
    token = cookie_token(cookie_header)
    if not token:
        return None
    with _LOCK:
        sessions = _read_json(_sessions_path())
    record = sessions.get(_token_hash(token))
    if not isinstance(record, dict):
        return None
    try:
        expires = float(record.get("expires", 0) or 0)
    except (TypeError, ValueError):
        return None
    if expires <= time.time():
        return None
    username = record.get("username")
    return username if isinstance(username, str) and username else None


def _create_session(username: str) -> str:
    token = secrets.token_urlsafe(32)
    now = time.time()
    with _LOCK:
        sessions = _read_json(_sessions_path())
        sessions = {
            key: value for key, value in sessions.items()
            if isinstance(value, dict) and float(value.get("expires", 0) or 0) > now
        }
        sessions[_token_hash(token)] = {
            "username": username,
            "created": now,
            "expires": now + SESSION_TTL_SECONDS,
        }
        _write_json(_sessions_path(), sessions)
    return token


def _end_session(token: str) -> None:
    if not token:
        return
    with _LOCK:
        sessions = _read_json(_sessions_path())
        if sessions.pop(_token_hash(token), None) is not None:
            _write_json(_sessions_path(), sessions)


def _request_is_https(request: Request) -> bool:
    forwarded = request.headers.get("x-forwarded-proto", "")
    if forwarded.split(",")[0].strip().lower() == "https":
        return True
    return request.url.scheme == "https"


def _set_session_cookie(response: Response, token: str, request: Request) -> None:
    response.set_cookie(
        SESSION_COOKIE, token, max_age=SESSION_TTL_SECONDS,
        httponly=True, samesite="lax", secure=_request_is_https(request), path="/",
    )


def _invite_code_matches(provided: str, expected: str) -> bool:
    left = hashlib.sha256(provided.strip().encode("utf-8")).hexdigest()
    right = hashlib.sha256(expected.strip().encode("utf-8")).hexdigest()
    return hmac.compare_digest(left, right)


def _login_limited(username: str) -> bool:
    with _LOGIN_FAILURES_LOCK:
        attempts = _LOGIN_FAILURES.setdefault(username, deque())
        now = time.monotonic()
        while attempts and attempts[0] <= now - _LOGIN_FAILURE_WINDOW_SECONDS:
            attempts.popleft()
        return len(attempts) >= _MAX_LOGIN_FAILURES


def _record_login_failure(username: str) -> None:
    with _LOGIN_FAILURES_LOCK:
        _LOGIN_FAILURES.setdefault(username, deque()).append(time.monotonic())


def _clear_login_failures(username: str) -> None:
    with _LOGIN_FAILURES_LOCK:
        _LOGIN_FAILURES.pop(username, None)


def _settings(request: Request):
    return request.app.state.settings


def _current_username(request: Request) -> str | None:
    return session_username(request.headers.get("cookie", ""))


def _authenticate(username: str, password: str, request: Request, response: Response) -> str:
    username = username.strip().lower()
    if _login_limited(username):
        raise HTTPException(429, "登录尝试过多，请稍后再试。")
    with _LOCK:
        users = _read_json(_users_path())
        record = users.get(username)
    if not isinstance(record, dict) or not _verify_password(password, record):
        _record_login_failure(username)
        raise HTTPException(401, "用户名或密码不正确。")
    _clear_login_failures(username)
    token = _create_session(username)
    _set_session_cookie(response, token, request)
    return username


@router.post("/register", status_code=201)
def register(body: RegisterRequest, request: Request, response: Response):
    settings = _settings(request)
    if not settings.registration_code:
        raise HTTPException(403, "当前未开放注册，请联系站长。")
    if not _invite_code_matches(body.invite_code, settings.registration_code):
        raise HTTPException(403, "邀请码不正确。")
    username = body.username.strip().lower()
    with _LOCK:
        users = _read_json(_users_path())
        if username in users:
            raise HTTPException(409, "该用户名已被注册。")
        salt = secrets.token_bytes(16)
        users[username] = {
            "salt": salt.hex(),
            "hash": _password_digest(body.password, salt),
            "created_at": datetime.now(timezone.utc).isoformat(),
        }
        _write_json(_users_path(), users)
    token = _create_session(username)
    _set_session_cookie(response, token, request)
    return {"username": username}


@router.post("/login")
def login(body: LoginRequest, request: Request, response: Response):
    return {"username": _authenticate(body.username, body.password, request, response)}


@router.post("/logout")
def logout(request: Request, response: Response):
    _end_session(cookie_token(request.headers.get("cookie", "")))
    response.delete_cookie(SESSION_COOKIE, path="/")
    return {"ok": True}


@router.get("/me")
def me(request: Request):
    settings = _settings(request)
    username = _current_username(request) if settings.demo_password else None
    return {
        "authenticated": bool(username),
        "username": username,
        "auth_enabled": bool(settings.demo_password),
        "registration_enabled": bool(settings.registration_code),
    }


@page_router.api_route("/logout", methods=["GET", "POST"], include_in_schema=False)
def logout_page(request: Request):
    _end_session(cookie_token(request.headers.get("cookie", "")))
    settings = _settings(request)
    response = RedirectResponse("/login" if settings.demo_password else "/", status_code=302)
    response.delete_cookie(SESSION_COOKIE, path="/")
    return response
