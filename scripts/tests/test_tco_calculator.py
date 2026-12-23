"""Unit tests for stdlib-only scripts/tco_calculator.py."""

from __future__ import annotations

import copy
import csv
import hashlib
import io
import json
from pathlib import Path

import pytest

from scripts import tco_calculator

REPO_ROOT = Path(__file__).resolve().parents[2]
SEED_ASSUMPTIONS = REPO_ROOT / "docs" / "implementation" / "phase-49" / "tco-assumptions.json"


def _load_seed() -> dict:
    return json.loads(SEED_ASSUMPTIONS.read_text(encoding="utf-8"))


def test_seed_assumptions_valid() -> None:
    data = _load_seed()
    validated = tco_calculator.validate_assumptions(data)
    assert validated["schema_version"] == "1.0"
    assert validated["estate_tiers_hosts"] == [50, 1000, 10000]
    names = {c["name"] for c in validated["competitors"]}
    assert names == {"LogicMonitor", "ScienceLogic SL1", "IBM SevOne", "BigPanda", "Moogsoft"}


@pytest.mark.parametrize("missing_field", ["confidence", "source_date"])
def test_schema_rejects_missing_confidence_or_source_date_on_competitor(missing_field: str) -> None:
    data = _load_seed()
    bad = copy.deepcopy(data)
    del bad["competitors"][0][missing_field]
    with pytest.raises(tco_calculator.AssumptionsError, match=missing_field):
        tco_calculator.validate_assumptions(bad)


def test_schema_rejects_invalid_confidence_label() -> None:
    data = _load_seed()
    bad = copy.deepcopy(data)
    bad["competitors"][0]["confidence"] = "GUESSED"
    with pytest.raises(tco_calculator.AssumptionsError, match="confidence"):
        tco_calculator.validate_assumptions(bad)


def test_schema_rejects_missing_citation() -> None:
    data = _load_seed()
    bad = copy.deepcopy(data)
    del bad["zenvora_unit_costs"]["vcpu_monthly_usd"]["source"]
    with pytest.raises(tco_calculator.AssumptionsError, match="citation"):
        tco_calculator.validate_assumptions(bad)


def test_five_component_summation_and_csv_header() -> None:
    data = _load_seed()
    rows, _ = tco_calculator.compute_rows(data)

    zenvora_rows = [r for r in rows if r["vendor"] == "Zenvora"]
    assert len(zenvora_rows) == 6  # 2 profiles * 3 host tiers
    for row in zenvora_rows:
        component_sum = round(
            row["licensing_usd_mo"]
            + row["hardware_usd_mo"]
            + row["storage_usd_mo"]
            + row["wan_usd_mo"]
            + row["operations_usd_mo"],
            2,
        )
        assert row["total_usd_mo"] == component_sum
        assert row["licensing_usd_mo"] == 0.0
        assert row["per_host_usd_mo"] == round(row["total_usd_mo"] / row["hosts"], 2)

    # Lite profile must have zero object storage cost (no SeaweedFS)
    lite_row = next(r for r in zenvora_rows if r["profile"] == "lite" and r["hosts"] == 1000)
    dist_row = next(r for r in zenvora_rows if r["profile"] == "distributed" and r["hosts"] == 1000)
    assert lite_row["meta"]["object_gb"] == 0.0
    assert dist_row["meta"]["object_gb"] > 0.0

    csv_text = tco_calculator.render_csv(rows)
    reader = list(csv.reader(io.StringIO(csv_text)))
    assert reader[0] == tco_calculator.CSV_HEADER

    # Verify ordering: (profile, hosts) grouped with Zenvora first per group
    groups: dict[tuple[str, str], list[str]] = {}
    for line in reader[1:]:
        groups.setdefault((line[0], line[1]), []).append(line[2])
    for key, vendors in groups.items():
        assert vendors[0] == "Zenvora", f"Zenvora not first in group {key}"
        assert vendors[1:] == sorted(vendors[1:]), f"Competitors not sorted in group {key}"


