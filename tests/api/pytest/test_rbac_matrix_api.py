"""Phase 3: Full RBAC Matrix (4 roles x authenticated endpoints) & Default-Deny Check."""

from __future__ import annotations

import sys
import uuid
from pathlib import Path

import httpx
import pytest

API_ROOT = Path(__file__).resolve().parents[3] / "api"
if str(API_ROOT) not in sys.path:
    sys.path.insert(0, str(API_ROOT))

from fastapi.routing import APIRoute
from app.main import app


def _walk_api_routes(routes, prefix: str = ""):
    for r in routes:
        if isinstance(r, APIRoute):
            yield prefix + r.path, r
        elif hasattr(r, "original_router"):
            p = prefix + getattr(r.include_context, "prefix", "")
            yield from _walk_api_routes(r.original_router.routes, p)


def test_no_endpoint_missing_auth_dependency() -> None:
    """SYS-01: Every FastAPI route except explicit public/token-exchange routes must have authz."""
    public_allowlist = {
        ("GET", "/healthz"),
        ("GET", "/readyz"),
        ("GET", "/metrics"),
        ("POST", "/api/v1/connections/agents/enroll"),
        ("POST", "/api/v1/sso/saml/exchange"),
        ("POST", "/api/v1/auth/sso/discover"),
        ("POST", "/api/v1/auth/invites/accept"),
        # Inbound alert webhook receiver: authenticated per-endpoint via IP allowlist +
        # HMAC-SHA256 / Bearer / Basic secret verification (webhooks_alerts.py:660-678).
        ("POST", "/api/v1/webhooks/alerts/{source_type}/{endpoint_id}"),
    }
    missing = []
    for path, r in _walk_api_routes(app.routes):
        method = sorted(r.methods)[0]
        if (method, path) in public_allowlist:
            continue
        has_authz = False

        def collect(dep):
            nonlocal has_authz
            if getattr(dep.call, "__authz__", False):
                has_authz = True
            for sd in dep.dependencies:
                collect(sd)

        for d in r.dependant.dependencies:
            collect(d)
        if not has_authz:
            missing.append(f"{method} {path}")

    assert not missing, f"Routes missing __authz__ RBAC dependency: {missing}"


