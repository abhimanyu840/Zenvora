"""Unit and API tests for hybrid FinOps math and router (DIFF-07)."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.auth import AuthContext, get_current_tenant
from app.finops_math import (
    HOURS_PER_MONTH,
    MAX_FOCUS_CELL_BYTES,
    MAX_FOCUS_CSV_BYTES,
    MAX_FOCUS_CSV_COLS,
    MAX_FOCUS_CSV_ROWS,
    compute_onprem_estimate,
    compute_rightsizing_recommendations,
    nearest_rank_p95,
    parse_focus_csv,
)
from app.routers.finops import (
    _sanitize_export_row,
    get_finops_store,
)
from app.routers.finops import router as finops_router

TENANT_ID = UUID("11111111-1111-1111-1111-111111111111")

VALID_FOCUS_HEADER = (
    "BillingPeriodStart,BillingPeriodEnd,ServiceName,ResourceId,"
    "BilledCost,EffectiveCost,BillingCurrency,ConsumedQuantity,ConsumedUnit"
)


class FakeFinOpsStore:
    def __init__(self) -> None:
        self.rate_cards: dict[str, dict[str, Any]] = {}
        self.cost_records: dict[tuple[str, str], dict[str, Any]] = {}
        self.host_telemetry: list[dict[str, Any]] = []

    async def list_rate_cards(self, tenant_id: UUID) -> list[dict[str, Any]]:
        return [rc for rc in self.rate_cards.values() if rc["tenant_id"] == str(tenant_id)]

    async def create_rate_card(
        self,
        tenant_id: UUID,
        actor_id: str | None,
        payload: dict[str, Any],
    ) -> dict[str, Any]:
        rc_id = str(uuid4())
        now = datetime.now(UTC).isoformat()
        if payload.get("is_default"):
            for existing in self.rate_cards.values():
                if existing["tenant_id"] == str(tenant_id):
                    existing["is_default"] = False
        rc = {
            "id": rc_id,
            "tenant_id": str(tenant_id),
            "name": payload["name"],
            "currency": payload["currency"],
            "cpu_core_hour": float(payload["cpu_core_hour"]),
            "ram_gb_hour": float(payload["ram_gb_hour"]),
            "storage_tb_month": float(payload["storage_tb_month"]),
            "is_default": bool(payload.get("is_default", False)),
            "effective_from": (payload.get("effective_from") or datetime.now(UTC)).isoformat(),
            "effective_to": None,
            "created_by": actor_id,
            "created_at": now,
            "updated_at": now,
        }
        self.rate_cards[rc_id] = rc
        return rc

    async def delete_rate_card(self, tenant_id: UUID, rate_card_id: UUID) -> bool:
        rc = self.rate_cards.get(str(rate_card_id))
        if rc is None or rc["tenant_id"] != str(tenant_id):
            return False
        del self.rate_cards[str(rate_card_id)]
        return True

    async def get_active_rate_card(self, tenant_id: UUID) -> dict[str, Any] | None:
        cards = [rc for rc in self.rate_cards.values() if rc["tenant_id"] == str(tenant_id)]
        if not cards:
            return None
        cards.sort(key=lambda r: (r["is_default"], r["effective_from"]), reverse=True)
        return cards[0]

    async def import_cost_records(
        self,
        tenant_id: UUID,
        records: list[dict[str, Any]],
    ) -> dict[str, int]:
        imported = 0
        t_str = str(tenant_id)
        for rec in records:
            key = (t_str, rec["row_sha256"])
            if key in self.cost_records:
                continue
            self.cost_records[key] = {**rec, "tenant_id": t_str}
            imported += 1
        return {
            "imported": imported,
            "skipped_duplicates": len(records) - imported,
            "total_rows": len(records),
        }

    async def get_summary(self, tenant_id: UUID) -> dict[str, Any]:
        t_str = str(tenant_id)
        recs = [r for r in self.cost_records.values() if r["tenant_id"] == t_str]
        totals_by_currency: dict[str, dict[str, Any]] = {}
        by_service_map: dict[tuple[str, str], dict[str, Any]] = {}
        by_source_map: dict[tuple[str, str], dict[str, Any]] = {}

        for r in recs:
            cur = r["currency"]
            entry = totals_by_currency.setdefault(
                cur,
                {"billed_cost": 0.0, "effective_cost": 0.0, "record_count": 0},
            )
            entry["billed_cost"] = round(entry["billed_cost"] + r["billed_cost"], 4)
            entry["effective_cost"] = round(entry["effective_cost"] + r["effective_cost"], 4)
            entry["record_count"] += 1

            skey = (r["service_name"], cur)
            sentry = by_service_map.setdefault(
                skey,
                {
                    "service_name": r["service_name"],
                    "currency": cur,
                    "billed_cost": 0.0,
                    "effective_cost": 0.0,
                    "record_count": 0,
                },
            )
            sentry["billed_cost"] = round(sentry["billed_cost"] + r["billed_cost"], 4)
            sentry["effective_cost"] = round(sentry["effective_cost"] + r["effective_cost"], 4)
            sentry["record_count"] += 1

            srckey = (r["source"], cur)
            srcentry = by_source_map.setdefault(
                srckey,
                {
                    "source": r["source"],
                    "currency": cur,
                    "billed_cost": 0.0,
                    "effective_cost": 0.0,
                    "record_count": 0,
                },
            )
            srcentry["billed_cost"] = round(srcentry["billed_cost"] + r["billed_cost"], 4)
            srcentry["effective_cost"] = round(srcentry["effective_cost"] + r["effective_cost"], 4)
            srcentry["record_count"] += 1

        if len(totals_by_currency) == 1:
            only = next(iter(totals_by_currency.values()))
            total_billed: float | None = only["billed_cost"]
            total_effective: float | None = only["effective_cost"]
        elif len(totals_by_currency) == 0:
            total_billed = 0.0
            total_effective = 0.0
        else:
            total_billed = None
            total_effective = None

        return {
            "totals_by_currency": totals_by_currency,
            "total_billed_cost": total_billed,
            "total_effective_cost": total_effective,
            "by_service": list(by_service_map.values()),
            "by_source": list(by_source_map.values()),
            "record_count": len(recs),
            "has_rate_card": any(rc["tenant_id"] == t_str for rc in self.rate_cards.values()),
        }

    async def list_host_telemetry(
        self,
        tenant_id: UUID,
        lookback_days: int = 7,
    ) -> list[dict[str, Any]]:
        return list(self.host_telemetry)


def _make_client(
    role: str = "operator",
    store: FakeFinOpsStore | None = None,
) -> tuple[TestClient, FakeFinOpsStore]:
    app = FastAPI()
    app.include_router(finops_router)
    fake_store = store or FakeFinOpsStore()

    async def _auth_override() -> AuthContext:
        return AuthContext(tenant_id=TENANT_ID, role=role)

    app.dependency_overrides[get_current_tenant] = _auth_override
    app.dependency_overrides[get_finops_store] = lambda: fake_store
    return TestClient(app), fake_store


def test_parse_focus_csv_valid_and_deterministic_sha256() -> None:
    csv_text = "\n".join(
        [
            VALID_FOCUS_HEADER,
            "2026-01-01T00:00:00Z,2026-01-02T00:00:00Z,Compute,i-123,12.50,10.00,usd,24,hours",
        ]
    )
    rows_a = parse_focus_csv(csv_text)
    rows_b = parse_focus_csv(csv_text)
    assert len(rows_a) == 1
    assert rows_a[0]["currency"] == "USD"
    assert rows_a[0]["row_sha256"] == rows_b[0]["row_sha256"]
    assert len(rows_a[0]["row_sha256"]) == 64


def test_parse_focus_csv_bounds_and_invalid_values() -> None:
    with pytest.raises(ValueError, match="focus_csv_too_large"):
        parse_focus_csv("a" * (MAX_FOCUS_CSV_BYTES + 1))

    with pytest.raises(ValueError, match="focus_csv_missing_columns"):
        parse_focus_csv("ServiceName,BilledCost\nCompute,1.0\n")

    too_many_cols = ",".join(f"c{i}" for i in range(MAX_FOCUS_CSV_COLS + 1))
    with pytest.raises(ValueError, match="focus_csv_too_many_columns"):
        parse_focus_csv(too_many_cols + "\n")

    big_cell = "x" * (MAX_FOCUS_CELL_BYTES + 1)
    with pytest.raises(ValueError, match="focus_csv_cell_too_large"):
        parse_focus_csv(
            f"{VALID_FOCUS_HEADER}\n"
            f"2026-01-01T00:00:00Z,2026-01-02T00:00:00Z,{big_cell},i-1,1,1,USD,1,h\n"
        )

    for bad_cost in ("-1.0", "NaN", "Inf", "not_a_number"):
        with pytest.raises(ValueError, match="focus_csv_invalid_cost"):
            parse_focus_csv(
                f"{VALID_FOCUS_HEADER}\n"
                f"2026-01-01T00:00:00Z,2026-01-02T00:00:00Z,Compute,i-1,{bad_cost},1.0,USD,1,h\n"
            )

    with pytest.raises(ValueError, match="focus_csv_invalid_timestamp"):
        parse_focus_csv(
            f"{VALID_FOCUS_HEADER}\n"
            "bad-ts,2026-01-02T00:00:00Z,Compute,i-1,1.0,1.0,USD,1,h\n"
        )

    many_rows = [VALID_FOCUS_HEADER] + [
        f"2026-01-01T00:00:00Z,2026-01-02T00:00:00Z,Compute,i-{i},1.0,1.0,USD,1,h"
        for i in range(MAX_FOCUS_CSV_ROWS + 1)
    ]
    with pytest.raises(ValueError, match="focus_csv_too_many_rows"):
        parse_focus_csv("\n".join(many_rows))


def test_compute_onprem_estimate_and_nearest_rank_p95() -> None:
    rate_card = {
        "currency": "USD",
        "cpu_core_hour": 0.05,
        "ram_gb_hour": 0.01,
        "storage_tb_month": 50.0,
    }
    est = compute_onprem_estimate(rate_card, vcpus=4, ram_gb=16, storage_tb=2)
    expected_compute = round((4 * 0.05 + 16 * 0.01) * HOURS_PER_MONTH, 4)
    assert est["compute_monthly_cost"] == expected_compute
    assert est["storage_monthly_cost"] == 100.0
    assert est["total_monthly_cost"] == round(expected_compute + 100.0, 4)

    assert nearest_rank_p95([]) == 0.0
    assert nearest_rank_p95(list(range(1, 101))) == 95.0


def test_focus_import_dedup_mixed_currency_and_caps() -> None:
    client, _ = _make_client(role="operator")

    csv_body = "\n".join(
        [
            VALID_FOCUS_HEADER,
            "2026-01-01T00:00:00Z,2026-01-02T00:00:00Z,Compute,i-1,10.0,8.0,USD,24,hours",
            "2026-01-01T00:00:00Z,2026-01-02T00:00:00Z,Storage,vol-1,5.0,4.5,EUR,10,GB",
        ]
    )

    resp1 = client.post(
        "/api/v1/finops/focus-import",
        content=csv_body.encode("utf-8"),
        headers={"Content-Type": "text/csv"},
    )
    assert resp1.status_code == 201
    assert resp1.json() == {"imported": 2, "skipped_duplicates": 0, "total_rows": 2}

    # Re-importing the same CSV skips duplicates.
    resp2 = client.post(
        "/api/v1/finops/focus-import",
        content=csv_body.encode("utf-8"),
        headers={"Content-Type": "text/csv; charset=utf-8"},
    )
    assert resp2.status_code == 201
    assert resp2.json() == {"imported": 0, "skipped_duplicates": 2, "total_rows": 2}

    # Mixed currencies yield None scalar totals and populated totals_by_currency.
    summary = client.get("/api/v1/finops/summary")
    assert summary.status_code == 200
    body = summary.json()
    assert body["total_billed_cost"] is None
    assert body["total_effective_cost"] is None
    assert body["totals_by_currency"]["USD"]["billed_cost"] == 10.0
    assert body["totals_by_currency"]["EUR"]["billed_cost"] == 5.0
    assert body["record_count"] == 2

    # Non-CSV content type rejected with 415.
    bad_ct = client.post(
        "/api/v1/finops/focus-import",
        content=b"{}",
        headers={"Content-Type": "application/json"},
    )
    assert bad_ct.status_code == 415

    # Missing column -> 422.
    bad_schema = client.post(
        "/api/v1/finops/focus-import",
        content=b"ServiceName,BilledCost\nCompute,1.0\n",
        headers={"Content-Type": "text/csv"},
    )
    assert bad_schema.status_code == 422

    # Negative cost -> 422.
    bad_cost = client.post(
        "/api/v1/finops/focus-import",
        content=(
            f"{VALID_FOCUS_HEADER}\n"
            "2026-01-01T00:00:00Z,2026-01-02T00:00:00Z,Compute,i-2,-5.0,1.0,USD,1,h\n"
        ).encode(),
        headers={"Content-Type": "text/csv"},
    )
    assert bad_cost.status_code == 422

    # Streaming byte cap overflow -> 413.
    oversize = client.post(
        "/api/v1/finops/focus-import",
        content=b"a" * (MAX_FOCUS_CSV_BYTES + 1),
        headers={"Content-Type": "text/csv"},
    )
    assert oversize.status_code == 413


def test_rightsizing_thresholds_and_savings() -> None:
    now = datetime.now(UTC)
    start_48h = now - timedelta(hours=48)
    start_12h = now - timedelta(hours=12)

    rate_card = {
        "currency": "USD",
        "cpu_core_hour": 0.05,
        "ram_gb_hour": 0.01,
        "storage_tb_month": 50.0,
    }
    compute_monthly = compute_onprem_estimate(rate_card, vcpus=4, ram_gb=16, storage_tb=0.0)[
        "compute_monthly_cost"
    ]

    telemetry = [
        # < 24 samples -> insufficient_data
        {
            "host_id": "h-short-samples",
            "vcpus": 4,
            "ram_gb": 16,
            "cpu_samples": [2.0] * 10,
            "mem_samples": [5.0] * 10,
            "window_start": start_48h,
            "window_end": now,
        },
        # >= 24 samples but < 24h window -> insufficient_data
        {
            "host_id": "h-short-window",
            "vcpus": 4,
            "ram_gb": 16,
            "cpu_samples": [2.0] * 24,
            "mem_samples": [5.0] * 24,
            "window_start": start_12h,
            "window_end": now,
        },
        # idle -> 100% compute savings
        {
            "host_id": "h-idle",
            "vcpus": 4,
            "ram_gb": 16,
            "cpu_samples": [2.0] * 24,
            "mem_samples": [10.0] * 24,
            "window_start": start_48h,
            "window_end": now,
        },
        # rightsize_down -> 50% compute savings
        {
            "host_id": "h-rightsize",
            "vcpus": 4,
            "ram_gb": 16,
            "cpu_samples": [20.0] * 24,
            "mem_samples": [30.0] * 24,
            "window_start": start_48h,
            "window_end": now,
        },
        # healthy -> 0.0 savings
        {
            "host_id": "h-healthy",
            "vcpus": 4,
            "ram_gb": 16,
            "cpu_samples": [65.0] * 24,
            "mem_samples": [70.0] * 24,
            "window_start": start_48h,
            "window_end": now,
        },
    ]

    recs = compute_rightsizing_recommendations(telemetry, rate_card=rate_card)
    by_host = {r["host_id"]: r for r in recs}

    assert by_host["h-short-samples"]["status"] == "insufficient_data"
    assert by_host["h-short-samples"]["estimated_monthly_savings"] is None

    assert by_host["h-short-window"]["status"] == "insufficient_data"
    assert by_host["h-short-window"]["estimated_monthly_savings"] is None

    assert by_host["h-idle"]["status"] == "idle"
    assert by_host["h-idle"]["estimated_monthly_savings"] == round(compute_monthly * 1.0, 2)

    assert by_host["h-rightsize"]["status"] == "rightsize_down"
    assert by_host["h-rightsize"]["estimated_monthly_savings"] == round(compute_monthly * 0.5, 2)

    assert by_host["h-healthy"]["status"] == "healthy"
    assert by_host["h-healthy"]["estimated_monthly_savings"] == 0.0

    # Without rate card -> estimated_monthly_savings is None.
    no_rc = compute_rightsizing_recommendations(telemetry, rate_card=None)
    assert all(r["estimated_monthly_savings"] is None for r in no_rc)


def test_rate_card_crud_and_rightsizing_endpoint() -> None:
    client, store = _make_client(role="operator")
    create_resp = client.post(
        "/api/v1/finops/rate-cards",
        json={
            "name": "On-Prem Standard",
            "currency": "usd",
            "cpu_core_hour": 0.05,
            "ram_gb_hour": 0.01,
            "storage_tb_month": 50.0,
            "is_default": True,
        },
    )
    assert create_resp.status_code == 201
    rc_id = create_resp.json()["id"]
    assert create_resp.json()["currency"] == "USD"

    list_resp = client.get("/api/v1/finops/rate-cards")
    assert list_resp.status_code == 200
    assert len(list_resp.json()["items"]) == 1

    # No telemetry -> insufficient_data status
    rs_empty = client.get("/api/v1/finops/rightsizing")
    assert rs_empty.status_code == 200
    assert rs_empty.json()["status"] == "insufficient_data"
    assert rs_empty.json()["recommendations"] == []

    now = datetime.now(UTC)
    store.host_telemetry = [
        {
            "host_id": "srv-01",
            "vcpus": 4,
            "ram_gb": 16,
            "cpu_samples": [3.0] * 24,
            "mem_samples": [10.0] * 24,
            "window_start": now - timedelta(hours=48),
            "window_end": now,
        }
    ]
    rs_ok = client.get("/api/v1/finops/rightsizing")
    assert rs_ok.status_code == 200
    assert rs_ok.json()["status"] == "ok"
    assert rs_ok.json()["recommendations"][0]["status"] == "idle"

    del_resp = client.delete(f"/api/v1/finops/rate-cards/{rc_id}")
    assert del_resp.status_code == 200
    assert del_resp.json()["deleted"] is True

    del_missing = client.delete(f"/api/v1/finops/rate-cards/{uuid4()}")
    assert del_missing.status_code == 404


def test_rbac_viewer_forbidden_on_mutations_and_csv_sanitization() -> None:
    viewer_client, _ = _make_client(role="viewer")

    assert viewer_client.get("/api/v1/finops/rate-cards").status_code == 200
    assert viewer_client.get("/api/v1/finops/summary").status_code == 200
    assert viewer_client.get("/api/v1/finops/rightsizing").status_code == 200

    assert (
        viewer_client.post(
            "/api/v1/finops/rate-cards",
            json={
                "name": "Denied",
                "cpu_core_hour": 0.05,
                "ram_gb_hour": 0.01,
                "storage_tb_month": 50.0,
            },
        ).status_code
        == 403
    )
    assert (
        viewer_client.post(
            "/api/v1/finops/focus-import",
            content=f"{VALID_FOCUS_HEADER}\n".encode(),
            headers={"Content-Type": "text/csv"},
        ).status_code
        == 403
    )

    assert _sanitize_export_row(["=SUM(A1)", "safe"]) == ["'=SUM(A1)", "safe"]
