"""Pure-Python hybrid FinOps math: bounded FOCUS 1.0 CSV parser, on-prem cost estimator,
and ClickHouse metrics_1h rightsizing analyzer (DIFF-07).
"""

from __future__ import annotations

import csv
import hashlib
import io
import json
import math
from collections.abc import Mapping, Sequence
from datetime import UTC, datetime
from typing import Any

MAX_FOCUS_CSV_BYTES: int = 2 * 1024 * 1024  # 2 MiB hard cap
MAX_FOCUS_CSV_ROWS: int = 10_000
MAX_FOCUS_CSV_COLS: int = 64
MAX_FOCUS_CELL_BYTES: int = 1024

MIN_UTILIZATION_SAMPLES: int = 24
MIN_WINDOW_HOURS: float = 24.0
LOOKBACK_DAYS: int = 7
HOURS_PER_MONTH: float = 730.0

REQUIRED_FOCUS_COLUMNS: tuple[str, ...] = (
    "BillingPeriodStart",
    "BillingPeriodEnd",
    "ServiceName",
    "BilledCost",
    "EffectiveCost",
    "BillingCurrency",
)


def _parse_iso_timestamp(raw: str) -> str:
    text = raw.strip()
    if not text:
        raise ValueError("focus_csv_invalid_timestamp")
    normalized = text[:-1] + "+00:00" if text.endswith("Z") else text
    try:
        dt = datetime.fromisoformat(normalized)
    except ValueError as exc:
        raise ValueError("focus_csv_invalid_timestamp") from exc
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=UTC)
    else:
        dt = dt.astimezone(UTC)
    return dt.isoformat()


def _parse_non_negative_float(raw: str, *, allow_empty: bool = False) -> float:
    text = raw.strip()
    if not text:
        if allow_empty:
            return 0.0
        raise ValueError("focus_csv_invalid_cost")
    try:
        value = float(text)
    except ValueError as exc:
        raise ValueError("focus_csv_invalid_cost") from exc
    if not math.isfinite(value) or value < 0.0:
        raise ValueError("focus_csv_invalid_cost")
    return value


def _to_utc_datetime(value: datetime | str | None) -> datetime | None:
    if value is None:
        return None
    if isinstance(value, datetime):
        return value.replace(tzinfo=UTC) if value.tzinfo is None else value.astimezone(UTC)
    if isinstance(value, str):
        text = value.strip()
        if not text:
            return None
        normalized = text[:-1] + "+00:00" if text.endswith("Z") else text
        try:
            dt = datetime.fromisoformat(normalized)
        except ValueError:
            return None
        return dt.replace(tzinfo=UTC) if dt.tzinfo is None else dt.astimezone(UTC)
    return None


def _finite_samples(values: Sequence[Any]) -> list[float]:
    result: list[float] = []
    for item in values:
        if isinstance(item, bool):
            continue
        if isinstance(item, (int, float)):
            fval = float(item)
            if math.isfinite(fval):
                result.append(fval)
    return result


def compute_focus_row_sha256(
    *,
    period_start: str,
    period_end: str,
    service_name: str,
    resource_id: str,
    currency: str,
    billed_cost: float,
    effective_cost: float,
    usage_quantity: float,
    usage_unit: str,
) -> str:
    """Compute deterministic SHA-256 digest over a normalized FOCUS cost tuple."""
    payload = json.dumps(
        [
            period_start,
            period_end,
            service_name,
            resource_id,
            currency,
            round(billed_cost, 10),
            round(effective_cost, 10),
            round(usage_quantity, 10),
            usage_unit,
        ],
        separators=(",", ":"),
        ensure_ascii=True,
    )
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()