def test_unknown_vendor_breakeven_math() -> None:
    data = _load_seed()
    rows, _ = tco_calculator.compute_rows(data)
    for profile in ("lite", "distributed"):
        for hosts in (50, 1000, 10000):
            z_row = next(
                r for r in rows if r["profile"] == profile and r["hosts"] == hosts and r["vendor"] == "Zenvora"
            )
            for vendor in ("IBM SevOne", "BigPanda", "Moogsoft", "ScienceLogic SL1"):
                v_row = next(
                    r for r in rows if r["profile"] == profile and r["hosts"] == hosts and r["vendor"] == vendor
                )
                assert v_row["licensing_usd_mo"] is None
                assert v_row["total_usd_mo"] is None
                assert v_row["savings_multiple_vs_zenvora"] is None
                expected_1x = round((z_row["total_usd_mo"] * 1.0) / hosts, 2)
                expected_5x = round((z_row["total_usd_mo"] * 5.0) / hosts, 2)
                assert v_row["breakeven_1x_usd_host_mo"] == expected_1x
                assert v_row["breakeven_5x_usd_host_mo"] == expected_5x


def test_assumptions_override_propagation(tmp_path: Path) -> None:
    base = _load_seed()
    override = copy.deepcopy(base)
    override["zenvora_unit_costs"]["vcpu_monthly_usd"]["value"] = 60.0
    override_path = tmp_path / "override.json"
    override_path.write_text(json.dumps(override), encoding="utf-8")

    base_rows, _ = tco_calculator.compute_rows(base)
    override_rows, _ = tco_calculator.compute_rows(json.loads(override_path.read_text(encoding="utf-8")))

    base_z = next(r for r in base_rows if r["profile"] == "distributed" and r["hosts"] == 1000 and r["vendor"] == "Zenvora")
    over_z = next(r for r in override_rows if r["profile"] == "distributed" and r["hosts"] == 1000 and r["vendor"] == "Zenvora")
    assert over_z["hardware_usd_mo"] > base_z["hardware_usd_mo"]
    assert over_z["total_usd_mo"] > base_z["total_usd_mo"]


def test_cli_byte_identical_determinism(tmp_path: Path) -> None:
    md1 = tmp_path / "run1.md"
    csv1 = tmp_path / "run1.csv"
    md2 = tmp_path / "run2.md"
    csv2 = tmp_path / "run2.csv"

    ch_bench = tmp_path / "ch.json"
    ch_bench.write_text(
        json.dumps(
            {
                "codec": "ZSTD(1)",
                "mode": "LIVE_COMPOSE",
                "evidence_label": "LOCAL_INTEGRATION_TESTED",
                "compression_ratio": 8.0,
                "rows": 10000,
                "insert_rows_per_sec": 14000.0,
                "query_p95_ms": 200.0,
            }
        ),
        encoding="utf-8",
    )
    wan_bench = tmp_path / "wan.json"
    wan_bench.write_text(
        json.dumps(
            {
                "evidence_label": "CONTRACT_TESTED",
                "outcome": "PASS",
                "flows_in": 100000,
                "traps_in": 10000,
                "tuple_collapse_ratio": 1.01,
                "encoding_overhead_ratio": 3.58,
                "gzip_compression_ratio": 8.61,
                "end_to_end_ratio": 8.73,
                "clear_recovery_pairs_in": 1000,
                "clear_recovery_pairs_out": 1000,
                "netem_status": "DEFERRED_TO_REAL_SERVER_VALIDATION",
            }
        ),
        encoding="utf-8",
    )

    rc1 = tco_calculator.main(
        [
            "--assumptions",
            str(SEED_ASSUMPTIONS),
            "--ch-bench",
            str(ch_bench),
            "--wan-bench",
            str(wan_bench),
            "--md-out",
            str(md1),
            "--csv-out",
            str(csv1),
        ]
    )
    rc2 = tco_calculator.main(
        [
            "--assumptions",
            str(SEED_ASSUMPTIONS),
            "--ch-bench",
            str(ch_bench),
            "--wan-bench",
            str(wan_bench),
            "--md-out",
            str(md2),
            "--csv-out",
            str(csv2),
        ]
    )
    assert rc1 == 0
    assert rc2 == 0
    assert hashlib.sha256(md1.read_bytes()).hexdigest() == hashlib.sha256(md2.read_bytes()).hexdigest()
    assert hashlib.sha256(csv1.read_bytes()).hexdigest() == hashlib.sha256(csv2.read_bytes()).hexdigest()
