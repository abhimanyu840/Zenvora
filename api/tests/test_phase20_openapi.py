"""OpenAPI smoke test for Phase 20 Enterprise Differentiators routes."""

from __future__ import annotations

from app.main import create_app

EXPECTED_PHASE20_PATHS = (
    "/api/v1/incidents/{incident_id}",
    "/api/v1/topology/cmdb-accuracy",
    "/api/v1/topology/cmdb-accuracy/export",
    "/api/v1/connectors/servicenow/sync-changes",
    "/api/v1/remediation/runbooks",
    "/api/v1/remediation/runbooks/{runbook_id}",
    "/api/v1/remediation/requests",
    "/api/v1/remediation/requests/{request_id}/approve",
    "/api/v1/remediation/requests/{request_id}/reject",
    "/api/v1/finops/rate-cards",
    "/api/v1/finops/rate-cards/{rate_card_id}",
    "/api/v1/finops/focus-import",
    "/api/v1/finops/summary",
    "/api/v1/finops/rightsizing",
)


def test_phase20_routes_registered_in_openapi() -> None:
    app = create_app()
    paths = app.openapi()["paths"]
    missing = [path for path in EXPECTED_PHASE20_PATHS if path not in paths]
    assert not missing, f"Missing Phase 20 OpenAPI paths: {missing}"
    assert len(EXPECTED_PHASE20_PATHS) == 14
