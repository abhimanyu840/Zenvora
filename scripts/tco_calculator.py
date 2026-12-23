#!/usr/bin/env python3
"""Stdlib-only 5-component TCO calculator CLI for Zenvora Phase 57.

Computes:
    TCO_monthly = licensing + hardware + storage + WAN + operations

across `lite` (no Kafka/SeaweedFS) and `distributed` profiles at configured
host tiers (default: 50, 1,000, 10,000), emitting deterministic Markdown and
CSV reports.

Zero third-party dependencies (stdlib only).
"""

from __future__ import annotations

import argparse
import csv
import io
import json
import math
import sys
from pathlib import Path
from typing import Any

VALID_CONFIDENCE_LABELS = frozenset({"PUBLICLY_VERIFIED", "ESTIMATED", "UNKNOWN"})

CSV_HEADER = [
    "profile",
    "hosts",
    "vendor",
    "confidence",
    "source_date",
    "licensing_usd_mo",
    "hardware_usd_mo",
    "storage_usd_mo",
    "wan_usd_mo",
    "operations_usd_mo",
    "total_usd_mo",
    "per_host_usd_mo",
    "savings_multiple_vs_zenvora",
    "breakeven_1x_usd_host_mo",
    "breakeven_5x_usd_host_mo",
]

REQUIRED_UNIT_COSTS = (
    "vcpu_monthly_usd",
    "ram_gb_monthly_usd",
    "nvme_gb_monthly_usd",
    "object_gb_monthly_usd",
    "wan_egress_gb_usd",
    "fte_annual_loaded_usd",
)

DEFAULT_ASSUMPTIONS = Path("docs/implementation/phase-49/tco-assumptions.json")
DEFAULT_MD_OUT = Path("docs/implementation/phase-49/tco-results.md")
DEFAULT_CSV_OUT = Path("docs/implementation/phase-49/tco-results.csv")


class AssumptionsError(ValueError):
    """Raised when tco-assumptions.json fails schema validation."""


def _validate_pricing_entry(entry: Any, label: str, *, require_value: bool) -> None:
    if not isinstance(entry, dict):
        raise AssumptionsError(f"{label}: expected object, got {type(entry).__name__}")

    confidence = entry.get("confidence")
    if not isinstance(confidence, str) or confidence not in VALID_CONFIDENCE_LABELS:
        raise AssumptionsError(
            f"{label}: invalid or missing confidence {confidence!r}; "
            f"expected one of {sorted(VALID_CONFIDENCE_LABELS)}"
        )

    source_date = entry.get("source_date")
    if not isinstance(source_date, str) or not source_date.strip():
        raise AssumptionsError(f"{label}: missing or empty source_date")

    source_url = entry.get("source_url")
    source = entry.get("source")
    has_source_url = isinstance(source_url, str) and bool(source_url.strip())
    has_source = isinstance(source, str) and bool(source.strip())
    if not (has_source_url or has_source):
        raise AssumptionsError(
            f"{label}: missing citation; require non-empty 'source_url' or 'source' "
            "(e.g. 'internal_assumption')"
        )

    if require_value:
        value = entry.get("value")
        if not isinstance(value, (int, float)) or isinstance(value, bool) or value < 0:
            raise AssumptionsError(f"{label}: 'value' must be a non-negative number")


