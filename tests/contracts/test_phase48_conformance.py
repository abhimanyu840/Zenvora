"""Phase 48 executable contract conformance suite (48-21).

Fixture-based contract conformance tests (NOT live vendor validation).
Uses Python stdlib + already-installed jsonschema, pydantic v2, PyYAML, and pytest
with zero new pip dependencies.
"""

from __future__ import annotations

import importlib.util
import json
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import pytest
import yaml
from jsonschema import Draft202012Validator, FormatChecker
from pydantic import BaseModel, ConfigDict, Field, ValidationError
from referencing import Registry, Resource

REPO_ROOT = Path(__file__).resolve().parents[2]
CONTRACTS_DIR = REPO_ROOT / "contracts" / "v1"
FIXTURES_DIR = REPO_ROOT / "tests" / "contracts" / "fixtures" / "v1"
POSITIVE_DIR = FIXTURES_DIR / "positive"
NEGATIVE_DIR = FIXTURES_DIR / "negative"
STORAGE_SAMPLES_DIR = REPO_ROOT / "storage" / "profiles" / "samples"
STORAGE_VALIDATOR_PATH = REPO_ROOT / "scripts" / "validate-storage-profile.py"


def _build_format_checker() -> FormatChecker:
    checker = FormatChecker()

    @checker.checks("uuid", ValueError)
    def _check_uuid(value: object) -> bool:
        if not isinstance(value, str):
            return True
        parsed = uuid.UUID(value)
        return str(parsed) == value.lower()

    @checker.checks("date-time", ValueError)
    def _check_datetime(value: object) -> bool:
        if not isinstance(value, str):
            return True
        normalized = value[:-1] + "+00:00" if value.endswith("Z") else value
        dt = datetime.fromisoformat(normalized)
        return dt.tzinfo is not None

    @checker.checks("uri", ValueError)
    def _check_uri(value: object) -> bool:
        if not isinstance(value, str):
            return True
        return "://" in value and " " not in value

    return checker


def _load_schemas() -> tuple[dict[str, dict[str, Any]], Registry]:
    schemas: dict[str, dict[str, Any]] = {}
    resources: list[tuple[str, Resource[dict[str, Any]]]] = []
    for path in sorted(CONTRACTS_DIR.glob("*.schema.json")):
        data = json.loads(path.read_text(encoding="utf-8"))
        schemas[path.name] = data
        if "$id" in data:
            resources.append((data["$id"], Resource.from_contents(data)))
    registry: Registry = Registry().with_resources(resources)
    return schemas, registry


SCHEMAS, SCHEMA_REGISTRY = _load_schemas()
FORMAT_CHECKER = _build_format_checker()


def _schema_name_for_fixture(fixture_path: Path) -> str:
    prefix = fixture_path.name.split("__", 1)[0]
    schema_name = f"{prefix}.schema.json"
    assert schema_name in SCHEMAS, (
        f"Fixture {fixture_path.name} references unknown schema {schema_name}"
    )
    return schema_name


def _validator_for(schema_name: str) -> Draft202012Validator:
    return Draft202012Validator(
        SCHEMAS[schema_name],
        registry=SCHEMA_REGISTRY,
        format_checker=FORMAT_CHECKER,
    )


def _validation_errors(schema_name: str, payload: dict[str, Any]) -> list[str]:
    validator = _validator_for(schema_name)
    return [
        f"{'.'.join(str(p) for p in err.absolute_path) or '<root>'}: {err.message}"
        for err in sorted(validator.iter_errors(payload), key=lambda e: list(e.absolute_path))
    ]


def _parse_rfc3339(ts: str) -> datetime:
    normalized = ts[:-1] + "+00:00" if ts.endswith("Z") else ts
    return datetime.fromisoformat(normalized).astimezone(timezone.utc)


def _load_storage_validator_module() -> Any:
    spec = importlib.util.spec_from_file_location(
        "validate_storage_profile", STORAGE_VALIDATOR_PATH
    )
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


