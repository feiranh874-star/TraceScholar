"""Local-machine model configuration. Secrets never appear in API responses."""
from __future__ import annotations

from dataclasses import replace
import ipaddress
import json
import os
from pathlib import Path
import tempfile
import threading
from urllib.parse import urlsplit

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from app.config import Settings

router = APIRouter(prefix="/api", tags=["local settings"])
TEXT_ENDPOINTS = {
    "deepseek": "https://api.deepseek.com",
    "openai": "https://api.openai.com/v1",
    "qwen": "https://dashscope.aliyuncs.com/compatible-mode/v1",
    "doubao": "https://ark.cn-beijing.volces.com/api/v3",
}
VISION_ENDPOINT = "https://ark.cn-beijing.volces.com/api/v3"
CONFIG_NAME = "model-settings.local.json"


def require_local(request: Request) -> None:
    if request.app.state.settings.is_demo:
        raise HTTPException(403, "线上演示不接收 API Key，请下载后在自己的电脑上配置。")
    try:
        peer = ipaddress.ip_address(request.client.host)
        host = urlsplit("http://" + request.headers.get("host", "")).hostname
        host_local = host == "localhost" or (host is not None and ipaddress.ip_address(host).is_loopback)
    except (ValueError, AttributeError):
        host_local = False
        peer = None
    if not peer or not peer.is_loopback or not host_local:
        raise HTTPException(403, "模型设置只允许从本机回环地址访问。")
    origin = request.headers.get("origin")
    if origin:
        try:
            url = urlsplit(origin)
            valid = url.scheme in {"http", "https"} and url.netloc.lower() == request.headers.get("host", "").lower()
        except ValueError:
            valid = False
        if not valid:
            raise HTTPException(403, "请在本机 TraceScholar 页面中配置模型。")
    if request.headers.get("sec-fetch-site") == "cross-site":
        raise HTTPException(403, "不允许其他网站访问本机模型设置。")


class ModelInput(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)
    provider: str = Field(max_length=30)
    base_url: str = Field(max_length=240)
    model: str = Field(min_length=1, max_length=160)
    api_key: str | None = Field(default=None, max_length=4096, repr=False)


class UpdateInput(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)
    text: ModelInput | None = None
    vision: ModelInput | None = None
    persist: bool = False


def validate_model(value: ModelInput, kind: str) -> None:
    endpoint = TEXT_ENDPOINTS.get(value.provider) if kind == "text" else VISION_ENDPOINT if value.provider == "doubao" else None
    if not endpoint or value.base_url.rstrip("/") != endpoint:
        raise HTTPException(422, "请选择受支持的服务商及其官方 HTTPS 接口地址。")
    if not value.model.strip() or any(ord(c) < 32 for c in value.model):
        raise HTTPException(422, "请填写有效的模型名称。")
    if value.api_key is not None and (len(value.api_key) < 6 or not value.api_key.isascii() or any(c.isspace() or ord(c) < 33 or ord(c) == 127 for c in value.api_key)):
        raise HTTPException(422, "API Key 格式无效，请检查是否有空格或换行。")


def changed(settings: Settings, body: UpdateInput) -> Settings:
    values = {}
    for kind, value, prefix in (("text", body.text, "llm"), ("vision", body.vision, "vision")):
        if value is None:
            continue
        validate_model(value, kind)
        old_url = getattr(settings, prefix + "_base_url").rstrip("/")
        if value.api_key is None and old_url != value.base_url.rstrip("/") and getattr(settings, prefix + "_api_key"):
            raise HTTPException(422, "更换接口地址时，请重新填写对应服务商的 API Key。")
        values[prefix + "_base_url"] = value.base_url.rstrip("/")
        values[prefix + "_model"] = value.model.strip()
        if prefix == "llm":
            values["llm_provider"] = value.provider
        if value.api_key is not None:
            values[prefix + "_api_key"] = value.api_key
    return replace(settings, **values)