def validate_assumptions(data: Any) -> dict[str, Any]:
    """Validate the editable tco-assumptions.json schema strictly."""
    if not isinstance(data, dict):
        raise AssumptionsError("assumptions root must be a JSON object")

    for req_key in (
        "schema_version",
        "generated_date",
        "currency",
        "estate_tiers_hosts",
        "profiles",
        "zenvora_unit_costs",
        "retention_days",
        "modeled_signals_per_host_day_mb",
        "ops_fte_by_tier",
        "competitors",
    ):
        if req_key not in data:
            raise AssumptionsError(f"missing required top-level key: {req_key}")

    tiers = data["estate_tiers_hosts"]
    if not isinstance(tiers, list) or not tiers:
        raise AssumptionsError("estate_tiers_hosts must be a non-empty list of ints")
    for tier in tiers:
        if not isinstance(tier, int) or isinstance(tier, bool) or tier <= 0:
            raise AssumptionsError(f"invalid host tier: {tier!r}")

    ret = data["retention_days"]
    if not isinstance(ret, dict):
        raise AssumptionsError("retention_days must be a JSON object")
    for rk in ("metrics_raw", "metrics_rollups", "logs", "events", "flows_hot", "flows_cold"):
        rv = ret.get(rk)
        if not isinstance(rv, (int, float)) or isinstance(rv, bool) or rv < 0:
            raise AssumptionsError(f"retention_days.{rk} must be a non-negative number")
    if "traces" in ret:
        tv = ret["traces"]
        if not isinstance(tv, (int, float)) or isinstance(tv, bool) or tv < 0:
            raise AssumptionsError("retention_days.traces must be a non-negative number")

    sig = data["modeled_signals_per_host_day_mb"]
    if not isinstance(sig, dict):
        raise AssumptionsError("modeled_signals_per_host_day_mb must be a JSON object")
    for sk in ("metrics_raw", "logs", "events", "traces", "flows_raw"):
        sv = sig.get(sk)
        if not isinstance(sv, (int, float)) or isinstance(sv, bool) or sv < 0:
            raise AssumptionsError(f"modeled_signals_per_host_day_mb.{sk} must be a non-negative number")

    profiles = data["profiles"]
    if not isinstance(profiles, dict) or not profiles:
        raise AssumptionsError("profiles must be a non-empty object")
    for prof_name in ("lite", "distributed"):
        if prof_name not in profiles:
            raise AssumptionsError(f"profiles missing required profile: {prof_name}")

    unit_costs = data["zenvora_unit_costs"]
    if not isinstance(unit_costs, dict):
        raise AssumptionsError("zenvora_unit_costs must be an object")
    for key in REQUIRED_UNIT_COSTS:
        if key not in unit_costs:
            raise AssumptionsError(f"zenvora_unit_costs missing key: {key}")
        _validate_pricing_entry(
            unit_costs[key], f"zenvora_unit_costs.{key}", require_value=True
        )

    ops_fte = data["ops_fte_by_tier"]
    if not isinstance(ops_fte, dict):
        raise AssumptionsError("ops_fte_by_tier must be an object")
    for tier in tiers:
        key = str(tier)
        if key not in ops_fte:
            raise AssumptionsError(f"ops_fte_by_tier missing tier key: {key}")
        val = ops_fte[key]
        if not isinstance(val, (int, float)) or isinstance(val, bool) or val < 0:
            raise AssumptionsError(f"ops_fte_by_tier.{key} must be a non-negative number")

    competitors = data["competitors"]
    if not isinstance(competitors, list) or not competitors:
        raise AssumptionsError("competitors must be a non-empty list")
    for idx, comp in enumerate(competitors):
        name = comp.get("name") if isinstance(comp, dict) else None
        label = f"competitors[{idx}] ({name or 'unnamed'})"
        if not isinstance(name, str) or not name.strip():
            raise AssumptionsError(f"competitors[{idx}]: missing or empty name")
        _validate_pricing_entry(comp, label, require_value=False)

        low = comp.get("price_per_unit_month_low")
        high = comp.get("price_per_unit_month_high")
        if (low is None) != (high is None):
            raise AssumptionsError(
                f"{label}: price_per_unit_month_low and price_per_unit_month_high "
                "must both be numbers or both be null/omitted"
            )
        if low is not None and high is not None:
            if (
                not isinstance(low, (int, float))
                or isinstance(low, bool)
                or not isinstance(high, (int, float))
                or isinstance(high, bool)
                or low < 0
                or high < low
            ):
                raise AssumptionsError(
                    f"{label}: invalid price range low={low!r}, high={high!r}"
                )

    return data


