"""Contract & rule fixture tests for Storage Module Phase S0 (ST-06, ST-07).

Validates:
- ST-06: Binary (IEC) vs decimal (SI) capacity conversions, zero-capacity guard,
  and Hitachi `-1` unlimited subscription sentinel semantics.
- ST-07: Default path & capacity health rules YAML structure and deterministic
  fixture evaluation (OneView parity, including Hitachi default empty group 0 exclusion).
- Migration static checks: every CREATE TABLE in 00019_storage_module_s0.sql enforces
  ENABLE/FORCE ROW LEVEL SECURITY and contains no raw secret columns.
"""

from __future__ import annotations

import math
import re
from pathlib import Path
from typing import Any

import pytest
import yaml

REPO_ROOT = Path(__file__).resolve().parents[2]
CAPACITY_DOC = REPO_ROOT / "docs" / "storage-capacity-and-units.md"
RULES_YAML = REPO_ROOT / "storage" / "rules" / "path-and-capacity.v1.yaml"
MIGRATION_SQL = REPO_ROOT / "storage" / "postgres" / "migrations" / "00019_storage_module_s0.sql"

BINARY_FACTORS: dict[str, int] = {
    "B": 1,
    "KiB": 1024,
    "MiB": 1024**2,
    "GiB": 1024**3,
    "TiB": 1024**4,
    "PiB": 1024**5,
}

DECIMAL_FACTORS: dict[str, int] = {
    "B": 1,
    "KB": 1000,
    "MB": 1000**2,
    "GB": 1000**3,
    "TB": 1000**4,
    "PB": 1000**5,
}

ALL_FACTORS: dict[str, int] = {**BINARY_FACTORS, **DECIMAL_FACTORS}

EXPECTED_RULE_IDS: set[str] = {
    "path.single",
    "path.reduced",
    "path.down",
    "initiator.logged_out",
    "access.masked",
    "access.no_initiator",
    "pool.used_high",
    "pool.oversubscribed",
    "pool.full_soon",
    "array.unreachable",
    "credential.error",
    "collection.stale",
}

VALID_SEVERITIES: set[str] = {"info", "warning", "critical"}
REQUIRED_RULE_KEYS: set[str] = {
    "id",
    "severity",
    "expr",
    "reason_template",
    "evidence_fields",
}


def to_bytes(value: float, unit: str) -> int:
    if value < 0:
        raise ValueError(f"capacity must be non-negative, got {value}")
    factor = ALL_FACTORS[unit]
    return int(round(value * factor))


def from_bytes(num_bytes: int, unit: str) -> float:
    return num_bytes / ALL_FACTORS[unit]


def compute_used_ratio(used_bytes: int | None, usable_bytes: int | None) -> float | None:
    if used_bytes is None or usable_bytes is None or usable_bytes <= 0:
        return None
    if used_bytes < 0:
        raise ValueError("used_bytes must be non-negative")
    return min(max(used_bytes / usable_bytes, 0.0), 1.0)


def normalize_hitachi_subscription(rate: float | int | None) -> dict[str, Any]:
    """Normalize Hitachi virtualVolumeCapacityRate into neutral subscription fields."""
    if rate is None:
        return {
            "subscription_unlimited": False,
            "subscription_limit": None,
            "subscribed_ratio": None,
        }
    if rate == -1:
        return {
            "subscription_unlimited": True,
            "subscription_limit": None,
            "subscribed_ratio": None,
        }
    if rate < 0:
        raise ValueError(f"unexpected negative subscription rate sentinel: {rate}")
    return {
        "subscription_unlimited": False,
        "subscription_limit": float(rate) / 100.0,
        "subscribed_ratio": float(rate) / 100.0,
    }