def parse_focus_csv(raw_csv: str) -> list[dict[str, Any]]:
    """Parse and validate a FOCUS 1.0 CSV payload with strict resource bounds."""
    if len(raw_csv.encode("utf-8")) > MAX_FOCUS_CSV_BYTES:
        raise ValueError("focus_csv_too_large")

    reader = csv.reader(io.StringIO(raw_csv))
    header = next(reader, None)
    if not header:
        raise ValueError("focus_csv_missing_columns")

    if len(header) > MAX_FOCUS_CSV_COLS:
        raise ValueError("focus_csv_too_many_columns")

    cleaned_header: list[str] = []
    for col in header:
        if len(col.encode("utf-8")) > MAX_FOCUS_CELL_BYTES:
            raise ValueError("focus_csv_cell_too_large")
        cleaned_header.append(col.strip())

    # Handle UTF-8 BOM on the first column header if present.
    if cleaned_header and cleaned_header[0].startswith("\ufeff"):
        cleaned_header[0] = cleaned_header[0].lstrip("\ufeff")

    header_index = {name: idx for idx, name in enumerate(cleaned_header) if name}
    missing = [col for col in REQUIRED_FOCUS_COLUMNS if col not in header_index]
    if missing:
        raise ValueError("focus_csv_missing_columns")

    records: list[dict[str, Any]] = []
    for row in reader:
        if not row or all(not cell.strip() for cell in row):
            continue

        if len(records) >= MAX_FOCUS_CSV_ROWS:
            raise ValueError("focus_csv_too_many_rows")

        if len(row) > MAX_FOCUS_CSV_COLS:
            raise ValueError("focus_csv_too_many_columns")

        for cell in row:
            if len(cell.encode("utf-8")) > MAX_FOCUS_CELL_BYTES:
                raise ValueError("focus_csv_cell_too_large")

        def _get(col_name: str, _row: list[str] = row) -> str:
            idx = header_index.get(col_name)
            if idx is None or idx >= len(_row):
                return ""
            return _row[idx].strip()

        period_start = _parse_iso_timestamp(_get("BillingPeriodStart"))
        period_end = _parse_iso_timestamp(_get("BillingPeriodEnd"))
        service_name = _get("ServiceName")
        resource_id = _get("ResourceId")
        currency = _get("BillingCurrency").upper()
        if len(currency) != 3 or not currency.isalpha():
            raise ValueError("focus_csv_invalid_currency")

        billed_cost = _parse_non_negative_float(_get("BilledCost"))
        effective_cost = _parse_non_negative_float(_get("EffectiveCost"))

        usage_raw = _get("ConsumedQuantity") or _get("UsageQuantity")
        usage_quantity = _parse_non_negative_float(usage_raw, allow_empty=True)
        usage_unit = _get("ConsumedUnit") or _get("UsageUnit")

        row_sha256 = compute_focus_row_sha256(
            period_start=period_start,
            period_end=period_end,
            service_name=service_name,
            resource_id=resource_id,
            currency=currency,
            billed_cost=billed_cost,
            effective_cost=effective_cost,
            usage_quantity=usage_quantity,
            usage_unit=usage_unit,
        )

        records.append(
            {
                "source": "focus_csv",
                "row_sha256": row_sha256,
                "billing_period_start": period_start,
                "billing_period_end": period_end,
                "service_name": service_name,
                "resource_id": resource_id,
                "currency": currency,
                "billed_cost": billed_cost,
                "effective_cost": effective_cost,
                "usage_quantity": usage_quantity,
                "usage_unit": usage_unit,
                "metadata": {},
            }
        )

    return records


def compute_onprem_estimate(
    rate_card: Mapping[str, Any],
    vcpus: float,
    ram_gb: float,
    storage_tb: float = 0.0,
) -> dict[str, Any]:
    """Compute monthly on-prem compute and storage cost estimates from a rate card."""
    cpu_rate = float(rate_card.get("cpu_core_hour", 0.0))
    ram_rate = float(rate_card.get("ram_gb_hour", 0.0))
    storage_rate = float(rate_card.get("storage_tb_month", 0.0))
    currency = str(rate_card.get("currency", "USD")).upper()

    compute_cost = (
        float(vcpus) * cpu_rate * HOURS_PER_MONTH
        + float(ram_gb) * ram_rate * HOURS_PER_MONTH
    )
    storage_cost = float(storage_tb) * storage_rate
    total_cost = compute_cost + storage_cost

    return {
        "currency": currency,
        "compute_monthly_cost": round(compute_cost, 4),
        "storage_monthly_cost": round(storage_cost, 4),
        "total_monthly_cost": round(total_cost, 4),
    }


def nearest_rank_p95(values: list[float]) -> float:
    """Return the nearest-rank 95th percentile of finite values (0.0 if empty)."""
    cleaned = _finite_samples(values)
    if not cleaned:
        return 0.0
    cleaned.sort()
    rank = math.ceil(0.95 * len(cleaned))
    idx = max(0, min(len(cleaned) - 1, rank - 1))
    return cleaned[idx]