def load_json_file(path: Path) -> dict[str, Any]:
    with path.open("r", encoding="utf-8") as fh:
        payload = json.load(fh)
    if not isinstance(payload, dict):
        raise ValueError(f"{path}: expected JSON object")
    return payload


def _extract_benchmark_inputs(
    assumptions: dict[str, Any],
    scale_report: dict[str, Any] | None,
    ch_bench: dict[str, Any] | None,
    wan_bench: dict[str, Any] | None,
) -> dict[str, Any]:
    compression_ratio = float(assumptions.get("default_compression_ratio", 8.0))
    compression_source = "default_assumption"
    ch_meta: dict[str, Any] = {}
    if ch_bench is not None:
        raw_ratio = ch_bench.get("compression_ratio")
        if isinstance(raw_ratio, (int, float)) and not isinstance(raw_ratio, bool) and raw_ratio > 0:
            compression_ratio = float(raw_ratio)
            compression_source = (
                f"ch_bench ({ch_bench.get('mode', 'unknown')}, "
                f"{ch_bench.get('codec', 'unknown')}, "
                f"{ch_bench.get('evidence_label', 'unlabeled')})"
            )
        ch_meta = {
            "codec": ch_bench.get("codec"),
            "mode": ch_bench.get("mode"),
            "evidence_label": ch_bench.get("evidence_label"),
            "compression_ratio": round(compression_ratio, 4),
            "insert_rows_per_sec": ch_bench.get("insert_rows_per_sec"),
            "query_p95_ms": ch_bench.get("query_p95_ms"),
            "rows": ch_bench.get("rows"),
        }

    wan_reduction_ratio = float(assumptions.get("default_wan_reduction_ratio", 1.0))
    wan_source = "default_assumption"
    wan_meta: dict[str, Any] = {}
    if wan_bench is not None:
        raw_wan = wan_bench.get("end_to_end_ratio")
        if isinstance(raw_wan, (int, float)) and not isinstance(raw_wan, bool) and raw_wan > 0:
            wan_reduction_ratio = float(raw_wan)
            wan_source = f"wan_bench ({wan_bench.get('evidence_label', 'unlabeled')})"
        wan_meta = {
            "evidence_label": wan_bench.get("evidence_label"),
            "outcome": wan_bench.get("outcome"),
            "flows_in": wan_bench.get("flows_in"),
            "traps_in": wan_bench.get("traps_in"),
            "tuple_collapse_ratio": wan_bench.get("tuple_collapse_ratio"),
            "encoding_overhead_ratio": wan_bench.get("encoding_overhead_ratio"),
            "gzip_compression_ratio": wan_bench.get("gzip_compression_ratio"),
            "end_to_end_ratio": wan_bench.get("end_to_end_ratio"),
            "clear_recovery_pairs_in": wan_bench.get("clear_recovery_pairs_in"),
            "clear_recovery_pairs_out": wan_bench.get("clear_recovery_pairs_out"),
            "netem_status": wan_bench.get("netem_status"),
        }

    scale_meta: dict[str, Any] = {}
    if scale_report is not None:
        env = scale_report.get("environment")
        scale_meta = {
            "mode": scale_report.get("mode"),
            "evidence_label": scale_report.get("evidence_label"),
            "outcome": scale_report.get("outcome"),
            "step_fraction": scale_report.get("step_fraction"),
            "hosts": scale_report.get("hosts"),
            "accepted_samples": scale_report.get("accepted_samples"),
            "sustained_rps": scale_report.get("sustained_rps"),
            "environment": env.get("environment") if isinstance(env, dict) else None,
        }

    return {
        "compression_ratio": compression_ratio,
        "compression_source": compression_source,
        "ch_meta": ch_meta,
        "wan_reduction_ratio": wan_reduction_ratio,
        "wan_source": wan_source,
        "wan_meta": wan_meta,
        "scale_meta": scale_meta,
    }


