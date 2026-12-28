"""Phase 60 Plan 01 regression tests for dashboard bug fixes."""

from __future__ import annotations

import re
from pathlib import Path

import pytest
from pydantic import ValidationError

from app.routers.dashboards import (
    DASHBOARD_TEMPLATES,
    DashboardUpdateRequest,
    DashboardWidgetPayload,
)

REPO_ROOT = Path(__file__).resolve().parents[2]
METRIC_CATALOG_PATH = REPO_ROOT / "ui" / "packages" / "mfe-metrics" / "src" / "metricCatalog.ts"

ALLOWED_CAMEL_CONFIG_KEYS = {
    "metricName",
    "aggregation",
    "chartStyle",
    "unit",
    "dataSource",
    "kpiKey",
    "hostTypeFilter",
    "severityFilter",
    "markdown",
    "limit",
}

LEGACY_SNAKE_CONFIG_KEYS = {
    "metric",
    "chart_kind",
    "source",
    "body",
    "columns",
    "group",
}


def _extract_catalog_metric_ids() -> set[str]:
    text = METRIC_CATALOG_PATH.read_text(encoding="utf-8")
    catalog_section = text.split("export const KNOWN_METRIC_CATALOG", 1)[1].split("];", 1)[0]
    return set(re.findall(r"id:\s*'([^']+)'", catalog_section))


def test_builtin_templates_use_camelcase_schema_and_catalog_metric_ids() -> None:
    catalog_ids = _extract_catalog_metric_ids()
    assert catalog_ids, "Expected metric catalog IDs to be parsed"
    assert len(DASHBOARD_TEMPLATES) >= 4

    for template in DASHBOARD_TEMPLATES:
        for widget in template.widgets:
            validated = DashboardWidgetPayload.model_validate(widget.model_dump())
            cfg = validated.config

            # No legacy snake_case config keys allowed
            legacy_hits = LEGACY_SNAKE_CONFIG_KEYS.intersection(cfg.keys())
            assert not legacy_hits, (
                f"Template {template.key!r} widget {widget.id!r} uses legacy keys: {legacy_hits}"
            )

            # All keys must belong to the camelCase frontend widget config schema
            unknown_keys = set(cfg.keys()) - ALLOWED_CAMEL_CONFIG_KEYS
            assert not unknown_keys, (
                f"Template {template.key!r} widget {widget.id!r} has unknown keys: {unknown_keys}"
            )

            # Metric widgets must specify a real catalog metricName
            is_metric_widget = (
                validated.type == "chart"
                or (validated.type == "number" and cfg.get("kpiKey") == "metric_latest")
                or (validated.type == "table" and cfg.get("dataSource") == "metrics")
            )
            if is_metric_widget:
                metric_name = cfg.get("metricName")
                assert isinstance(metric_name, str) and metric_name.strip(), (
                    f"Template {template.key!r} widget {widget.id!r} missing metricName"
                )
                assert metric_name in catalog_ids, (
                    f"Template {template.key!r} widget {widget.id!r} references "
                    f"non-catalog metric {metric_name!r}"
                )
            elif "metricName" in cfg:
                assert cfg["metricName"] in catalog_ids

            if validated.type == "text":
                assert isinstance(cfg.get("markdown"), str) and cfg["markdown"].strip()


def test_share_update_payload_requires_name() -> None:
    with pytest.raises(ValidationError):
        DashboardUpdateRequest.model_validate(
            {
                "visibility": "workspace",
                "team_id": None,
                "change_summary": "Changed visibility to workspace",
            }
        )

    valid = DashboardUpdateRequest.model_validate(
        {
            "name": "Unified Operations Wall",
            "visibility": "workspace",
            "team_id": None,
            "change_summary": "Changed visibility to workspace",
        }
    )
    assert valid.name == "Unified Operations Wall"
    assert valid.visibility == "workspace"


def test_kiosk_mint_source_uses_token_meta_and_omits_token_from_url() -> None:
    router_src = (REPO_ROOT / "api" / "app" / "routers" / "dashboards.py").read_text(
        encoding="utf-8"
    )
    assert '"token_meta": meta.model_dump()' in router_src
    assert 'kiosk_url = f"#/dashboards/{dashboard_id}?kiosk=1"' in router_src
    assert "&token={raw_token}" not in router_src

    ui_api_src = (
        REPO_ROOT / "ui" / "packages" / "mfe-dashboards" / "src" / "dashboardsApi.ts"
    ).read_text(encoding="utf-8")
    assert "obj.token_meta" in ui_api_src
    assert "obj.token_info" not in ui_api_src