class LocalModels:
    def __init__(self, settings: Settings, path: Path):
        self.settings = settings
        self.path = path
        self.persisted = False
        self.lock = threading.RLock()
        if not settings.is_demo and path.exists():
            try:
                if path.is_symlink():
                    raise ValueError()
                stored = json.loads(path.read_text(encoding="utf-8"))
                cleared = stored.pop("cleared", [])
                if not isinstance(cleared, list) or any(p not in {"llm", "vision"} for p in cleared):
                    raise ValueError()
                body = UpdateInput.model_validate(stored)
                self.settings = changed(settings, body)
                self.settings = replace(self.settings, **{prefix + "_api_key": "" for prefix in cleared})
                if os.name != "nt":
                    os.chmod(path, 0o600)
                self.persisted = True
            except (OSError, ValueError, AttributeError, TypeError, HTTPException):
                # Never echo persisted content or validation details containing secrets.
                raise RuntimeError("本机模型配置文件无法读取，请移走 data/model-settings.local.json 后重试。") from None

    def status(self) -> dict:
        s = self.settings
        return {"persisted": self.persisted, "text": {
            "provider": s.llm_provider, "base_url": s.llm_base_url,
            "model": s.llm_model, "configured": bool(s.llm_api_key),
        }, "vision": {"provider": "doubao", "base_url": s.vision_base_url,
            "model": s.vision_model, "configured": bool(s.vision_api_key)}}

    def save(self, body: UpdateInput) -> Settings:
        with self.lock:
            candidate = changed(self.settings, body)
            try:
                if body.persist:
                    self.path.parent.mkdir(parents=True, exist_ok=True)
                    payload = {"persist": True}
                    for kind, prefix in (("text", "llm"), ("vision", "vision")):
                        key = getattr(candidate, prefix + "_api_key")
                        if key:
                            payload[kind] = {
                                "provider": candidate.llm_provider if kind == "text" else "doubao",
                                "base_url": getattr(candidate, prefix + "_base_url"),
                                "model": getattr(candidate, prefix + "_model"), "api_key": key,
                            }
                    # Explicit empty configuration prevents fallback to old .env keys.
                    payload["cleared"] = [prefix for prefix in ("llm", "vision") if not getattr(candidate, prefix + "_api_key")]
                    # Store the validated update envelope plus an explicit clear list.
                    fd, name = tempfile.mkstemp(prefix=".models-", dir=self.path.parent)
                    try:
                        with os.fdopen(fd, "w", encoding="utf-8") as out:
                            json.dump(payload, out)
                            out.flush()
                            os.fsync(out.fileno())
                        os.replace(name, self.path)
                    finally:
                        Path(name).unlink(missing_ok=True)
                else:
                    self.path.unlink(missing_ok=True)
            except OSError:
                raise HTTPException(500, "本机配置保存失败，请检查数据目录权限。") from None
            self.settings = candidate
            self.persisted = body.persist
            return candidate


@router.get("/runtime")
def runtime(request: Request):
    s = request.app.state.settings
    return {"mode": "demo" if s.is_demo else "local", "read_only": s.is_demo,
            "text_configured": bool(s.llm_api_key), "vision_configured": bool(s.vision_api_key)}


@router.get("/local/models")
def get_models(request: Request):
    require_local(request)
    return request.app.state.local_models.status()


async def body_input(request: Request) -> UpdateInput:
    try:
        raw = await request.body()
        if len(raw) > 16000:
            raise ValueError()
        return UpdateInput.model_validate_json(raw)
    except (ValidationError, ValueError):
        raise HTTPException(422, "模型配置格式无效，请检查输入；密钥未被回显。") from None


@router.put("/local/models")
async def set_models(request: Request):
    require_local(request)
    body = await body_input(request)
    manager = request.app.state.local_models
    request.app.state.settings = manager.save(body)
    return manager.status()


@router.delete("/local/models")
def clear_models(request: Request):
    require_local(request)
    manager = request.app.state.local_models
    with manager.lock:
        try:
            manager.path.unlink(missing_ok=True)
        except OSError:
            raise HTTPException(500, "无法移除本机保存的配置，请检查文件权限。") from None
        manager.settings = replace(manager.settings, llm_api_key="", vision_api_key="")
        manager.persisted = False
        request.app.state.settings = manager.settings
    return manager.status()


@router.post("/local/models/test/{kind}")
async def test_models(kind: str, request: Request):
    require_local(request)
    if kind not in {"text", "vision"}:
        raise HTTPException(404, "不支持的模型类型。")
    body = await body_input(request)
    value = body.text if kind == "text" else body.vision
    if value is None:
        raise HTTPException(422, "请填写需要测试的模型配置。")
    candidate = changed(request.app.state.settings, body)
    # Run blocking model transport off the event loop. Tests never change configuration.
    from starlette.concurrency import run_in_threadpool
    def call():
        if kind == "text":
            from app.llm import complete_messages
            if not candidate.llm_api_key:
                raise HTTPException(422, "请先填写文本模型 API Key。")
            complete_messages([{"role": "user", "content": "Reply with OK."}],
                base_url=candidate.llm_base_url, api_key=candidate.llm_api_key,
                model=candidate.llm_model, max_tokens=32,
                timeout_seconds=min(30, candidate.llm_timeout_seconds))
        else:
            from app.vision import test_connection
            test_connection(candidate)
    try:
        await run_in_threadpool(call)
    except Exception:
        raise HTTPException(502, "连接测试未通过，请检查网络、Key、模型权限和余额；测试可能已产生少量用量。") from None
    return {"ok": True, "message": "连接测试通过。测试请求可能产生少量模型用量。"}