def compute_rightsizing_recommendations(
    hosts_telemetry: Sequence[Mapping[str, Any]],
    rate_card: Mapping[str, Any] | None = None,
) -> list[dict[str, Any]]:
    """Analyze per-host ClickHouse metrics_1h telemetry and emit rightsizing recommendations.

    Enforces MIN_UTILIZATION_SAMPLES (24) AND MIN_WINDOW_HOURS (24.0) before classifying.
    Savings formula (only when rate_card is provided, else None):
      - idle (p95_cpu < 5% and p95_mem < 15%): 100% of monthly compute cost
      - rightsize_down (p95_cpu < 25% and p95_mem < 40%): 50% of monthly compute cost
      - healthy: 0.0
    """
    expected_samples = LOOKBACK_DAYS * 24
    recommendations: list[dict[str, Any]] = []

    for host in hosts_telemetry:
        host_id = str(host.get("host_id", ""))
        vcpus = float(host.get("vcpus", 0.0) or 0.0)
        ram_gb = float(host.get("ram_gb", 0.0) or 0.0)
        cpu_samples = _finite_samples(host.get("cpu_samples") or [])
        mem_samples = _finite_samples(host.get("mem_samples") or [])
        sample_count = min(len(cpu_samples), len(mem_samples))

        window_start_dt = _to_utc_datetime(host.get("window_start"))
        window_end_dt = _to_utc_datetime(host.get("window_end"))
        if window_start_dt is not None and window_end_dt is not None:
            window_hours = max(0.0, (window_end_dt - window_start_dt).total_seconds() / 3600.0)
        else:
            window_hours = 0.0

        coverage_pct = round(min(100.0, (sample_count / expected_samples) * 100.0), 2)
        window_start_iso = window_start_dt.isoformat() if window_start_dt is not None else None
        window_end_iso = window_end_dt.isoformat() if window_end_dt is not None else None

        if sample_count < MIN_UTILIZATION_SAMPLES or window_hours < MIN_WINDOW_HOURS:
            recommendations.append(
                {
                    "host_id": host_id,
                    "status": "insufficient_data",
                    "recommendation": "collect_more_data",
                    "p95_cpu_pct": None,
                    "p95_mem_pct": None,
                    "sample_count": sample_count,
                    "window_start": window_start_iso,
                    "window_end": window_end_iso,
                    "window_hours": round(window_hours, 2),
                    "coverage_pct": coverage_pct,
                    "currency": (
                        str(rate_card.get("currency", "USD")).upper() if rate_card else None
                    ),
                    "estimated_monthly_savings": None,
                }
            )
            continue

        p95_cpu = nearest_rank_p95(cpu_samples)
        p95_mem = nearest_rank_p95(mem_samples)

        if p95_cpu < 5.0 and p95_mem < 15.0:
            status_val = "idle"
            recommendation = "decommission_or_park"
            savings_factor = 1.0
        elif p95_cpu < 25.0 and p95_mem < 40.0:
            status_val = "rightsize_down"
            recommendation = "rightsize_down"
            savings_factor = 0.5
        else:
            status_val = "healthy"
            recommendation = "keep"
            savings_factor = 0.0

        estimated_savings: float | None = None
        currency: str | None = None
        if rate_card is not None:
            estimate = compute_onprem_estimate(
                rate_card,
                vcpus=vcpus,
                ram_gb=ram_gb,
                storage_tb=0.0,
            )
            currency = estimate["currency"]
            estimated_savings = round(estimate["compute_monthly_cost"] * savings_factor, 2)

        recommendations.append(
            {
                "host_id": host_id,
                "status": status_val,
                "recommendation": recommendation,
                "p95_cpu_pct": round(p95_cpu, 2),
                "p95_mem_pct": round(p95_mem, 2),
                "sample_count": sample_count,
                "window_start": window_start_iso,
                "window_end": window_end_iso,
                "window_hours": round(window_hours, 2),
                "coverage_pct": coverage_pct,
                "currency": currency,
                "estimated_monthly_savings": estimated_savings,
            }
        )

    return recommendations