# Representative RBAC matrix covering all 4 roles across every router
# (role, method, path, body, expected_status_codes)
RBAC_CASES: list[tuple[str, str, str, dict | None, tuple[int, ...]]] = [
    # Enterprise / Audit / SSO
    ("viewer", "GET", "/api/v1/audit-logs", None, (403,)),
    ("operator", "GET", "/api/v1/audit-logs", None, (403,)),
    ("auditor", "GET", "/api/v1/audit-logs", None, (200,)),
    ("admin", "GET", "/api/v1/audit-logs", None, (200,)),
    ("viewer", "GET", "/api/v1/sso/providers", None, (403,)),
    ("operator", "GET", "/api/v1/sso/providers", None, (403,)),
    ("auditor", "GET", "/api/v1/sso/providers", None, (403,)),
    ("admin", "GET", "/api/v1/sso/providers", None, (200,)),
    # Overview & Workspace Status (all 4 roles)
    ("viewer", "GET", "/api/v1/overview", None, (200,)),
    ("operator", "GET", "/api/v1/overview", None, (200,)),
    ("auditor", "GET", "/api/v1/overview", None, (200,)),
    ("admin", "GET", "/api/v1/overview", None, (200,)),
    ("viewer", "GET", "/api/v1/workspace-status", None, (200,)),
    ("operator", "GET", "/api/v1/workspace-status", None, (200,)),
    ("auditor", "GET", "/api/v1/workspace-status", None, (200,)),
    ("admin", "GET", "/api/v1/workspace-status", None, (200,)),
    # Hosts / Metrics / Logs / PromQL / Topology / Resolution read
    ("viewer", "GET", "/api/v1/hosts", None, (200,)),
    ("viewer", "GET", "/api/v1/metrics/query?metric_name=cpu.usage_pct", None, (200,)),
    ("viewer", "GET", "/api/v1/logs/query", None, (200,)),
    ("viewer", "GET", "/api/v1/query?query=cpu.usage_pct", None, (200,)),
    ("viewer", "GET", "/api/v1/topology", None, (200,)),
    ("viewer", "GET", "/api/v1/resolution/candidates", None, (200,)),
    # Resolution write (operator/admin only)
    ("viewer", "POST", "/api/v1/resolution/merge", {"canonical_entity_id": str(uuid.uuid4()), "merged_entity_id": str(uuid.uuid4())}, (403,)),
    ("auditor", "POST", "/api/v1/resolution/merge", {"canonical_entity_id": str(uuid.uuid4()), "merged_entity_id": str(uuid.uuid4())}, (403,)),
    # RCA write (operator/admin only)
    ("viewer", "POST", f"/api/v1/incidents/{uuid.uuid4()}/rca", None, (403,)),
    ("auditor", "POST", f"/api/v1/incidents/{uuid.uuid4()}/rca", None, (403,)),
    ("operator", "POST", f"/api/v1/incidents/{uuid.uuid4()}/rca", None, (404,)),
    # Connections write (operator/admin only)
    ("viewer", "POST", "/api/v1/connections/sources", {"kind": "clickhouse", "name": "x", "endpoint_url": "https://93.184.216.34"}, (403,)),
    ("auditor", "POST", "/api/v1/connections/sources", {"kind": "clickhouse", "name": "x", "endpoint_url": "https://93.184.216.34"}, (403,)),
    # Enrollment tokens (admin & operator)
    ("viewer", "POST", "/api/v1/connections/agents/enrollment-tokens", {"os_target": "linux_amd64"}, (403,)),
    ("operator", "POST", "/api/v1/connections/agents/enrollment-tokens", {"os_target": "linux_amd64"}, (201,)),
    ("auditor", "POST", "/api/v1/connections/agents/enrollment-tokens", {"os_target": "linux_amd64"}, (403,)),
    # Telemetry profiles write & dry-run test (operator/admin only)
    ("viewer", "POST", "/api/v1/telemetry/profiles", {"name": "v", "vendor_family": "custom_json", "mapping_rules": [{"metric_name": "m", "value_expr": "v"}]}, (403,)),
    ("auditor", "POST", "/api/v1/telemetry/profiles", {"name": "a", "vendor_family": "custom_json", "mapping_rules": [{"metric_name": "m", "value_expr": "v"}]}, (403,)),
    ("viewer", "POST", "/api/v1/telemetry/profiles/test", {"mapping_rules": [{"metric_name": "m", "value_expr": "v"}], "sample_payload": {"v": 1}}, (403,)),
    ("auditor", "POST", "/api/v1/telemetry/profiles/test", {"mapping_rules": [{"metric_name": "m", "value_expr": "v"}], "sample_payload": {"v": 1}}, (403,)),
    ("operator", "POST", "/api/v1/telemetry/profiles/test", {"mapping_rules": [{"metric_name": "m", "value_expr": "v"}], "sample_payload": {"v": 1}}, (200,)),
    ("admin", "POST", "/api/v1/telemetry/profiles/test", {"mapping_rules": [{"metric_name": "m", "value_expr": "v"}], "sample_payload": {"v": 1}}, (200,)),
    # Alerts & Webhooks (webhooks:write is admin-only) & Topology RBAC (FINDING-02)
    ("viewer", "POST", "/api/v1/alerts/rules", {"name": "v", "metric_name": "m", "operator": ">", "threshold": 1}, (403,)),
    ("auditor", "POST", "/api/v1/alerts/rules", {"name": "a", "metric_name": "m", "operator": ">", "threshold": 1}, (403,)),
    ("viewer", "POST", "/api/v1/alerts/webhooks", {"name": "v", "url": "https://93.184.216.34/h"}, (403,)),
    ("operator", "POST", "/api/v1/alerts/webhooks", {"name": "o", "url": "https://93.184.216.34/h"}, (403,)),
    ("auditor", "POST", "/api/v1/alerts/webhooks", {"name": "a", "url": "https://93.184.216.34/h"}, (403,)),
    ("viewer", "POST", "/api/v1/connectors/servicenow/sync", {"instance_url": "https://93.184.216.34"}, (403,)),
    # Auth tokens lifecycle (FINDING-05)
    ("viewer", "GET", "/api/v1/auth/tokens", None, (403,)),
    ("operator", "GET", "/api/v1/auth/tokens", None, (403,)),
    ("auditor", "GET", "/api/v1/auth/tokens", None, (200,)),
    ("admin", "GET", "/api/v1/auth/tokens", None, (200,)),
]


@pytest.mark.parametrize("role,method,path,body,expected", RBAC_CASES)
def test_rbac_matrix_cells(
    http_client: httpx.Client,
    api_base_url: str,
    tokens_a: dict[str, str],
    role: str,
    method: str,
    path: str,
    body: dict | None,
    expected: tuple[int, ...],
) -> None:
    r = http_client.request(
        method,
        f"{api_base_url}{path}",
        headers={"Authorization": f"Bearer {tokens_a[role]}"},
        json=body,
    )
    assert r.status_code in expected, f"{role} {method} {path}: got {r.status_code} ({r.text})"