def _compute_zenvora_row(
    assumptions: dict[str, Any],
    profile_name: str,
    hosts: int,
    compression_ratio: float,
    wan_reduction_ratio: float,
) -> dict[str, Any]:
    profile = assumptions["profiles"][profile_name]
    costs = assumptions["zenvora_unit_costs"]
    ret = assumptions["retention_days"]
    sig = assumptions["modeled_signals_per_host_day_mb"]

    vcpu_cost = float(costs["vcpu_monthly_usd"]["value"])
    ram_cost = float(costs["ram_gb_monthly_usd"]["value"])
    nvme_cost = float(costs["nvme_gb_monthly_usd"]["value"])
    obj_cost = float(costs["object_gb_monthly_usd"]["value"])
    wan_cost = float(costs["wan_egress_gb_usd"]["value"])
    fte_annual = float(costs["fte_annual_loaded_usd"]["value"])

    base_vcpu = float(profile.get("base_vcpu", 4 if profile_name == "lite" else 12))
    base_ram_gb = float(profile.get("base_ram_gb", 8 if profile_name == "lite" else 32))
    vcpu_per_1k = float(profile.get("vcpu_per_1k_hosts", 4.0 if profile_name == "lite" else 8.0))
    ram_per_1k = float(profile.get("ram_gb_per_1k_hosts", 16.0 if profile_name == "lite" else 32.0))

    scale_k = hosts / 1000.0
    vcpus = math.ceil(base_vcpu + scale_k * vcpu_per_1k)
    ram_gb = math.ceil(base_ram_gb + scale_k * ram_per_1k)

    licensing_usd_mo = 0.0
    hardware_usd_mo = round(vcpus * vcpu_cost + ram_gb * ram_cost, 2)

    metrics_raw_mb = float(sig.get("metrics_raw", 12))
    logs_mb = float(sig.get("logs", 50))
    events_mb = float(sig.get("events", 5))
    traces_mb = float(sig.get("traces", 25))
    flows_raw_mb = float(sig.get("flows_raw", 40))

    hot_raw_gb = hosts * (
        (
            metrics_raw_mb * float(ret["metrics_raw"])
            + logs_mb * float(ret["logs"])
            + events_mb * float(ret["events"])
            + traces_mb * float(ret.get("traces", ret["logs"]))
            + flows_raw_mb * float(ret["flows_hot"])
        )
        / 1024.0
    )
    rollup_raw_gb = hosts * ((metrics_raw_mb * 0.01 * float(ret["metrics_rollups"])) / 1024.0)
    nvme_gb = (hot_raw_gb + rollup_raw_gb) / compression_ratio

    if profile.get("seaweedfs_enabled", False):
        cold_raw_gb = hosts * ((flows_raw_mb * float(ret["flows_cold"])) / 1024.0)
        object_gb = cold_raw_gb / compression_ratio
    else:
        object_gb = 0.0

    storage_usd_mo = round(nvme_gb * nvme_cost + object_gb * obj_cost, 2)

    monthly_raw_wan_gb = hosts * ((flows_raw_mb * 30.0) / 1024.0)
    effective_wan_gb = monthly_raw_wan_gb / wan_reduction_ratio
    wan_usd_mo = round(effective_wan_gb * wan_cost, 2)

    ops_fte = float(assumptions["ops_fte_by_tier"][str(hosts)])
    operations_usd_mo = round(ops_fte * (fte_annual / 12.0), 2)

    total_usd_mo = round(
        licensing_usd_mo + hardware_usd_mo + storage_usd_mo + wan_usd_mo + operations_usd_mo,
        2,
    )
    per_host_usd_mo = round(total_usd_mo / hosts, 2)

    return {
        "profile": profile_name,
        "hosts": hosts,
        "vendor": "Zenvora",
        "confidence": "ESTIMATED",
        "source_date": assumptions["generated_date"],
        "licensing_usd_mo": licensing_usd_mo,
        "hardware_usd_mo": hardware_usd_mo,
        "storage_usd_mo": storage_usd_mo,
        "wan_usd_mo": wan_usd_mo,
        "operations_usd_mo": operations_usd_mo,
        "total_usd_mo": total_usd_mo,
        "per_host_usd_mo": per_host_usd_mo,
        "savings_multiple_vs_zenvora": 1.0,
        "breakeven_1x_usd_host_mo": None,
        "breakeven_5x_usd_host_mo": None,
        "meta": {
            "vcpus": vcpus,
            "ram_gb": ram_gb,
            "nvme_gb": round(nvme_gb, 2),
            "object_gb": round(object_gb, 2),
            "wan_gb_mo": round(effective_wan_gb, 2),
            "ops_fte": ops_fte,
        },
    }