POSITIVE_FIXTURES = sorted(POSITIVE_DIR.glob("*.json"))
NEGATIVE_FIXTURES = sorted(NEGATIVE_DIR.glob("*.json"))

# Expected failure reason fragments for every negative fixture.
EXPECTED_NEGATIVE_REASONS: dict[str, str] = {
    "metric.v1__label_budget_exceeded.json": "too many properties",
    "metric.v1__missing_value_and_counter.json": "not valid under any of the given schemas",
    "log.v1__bad_severity.json": "not one of",
    "event.v1__bad_trap_oid.json": "does not match",
    "flow-record.v1__invalid_aggregation_mode.json": "not one of",
    "ingestion-envelope.v1__bad_tenant_uuid.json": "not a 'uuid'",
    "ingestion-envelope.v1__unknown_field.json": "Additional properties are not allowed",
    "entity.v1__invalid_lifecycle_state.json": "not one of",
    "relationship.v1__confidence_out_of_range.json": "greater than the maximum",
    "source-instance.v1__raw_secret_field.json": "Additional properties are not allowed",
    "provenance.v1__missing_observed_time.json": "'observed_time' is a required property",
    "freshness-state.v1__invalid_state.json": "not one of",
    "sync-checkpoint.v1__bad_tombstone_ratio.json": "greater than the maximum",
    "autodiscovery-policy.v1__ssrf_guard_disabled.json": "True was expected",
    "universal-profile-pack.v1__unsigned_missing_sig.json": "'signature' is a required property",
    "universal-profile-pack.v1__cel_cost_exceeded.json": "greater than the maximum",
    "connector-manifest.v1__conditional_missing_condition.json": "'condition' is a required property",
    "inventory-adapter.v1__arbitrary_sql_allowed.json": "True was expected",
    "alert-event.v1__missing_original_payload.json": "'original_payload_json' is a required property",
    "open-box-correlation-policy.v1__llm_enabled_true.json": "False was expected",
}


# ---------------------------------------------------------------------------
# 1. Schema Validity & Coverage
# ---------------------------------------------------------------------------


def test_all_17_contracts_present_and_valid_draft_2020_12() -> None:
    assert len(SCHEMAS) == 17, f"Expected 17 schemas in contracts/v1, found {len(SCHEMAS)}"
    for name, schema in SCHEMAS.items():
        assert schema.get("$schema") == "https://json-schema.org/draft/2020-12/schema", (
            f"{name} must declare Draft 2020-12 $schema"
        )
        Draft202012Validator.check_schema(schema)


def test_fixture_corpus_covers_every_schema_positive_and_negative() -> None:
    pos_schemas = {_schema_name_for_fixture(p) for p in POSITIVE_FIXTURES}
    neg_schemas = {_schema_name_for_fixture(p) for p in NEGATIVE_FIXTURES}
    all_schemas = set(SCHEMAS.keys())

    assert len(POSITIVE_FIXTURES) + len(NEGATIVE_FIXTURES) >= 20
    assert pos_schemas == all_schemas, f"Missing positive fixtures for: {all_schemas - pos_schemas}"
    assert neg_schemas == all_schemas, f"Missing negative fixtures for: {all_schemas - neg_schemas}"
    assert set(EXPECTED_NEGATIVE_REASONS.keys()) == {p.name for p in NEGATIVE_FIXTURES}


# ---------------------------------------------------------------------------
# 2. Positive & Negative Fixture Schema Validation
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("fixture_path", POSITIVE_FIXTURES, ids=lambda p: p.name)
def test_positive_fixture_validates(fixture_path: Path) -> None:
    schema_name = _schema_name_for_fixture(fixture_path)
    payload = json.loads(fixture_path.read_text(encoding="utf-8"))
    errors = _validation_errors(schema_name, payload)
    assert errors == [], f"{fixture_path.name} failed {schema_name}: {errors}"


