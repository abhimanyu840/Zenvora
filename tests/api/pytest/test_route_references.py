"""SYS-04: Route-reference CI guard — every /api/v1/... path in scripts & Postman must exist in OpenAPI."""

from __future__ import annotations

import re
import sys
from pathlib import Path

API_ROOT = Path(__file__).resolve().parents[3] / "api"
REPO_ROOT = Path(__file__).resolve().parents[3]
if str(API_ROOT) not in sys.path:
    sys.path.insert(0, str(API_ROOT))

from app.main import app  # noqa: E402

_PATH_RE = re.compile(r"/api/v1/[A-Za-z0-9_{}/-]+")
_ALLOWED_GATEWAY_PATHS = {
    "/api/v1/write",
    "/api/v1/ingest/json",
    "/api/v1/ingest/json/{param}",
}


def _normalize(path: str) -> str:
    # Normalize FastAPI {param} and Postman {{var}} and concrete UUID/slug segments
    p = re.sub(r"\{\{[^}]+\}\}", "{param}", path)
    p = re.sub(r"\{[^}]+\}", "{param}", p)
    p = re.sub(r"/[0-9a-fA-F]{8}-[0-9a-fA-F-]{27}", "/{param}", p)
    p = re.sub(r"/label/[^/]+/values", "/label/{param}/values", p)
    p = re.sub(r"/nonexistent-[A-Za-z0-9_-]+", "/{param}", p)
    return p.rstrip("/")


def test_referenced_api_routes_exist_in_openapi() -> None:
    spec_paths = {_normalize(p) for p in app.openapi().get("paths", {})}
    allowed = spec_paths | _ALLOWED_GATEWAY_PATHS

    scan_files = list((REPO_ROOT / "scripts").glob("*.ps1")) + list(
        (REPO_ROOT / "scripts").glob("*.sh")
    )
    scan_files.append(REPO_ROOT / "tests" / "api" / "postman" / "zenvora.postman_collection.json")

    unknown: list[tuple[str, str]] = []
    for f in scan_files:
        text = f.read_text(encoding="utf-8", errors="ignore")
        for match in _PATH_RE.findall(text):
            norm = _normalize(match)
            # Handle /api/v1/ingest/json/<slug>
            if norm.startswith("/api/v1/ingest/json/"):
                continue
            if norm not in allowed:
                unknown.append((f.name, match))

    assert not unknown, f"References to nonexistent API routes: {unknown}"