def compute_breakeven_per_host_month(zenvora_total_monthly: float, hosts: int, multiple: float) -> float:
    """Compute breakeven_per_host_month(m) = (Zenvora_TCO_monthly * m) / hosts."""
    if hosts <= 0:
        raise ValueError("hosts must be > 0")
    return (zenvora_total_monthly * multiple) / hosts


def compute_rows(
    assumptions: dict[str, Any],
    scale_report: dict[str, Any] | None = None,
    ch_bench: dict[str, Any] | None = None,
    wan_bench: dict[str, Any] | None = None,
) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """Compute all sorted comparison rows and benchmark metadata."""
    bench_ctx = _extract_benchmark_inputs(assumptions, scale_report, ch_bench, wan_bench)
    compression_ratio = bench_ctx["compression_ratio"]
    wan_reduction_ratio = bench_ctx["wan_reduction_ratio"]

    rows: list[dict[str, Any]] = []
    profile_names = sorted(assumptions["profiles"].keys())
    tiers = sorted(int(t) for t in assumptions["estate_tiers_hosts"])

    for profile_name in profile_names:
        for hosts in tiers:
            zenvora_row = _compute_zenvora_row(
                assumptions=assumptions,
                profile_name=profile_name,
                hosts=hosts,
                compression_ratio=compression_ratio,
                wan_reduction_ratio=wan_reduction_ratio,
            )
            z_total = zenvora_row["total_usd_mo"]
            rows.append(zenvora_row)

            competitor_rows: list[dict[str, Any]] = []
            for comp in assumptions["competitors"]:
                low = comp.get("price_per_unit_month_low")
                high = comp.get("price_per_unit_month_high")
                has_price = low is not None and high is not None

                if has_price:
                    midpoint = (float(low) + float(high)) / 2.0
                    licensing = round(hosts * midpoint, 2)
                    hardware = 0.0
                    storage = 0.0
                    wan = 0.0
                    operations = 0.0
                    total = round(licensing + hardware + storage + wan + operations, 2)
                    per_host = round(total / hosts, 2)
                    multiple = round(total / z_total, 2) if z_total > 0 else None
                    be_1x = None
                    be_5x = None
                    price_range_note = f"${float(low):.2f}-${float(high):.2f}/host/mo (midpoint ${midpoint:.2f})"
                else:
                    licensing = None
                    hardware = None
                    storage = None
                    wan = None
                    operations = None
                    total = None
                    per_host = None
                    multiple = None
                    be_1x = round(compute_breakeven_per_host_month(z_total, hosts, 1.0), 2)
                    be_5x = round(compute_breakeven_per_host_month(z_total, hosts, 5.0), 2)
                    price_range_note = None

                competitor_rows.append(
                    {
                        "profile": profile_name,
                        "hosts": hosts,
                        "vendor": comp["name"],
                        "confidence": comp["confidence"],
                        "source_date": comp["source_date"],
                        "licensing_usd_mo": licensing,
                        "hardware_usd_mo": hardware,
                        "storage_usd_mo": storage,
                        "wan_usd_mo": wan,
                        "operations_usd_mo": operations,
                        "total_usd_mo": total,
                        "per_host_usd_mo": per_host,
                        "savings_multiple_vs_zenvora": multiple,
                        "breakeven_1x_usd_host_mo": be_1x,
                        "breakeven_5x_usd_host_mo": be_5x,
                        "meta": {
                            "source_url": comp.get("source_url") or comp.get("source", ""),
                            "notes": comp.get("notes", ""),
                            "price_range_note": price_range_note,
                        },
                    }
                )

            competitor_rows.sort(key=lambda r: r["vendor"])
            rows.extend(competitor_rows)

    return rows, bench_ctx