def evaluate_access_group_rules(
    group: dict[str, Any], rules_doc: dict[str, Any]
) -> dict[str, str]:
    """Deterministic reference evaluator for OneView-parity access-group rules."""
    findings: dict[str, str] = {}
    rule_by_id = {r["id"]: r for r in rules_doc["rules"]}

    excluded_rule_ids: set[str] = set()
    for excl in rules_doc.get("exclusions", []):
        if (
            excl["id"] == "exclude.hitachi.default_empty_host_group_0"
            and group.get("vendor") == "hitachi"
            and group.get("group_number") == 0
            and group.get("initiator_count", 0) == 0
        ):
            excluded_rule_ids.update(excl.get("applies_to", []))

    active = group["active_paths"]
    configured = group["configured_paths"]
    init_count = group["initiator_count"]
    vol_count = group["mapped_volume_count"]

    if active == 1 and configured > 1:
        findings["path.single"] = rule_by_id["path.single"]["severity"]
    if 0 < active < configured:
        findings["path.reduced"] = rule_by_id["path.reduced"]["severity"]
    if active == 0 and init_count > 0:
        findings["path.down"] = rule_by_id["path.down"]["severity"]
    if vol_count == 0 and "access.masked" not in excluded_rule_ids:
        findings["access.masked"] = rule_by_id["access.masked"]["severity"]
    if init_count == 0:
        findings["access.no_initiator"] = rule_by_id["access.no_initiator"]["severity"]

    return findings


def evaluate_initiator_rules(
    initiator: dict[str, Any], rules_doc: dict[str, Any]
) -> dict[str, str]:
    rule_by_id = {r["id"]: r for r in rules_doc["rules"]}
    if initiator.get("registered") and not initiator.get("logged_in"):
        return {"initiator.logged_out": rule_by_id["initiator.logged_out"]["severity"]}
    return {}


def evaluate_pool_rules(
    pool: dict[str, Any], rules_doc: dict[str, Any]
) -> dict[str, str]:
    findings: dict[str, str] = {}
    rule_by_id = {r["id"]: r for r in rules_doc["rules"]}
    used_high = rule_by_id["pool.used_high"]
    warn_threshold = used_high["thresholds"]["warning"]
    crit_threshold = used_high["thresholds"]["critical"]

    ratio = compute_used_ratio(pool.get("used_bytes"), pool.get("usable_bytes"))
    if ratio is not None:
        if ratio >= crit_threshold:
            findings["pool.used_high"] = "critical"
        elif ratio >= warn_threshold:
            findings["pool.used_high"] = "warning"

    sub_unlimited = bool(pool.get("subscription_unlimited", False))
    sub_limit = pool.get("subscription_limit")
    sub_ratio = pool.get("subscribed_ratio")
    if (
        not sub_unlimited
        and sub_limit is not None
        and sub_ratio is not None
        and sub_ratio >= sub_limit
    ):
        findings["pool.oversubscribed"] = rule_by_id["pool.oversubscribed"]["severity"]

    return findings


@pytest.fixture(scope="module")
def rules_doc() -> dict[str, Any]:
    assert RULES_YAML.exists(), f"Missing rules file: {RULES_YAML}"
    return yaml.safe_load(RULES_YAML.read_text(encoding="utf-8"))


# ---------------------------------------------------------------------------
# ST-06: Capacity Units & Unlimited Subscription Semantics
# ---------------------------------------------------------------------------


def test_capacity_doc_exists_and_covers_core_concepts() -> None:
    text = CAPACITY_DOC.read_text(encoding="utf-8")
    for token in ("1,099,511,627,776", "1.099511627776 TB", "subscription_unlimited", "-1"):
        assert token in text, f"Expected {token!r} in {CAPACITY_DOC}"


@pytest.mark.parametrize(
    ("value", "unit", "expected_bytes"),
    [
        (1, "KiB", 1024),
        (1, "MiB", 1_048_576),
        (1, "GiB", 1_073_741_824),
        (1, "TiB", 1_099_511_627_776),
        (1, "PiB", 1_125_899_906_842_624),
        (1, "KB", 1_000),
        (1, "MB", 1_000_000),
        (1, "GB", 1_000_000_000),
        (1, "TB", 1_000_000_000_000),
        (1, "PB", 1_000_000_000_000_000),
    ],
)
def test_binary_and_decimal_unit_conversions(value: int, unit: str, expected_bytes: int) -> None:
    assert to_bytes(value, unit) == expected_bytes


def test_tib_to_gib_and_tb_parity() -> None:
    one_tib = to_bytes(1, "TiB")
    assert from_bytes(one_tib, "GiB") == 1024.0
    assert math.isclose(from_bytes(one_tib, "TB"), 1.099511627776, rel_tol=0.0, abs_tol=1e-12)


