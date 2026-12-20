from __future__ import annotations

import json
import re
from pathlib import Path

import yaml

REPO_ROOT = Path(__file__).resolve().parents[2]
ALERTS_PATH = REPO_ROOT / "deploy" / "monitoring" / "self-monitoring-alerts.yaml"
DASHBOARD_PATH = REPO_ROOT / "deploy" / "monitoring" / "self-monitoring-dashboard.json"
RUNBOOK_PATH = REPO_ROOT / "docs" / "runbooks" / "platform-self-monitoring.md"

REQUIRED_SUBSYSTEMS = {
    "gateway",
    "kafka",
    "storage-writer",
    "clickhouse",
    "postgres",
    "valkey",
    "collectors",
}

FORBIDDEN_LABELS = (
    "host_id",
    "entity_id",
    "external_id",
    "target_ip",
    "endpoint_url",
    "request_id",
    "series_id",
    "error_message",
    "secret_ref",
)

GO_METRIC_SOURCES = (
    REPO_ROOT / "gateway" / "cmd" / "gateway" / "metrics.go",
    REPO_ROOT / "collectors" / "cmd" / "collectors" / "metrics.go",
    REPO_ROOT / "storage" / "cmd" / "writer" / "metrics.go",
)


def _declared_go_metrics() -> set[str]:
    names: set[str] = set()
    pattern = re.compile(r"\b(zenvora_pipeline_[a-z0-9_]+)\b")
    for src in GO_METRIC_SOURCES:
        assert src.exists(), f"missing Go metrics file: {src}"
        names.update(pattern.findall(src.read_text(encoding="utf-8")))
    return names


def test_alerts_yaml_valid_and_covers_all_subsystems() -> None:
    data = yaml.safe_load(ALERTS_PATH.read_text(encoding="utf-8"))
    assert isinstance(data, dict)
    groups = data.get("groups")
    assert isinstance(groups, list) and len(groups) >= 1

    rules = [rule for grp in groups for rule in grp.get("rules", [])]
    subsystems = {rule.get("labels", {}).get("subsystem") for rule in rules}
    assert REQUIRED_SUBSYSTEMS.issubset(subsystems), (
        f"missing subsystems in alerts: {REQUIRED_SUBSYSTEMS - subsystems}"
    )

    alert_names = {rule.get("alert") for rule in rules}
    assert "ClickHouseTooManyParts" in alert_names
    assert "GatewayRateLimitSpike" in alert_names
    assert "CollectorSitebufDropped" in alert_names

    declared = _declared_go_metrics()
    raw_alerts = ALERTS_PATH.read_text(encoding="utf-8")
    referenced = set(re.findall(r"\b(zenvora_pipeline_[a-z0-9_]+)\b", raw_alerts))
    assert referenced.issubset(declared), (
        f"alerts reference undeclared metrics: {referenced - declared}"
    )


def test_dashboard_json_valid_and_covers_all_subsystems() -> None:
    data = json.loads(DASHBOARD_PATH.read_text(encoding="utf-8"))
    assert data.get("title") == "Zenvora Platform Self-Monitoring"
    panels = data.get("panels")
    assert isinstance(panels, list) and len(panels) >= 7

    subsystems = {panel.get("subsystem") for panel in panels}
    assert REQUIRED_SUBSYSTEMS.issubset(subsystems), (
        f"missing subsystems in dashboard: {REQUIRED_SUBSYSTEMS - subsystems}"
    )

    declared = _declared_go_metrics()
    raw_dash = DASHBOARD_PATH.read_text(encoding="utf-8")
    referenced = set(re.findall(r"\b(zenvora_pipeline_[a-z0-9_]+)\b", raw_dash))
    assert referenced.issubset(declared), (
        f"dashboard references undeclared metrics: {referenced - declared}"
    )


def test_runbook_covers_all_subsystems() -> None:
    text = RUNBOOK_PATH.read_text(encoding="utf-8")
    for heading in (
        "## 1. Ingestion Gateway",
        "## 2. Kafka KRaft",
        "## 3. Storage Writer",
        "## 4. ClickHouse",
        "## 5. PostgreSQL",
        "## 6. Valkey",
        "## 7. Agentless Collectors",
    ):
        assert heading in text, f"missing runbook section: {heading}"
    assert "system.parts" in text
    assert "system.merges" in text


def test_no_forbidden_labels_in_go_metrics_or_monitoring_artifacts() -> None:
    for path in (*GO_METRIC_SOURCES, ALERTS_PATH, DASHBOARD_PATH):
        text = path.read_text(encoding="utf-8")
        # Strip comment lines in Go files before checking emitted metric labels
        if path.suffix == ".go":
            lines = [ln for ln in text.splitlines() if not ln.lstrip().startswith("//")]
            text = "\n".join(lines)
        for label in FORBIDDEN_LABELS:
            assert label not in text, f"forbidden label {label!r} found in {path}"