def _fmt_csv_num(value: float | None) -> str:
    if value is None:
        return ""
    return f"{value:.2f}"


def _fmt_md_usd(value: float | None) -> str:
    if value is None:
        return "—"
    return f"${value:,.2f}"


def _fmt_md_num(value: float | None, suffix: str = "") -> str:
    if value is None:
        return "—"
    return f"{value:.2f}{suffix}"


def render_csv(rows: list[dict[str, Any]]) -> str:
    buf = io.StringIO()
    writer = csv.writer(buf, lineterminator="\n")
    writer.writerow(CSV_HEADER)
    for row in rows:
        writer.writerow(
            [
                row["profile"],
                row["hosts"],
                row["vendor"],
                row["confidence"],
                row["source_date"],
                _fmt_csv_num(row["licensing_usd_mo"]),
                _fmt_csv_num(row["hardware_usd_mo"]),
                _fmt_csv_num(row["storage_usd_mo"]),
                _fmt_csv_num(row["wan_usd_mo"]),
                _fmt_csv_num(row["operations_usd_mo"]),
                _fmt_csv_num(row["total_usd_mo"]),
                _fmt_csv_num(row["per_host_usd_mo"]),
                _fmt_csv_num(row["savings_multiple_vs_zenvora"]),
                _fmt_csv_num(row["breakeven_1x_usd_host_mo"]),
                _fmt_csv_num(row["breakeven_5x_usd_host_mo"]),
            ]
        )
    return buf.getvalue()