def test_zero_capacity_pool_safe_ratio() -> None:
    assert compute_used_ratio(0, 0) is None
    assert compute_used_ratio(1024, 0) is None
    assert compute_used_ratio(None, 1024) is None
    assert compute_used_ratio(512, None) is None


def test_used_ratio_bounds_and_clamping() -> None:
    one_tib = to_bytes(1, "TiB")
    assert math.isclose(compute_used_ratio(to_bytes(800, "GiB"), one_tib) or 0.0, 0.78125)
    assert compute_used_ratio(one_tib * 2, one_tib) == 1.0
    with pytest.raises(ValueError):
        compute_used_ratio(-1, one_tib)


def test_hitachi_unlimited_subscription_sentinel() -> None:
    normalized = normalize_hitachi_subscription(-1)
    assert normalized["subscription_unlimited"] is True
    assert normalized["subscription_limit"] is None
    assert normalized["subscribed_ratio"] is None

    normal = normalize_hitachi_subscription(120)
    assert normal["subscription_unlimited"] is False
    assert normal["subscription_limit"] == 1.2
    assert normal["subscribed_ratio"] == 1.2


# ---------------------------------------------------------------------------
# ST-07: Default Health Rules YAML & Fixture Evaluation
# ---------------------------------------------------------------------------


def test_rules_yaml_structure_and_completeness(rules_doc: dict[str, Any]) -> None:
    assert rules_doc["apiVersion"] == "zenvora/storage-rules/v1"

    rules = rules_doc["rules"]
    assert isinstance(rules, list)
    ids = [r["id"] for r in rules]
    assert len(ids) == len(set(ids)), "Rule IDs must be unique"
    assert set(ids) == EXPECTED_RULE_IDS

    for rule in rules:
        missing = REQUIRED_RULE_KEYS - set(rule.keys())
        assert not missing, f"Rule {rule.get('id')} missing keys: {sorted(missing)}"
        assert rule["severity"] in VALID_SEVERITIES, f"Invalid severity on {rule['id']}"
        assert isinstance(rule["expr"], str) and rule["expr"].strip()
        assert isinstance(rule["reason_template"], str) and rule["reason_template"].strip()
        assert isinstance(rule["evidence_fields"], list) and len(rule["evidence_fields"]) > 0

    exclusions = rules_doc.get("exclusions", [])
    excl_ids = {e["id"] for e in exclusions}
    assert "exclude.hitachi.default_empty_host_group_0" in excl_ids
    hg0_excl = next(
        e for e in exclusions if e["id"] == "exclude.hitachi.default_empty_host_group_0"
    )
    assert "access.masked" in hg0_excl["applies_to"]
    assert hg0_excl["vendor"] == "hitachi"


def test_path_rule_fixtures(rules_doc: dict[str, Any]) -> None:
    # Healthy redundant group
    healthy = evaluate_access_group_rules(
        {
            "vendor": "hitachi",
            "group_number": 5,
            "active_paths": 2,
            "configured_paths": 2,
            "initiator_count": 2,
            "mapped_volume_count": 4,
        },
        rules_doc,
    )
    assert healthy == {}

    # Single active path out of 2 -> path.single + path.reduced
    single = evaluate_access_group_rules(
        {
            "vendor": "hitachi",
            "group_number": 6,
            "active_paths": 1,
            "configured_paths": 2,
            "initiator_count": 2,
            "mapped_volume_count": 3,
        },
        rules_doc,
    )
    assert single["path.single"] == "warning"
    assert single["path.reduced"] == "warning"
    assert "path.down" not in single

    # Reduced redundancy without single path (2 of 4 active)
    reduced = evaluate_access_group_rules(
        {
            "vendor": "netapp",
            "group_number": 10,
            "active_paths": 2,
            "configured_paths": 4,
            "initiator_count": 4,
            "mapped_volume_count": 8,
        },
        rules_doc,
    )
    assert reduced["path.reduced"] == "warning"
    assert "path.single" not in reduced

    # All paths down with registered initiators
    down = evaluate_access_group_rules(
        {
            "vendor": "hitachi",
            "group_number": 7,
            "active_paths": 0,
            "configured_paths": 2,
            "initiator_count": 2,
            "mapped_volume_count": 1,
        },
        rules_doc,
    )
    assert down["path.down"] == "critical"
    assert "path.reduced" not in down

    # Masked group (non-default group with no mapped volumes)
    masked = evaluate_access_group_rules(
        {
            "vendor": "hitachi",
            "group_number": 12,
            "active_paths": 2,
            "configured_paths": 2,
            "initiator_count": 2,
            "mapped_volume_count": 0,
        },
        rules_doc,
    )
    assert masked["access.masked"] == "warning"

    # Hitachi default empty host group 0 MUST be excluded from access.masked
    default_hg0 = evaluate_access_group_rules(
        {
            "vendor": "hitachi",
            "group_number": 0,
            "active_paths": 0,
            "configured_paths": 0,
            "initiator_count": 0,
            "mapped_volume_count": 0,
        },
        rules_doc,
    )
    assert "access.masked" not in default_hg0
    assert default_hg0["access.no_initiator"] == "info"

    # Logged-out initiator
    logged_out = evaluate_initiator_rules({"registered": True, "logged_in": False}, rules_doc)
    assert logged_out["initiator.logged_out"] == "warning"
    assert evaluate_initiator_rules({"registered": True, "logged_in": True}, rules_doc) == {}