@pytest.mark.parametrize("fixture_path", NEGATIVE_FIXTURES, ids=lambda p: p.name)
def test_negative_fixture_fails_for_expected_reason(fixture_path: Path) -> None:
    schema_name = _schema_name_for_fixture(fixture_path)
    payload = json.loads(fixture_path.read_text(encoding="utf-8"))
    errors = _validation_errors(schema_name, payload)
    assert errors, f"Negative fixture {fixture_path.name} unexpectedly passed {schema_name}"
    expected = EXPECTED_NEGATIVE_REASONS[fixture_path.name]
    assert any(expected in err for err in errors), (
        f"{fixture_path.name} failed, but none of {errors!r} matched expected {expected!r}"
    )


# ---------------------------------------------------------------------------
# 3. storage-profile.v1 Compatibility Mapping
# ---------------------------------------------------------------------------


def test_storage_profile_v1_samples_and_universal_compat() -> None:
    validator_mod = _load_storage_validator_module()
    sample_names = ["hitachi-configuration-manager.yaml", "dell-powerstore.yaml"]

    for name in sample_names:
        sample_path = STORAGE_SAMPLES_DIR / name
        assert sample_path.is_file(), f"Missing storage sample {sample_path}"
        errors = validator_mod.validate_file(sample_path)
        assert errors == [], f"{name} failed validate-storage-profile.py: {errors}"

        raw = yaml.safe_load(sample_path.read_text(encoding="utf-8"))
        assert raw["apiVersion"] == "zenvora/storage-profile/v1"
        for key, (lo, hi) in validator_mod.BUDGET_LIMITS.items():
            assert lo <= raw["budgets"][key] <= hi, f"{name} budget {key} out of limits"

    compat_fixture = json.loads(
        (POSITIVE_DIR / "universal-profile-pack.v1__hitachi_storage_compat.json").read_text(
            encoding="utf-8"
        )
    )
    hitachi = yaml.safe_load(
        (STORAGE_SAMPLES_DIR / "hitachi-configuration-manager.yaml").read_text(encoding="utf-8")
    )
    assert compat_fixture["pack_id"] == hitachi["id"]
    assert compat_fixture["vendor"] == hitachi["vendor"]
    assert compat_fixture["product"] == hitachi["product"]
    assert compat_fixture["source_level"] == hitachi["source_level"]
    assert compat_fixture["legacy_compat"] == {
        "source_api_version": "zenvora/storage-profile/v1",
        "adapter": "storage-profile-v1-to-universal-v1",
        "lossless": True,
        "original_id": hitachi["id"],
    }


# ---------------------------------------------------------------------------
# 4. FlowRecord Edge 1m Pre-Aggregation Invariants
# ---------------------------------------------------------------------------


class _EdgeFlowRecordCheck(BaseModel):
    model_config = ConfigDict(extra="allow")

    aggregation_mode: str
    timestamp: datetime
    window_start: datetime
    window_end: datetime
    flow_count: int = Field(ge=1)


def _assert_edge_1m_invariants(record: dict[str, Any]) -> None:
    parsed = _EdgeFlowRecordCheck.model_validate(record)
    if parsed.aggregation_mode == "edge_1m":
        delta = (parsed.window_end - parsed.window_start).total_seconds()
        if delta != 60.0:
            raise ValueError(f"edge_1m window must be 60s, got {delta}s")
        if parsed.timestamp != parsed.window_end:
            raise ValueError("edge_1m timestamp must equal window_end")
        if parsed.flow_count < 1:
            raise ValueError("edge_1m flow_count must be >= 1")


