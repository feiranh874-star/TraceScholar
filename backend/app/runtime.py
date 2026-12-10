"""Non-sensitive runtime capabilities; model credentials come only from environment."""
from fastapi import APIRouter, Request

router = APIRouter(prefix="/api", tags=["system"])


@router.get("/runtime")
def runtime(request: Request):
    settings = request.app.state.settings
    return {"mode": "demo" if settings.is_demo else "local", "read_only": settings.is_demo,
            "text_configured": bool(settings.llm_api_key), "vision_configured": bool(settings.vision_api_key)}