def render_markdown(
    assumptions: dict[str, Any],
    rows: list[dict[str, Any]],
    bench_ctx: dict[str, Any],
) -> str:
    lines: list[str] = []
    lines.append("# Zenvora Phase 57 TCO Comparison Report")
    lines.append("")
    lines.append(f"- **Schema Version:** `{assumptions['schema_version']}`")
    lines.append(f"- **Assumptions Date:** `{assumptions['generated_date']}`")
    lines.append(f"- **Currency:** `{assumptions['currency']}`")
    lines.append("- **Formula:** `TCO_monthly = licensing + hardware + storage + WAN + operations`")
    lines.append("- **Notice:** No fabricated competitor list prices are used. Vendors without public rate cards display `1x` (parity) and `5x` breakeven `$/host/month` thresholds against Zenvora TCO.")
    lines.append("")

    lines.append("## Measured Benchmark Inputs")
    lines.append("")
    lines.append(f"- **ClickHouse Compression Ratio:** `{bench_ctx['compression_ratio']:.4f}x` (`{bench_ctx['compression_source']}`)")
    if bench_ctx["ch_meta"]:
        cm = bench_ctx["ch_meta"]
        lines.append(
            f"  - Codec: `{cm.get('codec')}`, Mode: `{cm.get('mode')}`, "
            f"Rows: `{cm.get('rows')}`, Insert rows/s: `{cm.get('insert_rows_per_sec')}`, "
            f"Query p95 ms: `{cm.get('query_p95_ms')}`, Label: `{cm.get('evidence_label')}`"
        )
    lines.append(f"- **WAN Byte-Reduction Ratio:** `{bench_ctx['wan_reduction_ratio']:.4f}x` (`{bench_ctx['wan_source']}`)")
    if bench_ctx["wan_meta"]:
        wm = bench_ctx["wan_meta"]
        lines.append(
            f"  - Corpus: `{wm.get('flows_in')}` flows / `{wm.get('traps_in')}` traps, "
            f"Tuple collapse: `{_fmt_md_num(wm.get('tuple_collapse_ratio'), 'x')}`, "
            f"Encoding overhead: `{_fmt_md_num(wm.get('encoding_overhead_ratio'), 'x')}`, "
            f"Gzip wire: `{_fmt_md_num(wm.get('gzip_compression_ratio'), 'x')}`, "
            f"End-to-end: `{_fmt_md_num(wm.get('end_to_end_ratio'), 'x')}`, "
            f"Clear/recovery pairs: `{wm.get('clear_recovery_pairs_out')}/{wm.get('clear_recovery_pairs_in')}`, "
            f"Label: `{wm.get('evidence_label')}`, `tc netem`: `{wm.get('netem_status')}`"
        )
    if bench_ctx["scale_meta"]:
        sm = bench_ctx["scale_meta"]
        lines.append(
            f"- **Scale Report:** Mode `{sm.get('mode')}`, Step `{sm.get('step_fraction')}`, "
            f"Hosts `{sm.get('hosts')}`, Accepted samples `{sm.get('accepted_samples')}`, "
            f"Sustained RPS `{sm.get('sustained_rps')}`, Outcome `{sm.get('outcome')}`, "
            f"Environment `{sm.get('environment')}`, Label: `{sm.get('evidence_label')}`"
        )
    lines.append("")

    lines.append("## Modeled Signal Volumes (Not Load-Generated Locally)")
    lines.append("")
    sig = assumptions["modeled_signals_per_host_day_mb"]
    ret = assumptions["retention_days"]
    lines.append("| Signal | MB/host/day (Modeled) | Hot Retention (days) | Cold Retention (days) |")
    lines.append("| --- | ---: | ---: | ---: |")
    lines.append(f"| Metrics (raw) | {sig.get('metrics_raw', 0)} | {ret.get('metrics_raw', 0)} | {ret.get('metrics_rollups', 0)} (rollups) |")
    lines.append(f"| Logs | {sig.get('logs', 0)} | {ret.get('logs', 0)} | — |")
    lines.append(f"| Events | {sig.get('events', 0)} | {ret.get('events', 0)} | — |")
    lines.append(f"| Traces | {sig.get('traces', 0)} | {ret.get('traces', ret.get('logs', 0))} | — |")
    lines.append(f"| Flows | {sig.get('flows_raw', 0)} | {ret.get('flows_hot', 0)} | {ret.get('flows_cold', 0)} (distributed) |")
    lines.append("")

    lines.append("## Comparison Tables by Profile and Host Tier")
    lines.append("")

    grouped: dict[tuple[str, int], list[dict[str, Any]]] = {}
    for row in rows:
        key = (row["profile"], row["hosts"])
        grouped.setdefault(key, []).append(row)

    for (profile_name, hosts) in sorted(grouped.keys()):
        group_rows = grouped[(profile_name, hosts)]
        z_row = group_rows[0]
        zm = z_row["meta"]
        lines.append(f"### Profile: `{profile_name}` — {hosts:,} hosts")
        lines.append("")
        lines.append(
            f"Zenvora sizing: `{zm['vcpus']}` vCPU, `{zm['ram_gb']}` GiB RAM, "
            f"`{zm['nvme_gb']:.2f}` GB NVMe, `{zm['object_gb']:.2f}` GB object storage, "
            f"`{zm['wan_gb_mo']:.2f}` GB/mo WAN egress, `{zm['ops_fte']}` FTE."
        )
        lines.append("")
        lines.append(
            "| Vendor | Confidence | Source Date | Licensing | Hardware | Storage | WAN | Operations | Total $/mo | $/host/mo | Multiple vs Zenvora | Breakeven 1x ($/host/mo) | Breakeven 5x ($/host/mo) |"
        )
        lines.append(
            "| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |"
        )
        for r in group_rows:
            lines.append(
                f"| {r['vendor']} | `{r['confidence']}` | {r['source_date']} "
                f"| {_fmt_md_usd(r['licensing_usd_mo'])} "
                f"| {_fmt_md_usd(r['hardware_usd_mo'])} "
                f"| {_fmt_md_usd(r['storage_usd_mo'])} "
                f"| {_fmt_md_usd(r['wan_usd_mo'])} "
                f"| {_fmt_md_usd(r['operations_usd_mo'])} "
                f"| {_fmt_md_usd(r['total_usd_mo'])} "
                f"| {_fmt_md_usd(r['per_host_usd_mo'])} "
                f"| {_fmt_md_num(r['savings_multiple_vs_zenvora'], 'x')} "
                f"| {_fmt_md_usd(r['breakeven_1x_usd_host_mo'])} "
                f"| {_fmt_md_usd(r['breakeven_5x_usd_host_mo'])} |"
            )
        lines.append("")

    lines.append("## Competitor Pricing Provenance & Caveats")
    lines.append("")
    lines.append("| Vendor | Confidence | Source Date | Source | Notes |")
    lines.append("| --- | --- | --- | --- | --- |")
    for comp in assumptions["competitors"]:
        src = comp.get("source_url") or comp.get("source", "")
        notes = comp.get("notes", "").replace("|", "\\|")
        lines.append(
            f"| {comp['name']} | `{comp['confidence']}` | {comp['source_date']} | `{src}` | {notes} |"
        )
    lines.append("")

    lines.append("## Zenvora Unit Cost Assumptions")
    lines.append("")
    lines.append("| Cost Key | Value (USD) | Confidence | Source Date | Citation |")
    lines.append("| --- | ---: | --- | --- | --- |")
    for key in REQUIRED_UNIT_COSTS:
        entry = assumptions["zenvora_unit_costs"][key]
        src = entry.get("source_url") or entry.get("source", "")
        lines.append(
            f"| `{key}` | {float(entry['value']):.4f} | `{entry['confidence']}` | {entry['source_date']} | `{src}` |"
        )
    lines.append("")
    return "\n".join(lines)


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Stdlib-only 5-component TCO calculator for Zenvora Phase 57."
    )
    parser.add_argument(
        "--assumptions",
        type=Path,
        default=DEFAULT_ASSUMPTIONS,
        help="Path to editable tco-assumptions.json",
    )
    parser.add_argument(
        "--md-out",
        type=Path,
        default=DEFAULT_MD_OUT,
        help="Output path for Markdown TCO report",
    )
    parser.add_argument(
        "--csv-out",
        type=Path,
        default=DEFAULT_CSV_OUT,
        help="Output path for CSV TCO comparison table",
    )
    parser.add_argument(
        "--scale-report",
        type=Path,
        default=None,
        help="Optional typed ScaleReport JSON from tests/load/main.go",
    )
    parser.add_argument(
        "--ch-bench",
        type=Path,
        default=None,
        help="Optional typed BenchmarkReport JSON from tests/load/main.go -ch-bench-json",
    )
    parser.add_argument(
        "--wan-bench",
        type=Path,
        default=None,
        help="Optional typed WAN report JSON from collectors/cmd/wan-bench",
    )
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    try:
        raw_assumptions = load_json_file(args.assumptions)
        assumptions = validate_assumptions(raw_assumptions)
        scale_report = load_json_file(args.scale_report) if args.scale_report else None
        ch_bench = load_json_file(args.ch_bench) if args.ch_bench else None
        wan_bench = load_json_file(args.wan_bench) if args.wan_bench else None
    except (OSError, ValueError, json.JSONDecodeError) as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 1

    rows, bench_ctx = compute_rows(
        assumptions=assumptions,
        scale_report=scale_report,
        ch_bench=ch_bench,
        wan_bench=wan_bench,
    )
    md_text = render_markdown(assumptions, rows, bench_ctx)
    csv_text = render_csv(rows)

    args.md_out.parent.mkdir(parents=True, exist_ok=True)
    args.csv_out.parent.mkdir(parents=True, exist_ok=True)
    args.md_out.write_text(md_text, encoding="utf-8", newline="\n")
    args.csv_out.write_text(csv_text, encoding="utf-8", newline="\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