def test_flow_record_edge_1m_pre_aggregation_invariants() -> None:
    for fname in (
        "flow-record.v1__ipfix_edge_1m.json",
        "flow-record.v1__sflow_sampled.json",
    ):
        rec = json.loads((POSITIVE_DIR / fname).read_text(encoding="utf-8"))
        assert rec["aggregation_mode"] == "edge_1m"
        _assert_edge_1m_invariants(rec)

    bad_window = json.loads(
        (POSITIVE_DIR / "flow-record.v1__ipfix_edge_1m.json").read_text(encoding="utf-8")
    )
    bad_window["window_end"] = "2026-12-16T10:00:30Z"
    bad_window["timestamp"] = "2026-12-16T10:00:30Z"
    with pytest.raises(ValueError, match="must be 60s"):
        _assert_edge_1m_invariants(bad_window)

    bad_ts = json.loads(
        (POSITIVE_DIR / "flow-record.v1__ipfix_edge_1m.json").read_text(encoding="utf-8")
    )
    bad_ts["timestamp"] = "2026-12-16T10:00:45Z"
    with pytest.raises(ValueError, match="must equal window_end"):
        _assert_edge_1m_invariants(bad_ts)

    bad_count = json.loads(
        (POSITIVE_DIR / "flow-record.v1__ipfix_edge_1m.json").read_text(encoding="utf-8")
    )
    bad_count["flow_count"] = 0
    with pytest.raises(ValidationError):
        _assert_edge_1m_invariants(bad_count)


# ---------------------------------------------------------------------------
# 5. Tenant Isolation & Payload Mismatch Rejection
# ---------------------------------------------------------------------------


def _assert_authenticated_tenant(auth_tenant_id: str, envelope: dict[str, Any]) -> None:
    uuid.UUID(auth_tenant_id)
    payload_tenant = envelope.get("tenant_id")
    if payload_tenant != auth_tenant_id:
        raise PermissionError(
            f"TENANT_MISMATCH: authenticated={auth_tenant_id} payload={payload_tenant}"
        )


def test_tenant_isolation_and_spoofed_payload_rejection() -> None:
    tenant_a = "11111111-1111-4111-8111-111111111111"
    tenant_b = "22222222-2222-4222-8222-222222222222"

    for fixture_path in POSITIVE_FIXTURES:
        payload = json.loads(fixture_path.read_text(encoding="utf-8"))
        parsed = uuid.UUID(payload["tenant_id"])
        assert str(parsed) == payload["tenant_id"]

    env = json.loads(
        (POSITIVE_DIR / "ingestion-envelope.v1__agent_metrics_batch.json").read_text(
            encoding="utf-8"
        )
    )
    _assert_authenticated_tenant(tenant_a, env)

    spoofed = dict(env)
    spoofed["tenant_id"] = tenant_b
    with pytest.raises(PermissionError, match="TENANT_MISMATCH"):
        _assert_authenticated_tenant(tenant_a, spoofed)


# ---------------------------------------------------------------------------
# 6. source_instance_id Multi-Instance Provenance Separation
# ---------------------------------------------------------------------------


def test_source_instance_id_provenance_separation() -> None:
    eu = json.loads(
        (POSITIVE_DIR / "source-instance.v1__servicenow_prod_eu.json").read_text(encoding="utf-8")
    )
    us = json.loads(
        (POSITIVE_DIR / "source-instance.v1__servicenow_prod_us.json").read_text(encoding="utf-8")
    )
    assert eu["source_type"] == us["source_type"] == "servicenow"
    assert eu["source_instance_id"] != us["source_instance_id"]
    assert eu["instance_key"] != us["instance_key"]

    entity = json.loads(
        (POSITIVE_DIR / "entity.v1__compute_host_active.json").read_text(encoding="utf-8")
    )
    ext_keys = {(e["source_instance_id"], e["external_id"]) for e in entity["external_ids"]}
    assert len(ext_keys) == len(entity["external_ids"])
    assert len(ext_keys) >= 2


# ---------------------------------------------------------------------------
# 7. Freshness State Transitions (Distinct from Source Health)
# ---------------------------------------------------------------------------


def _evaluate_freshness(
    *,
    paused: bool,
    last_observed_age_seconds: float | None,
    delayed_after: int = 90,
    stale_after: int = 180,
) -> str:
    if paused:
        return "paused"
    if last_observed_age_seconds is None:
        return "never_seen"
    if last_observed_age_seconds < delayed_after:
        return "fresh"
    if last_observed_age_seconds < stale_after:
        return "delayed"
    return "stale"