def test_pool_rule_fixtures(rules_doc: dict[str, Any]) -> None:
    one_tib = to_bytes(1, "TiB")

    # Warning threshold at 82%
    warn_pool = evaluate_pool_rules(
        {
            "used_bytes": int(one_tib * 0.82),
            "usable_bytes": one_tib,
            "subscription_unlimited": False,
            "subscription_limit": 1.3,
            "subscribed_ratio": 1.1,
        },
        rules_doc,
    )
    assert warn_pool["pool.used_high"] == "warning"
    assert "pool.oversubscribed" not in warn_pool

    # Critical threshold at 92% + oversubscribed
    crit_pool = evaluate_pool_rules(
        {
            "used_bytes": int(one_tib * 0.92),
            "usable_bytes": one_tib,
            "subscription_unlimited": False,
            "subscription_limit": 1.3,
            "subscribed_ratio": 1.5,
        },
        rules_doc,
    )
    assert crit_pool["pool.used_high"] == "critical"
    assert crit_pool["pool.oversubscribed"] == "warning"

    # Unlimited subscription pool MUST skip pool.oversubscribed even with high virtual ratio
    sub = normalize_hitachi_subscription(-1)
    unlimited_pool = evaluate_pool_rules(
        {
            "used_bytes": int(one_tib * 0.50),
            "usable_bytes": one_tib,
            **sub,
        },
        rules_doc,
    )
    assert unlimited_pool == {}

    # Even if a caller populates subscribed_ratio > 10.0, unlimited flag suppresses alert
    unlimited_high_virtual = evaluate_pool_rules(
        {
            "used_bytes": int(one_tib * 0.50),
            "usable_bytes": one_tib,
            "subscription_unlimited": True,
            "subscription_limit": 1.0,
            "subscribed_ratio": 12.0,
        },
        rules_doc,
    )
    assert "pool.oversubscribed" not in unlimited_high_virtual


# ---------------------------------------------------------------------------
# Migration Static Checks (00019_storage_module_s0.sql)
# ---------------------------------------------------------------------------


def test_migration_rls_and_no_secret_columns() -> None:
    sql = MIGRATION_SQL.read_text(encoding="utf-8")
    tables = re.findall(r"CREATE TABLE IF NOT EXISTS\s+(\w+)\s*\(", sql, flags=re.IGNORECASE)
    assert len(tables) == 14, f"Expected 14 storage tables, found {len(tables)}: {tables}"

    for table in tables:
        assert re.search(
            rf"ALTER TABLE\s+{re.escape(table)}\s+ENABLE ROW LEVEL SECURITY;",
            sql,
            flags=re.IGNORECASE,
        ), f"Table {table} missing ENABLE ROW LEVEL SECURITY"
        assert re.search(
            rf"ALTER TABLE\s+{re.escape(table)}\s+FORCE ROW LEVEL SECURITY;",
            sql,
            flags=re.IGNORECASE,
        ), f"Table {table} missing FORCE ROW LEVEL SECURITY"

    forbidden_col_pattern = re.compile(
        r"^\s*(?:password|client_secret|api_token)\b", flags=re.IGNORECASE | re.MULTILINE
    )
    matches = forbidden_col_pattern.findall(sql)
    assert not matches, f"Forbidden secret columns found in migration: {matches}"