def test_freshness_state_transitions_and_schema_enum() -> None:
    base = json.loads(
        (POSITIVE_DIR / "freshness-state.v1__fresh_vs_stale.json").read_text(encoding="utf-8")
    )
    for state in ("fresh", "delayed", "stale", "paused", "never_seen", "unavailable"):
        candidate = dict(base)
        candidate["freshness_state"] = state
        candidate["source_health_status"] = "healthy"
        if state == "never_seen":
            candidate["last_observed_time"] = None
            candidate["age_seconds"] = None
        assert _validation_errors("freshness-state.v1.schema.json", candidate) == []

    assert _evaluate_freshness(paused=False, last_observed_age_seconds=30.0) == "fresh"
    assert _evaluate_freshness(paused=False, last_observed_age_seconds=120.0) == "delayed"
    assert _evaluate_freshness(paused=False, last_observed_age_seconds=240.0) == "stale"
    assert _evaluate_freshness(paused=True, last_observed_age_seconds=10.0) == "paused"
    assert _evaluate_freshness(paused=False, last_observed_age_seconds=None) == "never_seen"


# ---------------------------------------------------------------------------
# 8. Deterministic Open-Box Alert Storm Grouping Invariants
# ---------------------------------------------------------------------------


def _deterministic_group_alerts(
    policy: dict[str, Any], alerts: list[dict[str, Any]]
) -> list[dict[str, Any]]:
    rule = sorted(policy["correlation_rules"], key=lambda r: r["priority"])[0]
    eq_tags = rule["equality_tags"]
    window = rule["window_seconds"]
    groups: dict[tuple[tuple[str, str], ...], list[dict[str, Any]]] = {}

    for alert in sorted(alerts, key=lambda a: (a["timestamps"]["observed_time"], a["alert_event_id"])):
        labels = alert.get("enrichment", {}).get("labels", {})
        tag_key = tuple((k, str(labels.get(k, ""))) for k in eq_tags)
        groups.setdefault(tag_key, []).append(alert)

    out: list[dict[str, Any]] = []
    for tag_key, members in sorted(groups.items()):
        root = members[0]
        root_ts = _parse_rfc3339(root["timestamps"]["observed_time"])
        group_id = str(uuid.uuid5(uuid.NAMESPACE_DNS, f"{rule['rule_id']}:{tag_key}:{root_ts.isoformat()}"))
        for member in members:
            member_ts = _parse_rfc3339(member["timestamps"]["observed_time"])
            within_window = abs((member_ts - root_ts).total_seconds()) <= window
            out.append(
                {
                    "alert_event_id": member["alert_event_id"],
                    "group_id": group_id if within_window else member["alert_event_id"],
                    "rule_id": rule["rule_id"],
                    "matched_tags": [f"{k}={v}" for k, v in tag_key],
                    "window_seconds": window,
                }
            )
    return out


def test_open_box_deterministic_correlation_invariants() -> None:
    policy = json.loads(
        (POSITIVE_DIR / "open-box-correlation-policy.v1__deterministic_storm.json").read_text(
            encoding="utf-8"
        )
    )
    assert policy["audit"]["require_explanation"] is True
    assert policy["audit"]["llm_enabled"] is False

    alert = json.loads(
        (POSITIVE_DIR / "alert-event.v1__storm_correlated.json").read_text(encoding="utf-8")
    )
    explanation = alert["correlation_explanation"]
    assert explanation is not None
    assert explanation["rule_id"] == policy["correlation_rules"][0]["rule_id"]
    assert explanation["hop_distance"] <= policy["correlation_rules"][0]["max_hops"]
    assert explanation["window_seconds"] <= policy["correlation_rules"][0]["window_seconds"]

    sibling = dict(alert)
    sibling["alert_event_id"] = "77777777-7777-4777-8777-777777777799"
    sibling["timestamps"] = dict(alert["timestamps"], observed_time="2026-12-16T10:02:00Z")

    run_1 = _deterministic_group_alerts(policy, [alert, sibling])
    run_2 = _deterministic_group_alerts(policy, [sibling, alert])
    assert run_1 == run_2
    assert run_1[0]["group_id"] == run_1[1]["group_id"]
    assert run_1[0]["matched_tags"] == ["site=dc-eu-1", "env=prod"]
