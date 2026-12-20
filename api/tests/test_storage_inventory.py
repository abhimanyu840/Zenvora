"""Tests for Storage Inventory, Capacity, Paths & Access, Initiators, and Topology projection."""

from __future__ import annotations

import csv
import io
from datetime import UTC, datetime
from typing import Any
from uuid import uuid4

import psycopg
import pytest
from fastapi.testclient import TestClient

from app.auth import AuthContext, get_token_verifier, hash_bearer_token
from app.config import Settings
from app.main import create_app
from app.routers.storage_inventory import (
    InMemoryStorageInventoryStore,
    get_storage_inventory_store,
)
from app.routers.topology import PostgresTopologyStore, get_topology_store

TENANT_A = uuid4()
TENANT_B = uuid4()
ACTOR_A = uuid4()
ACTOR_B = uuid4()


class _FakeTokenVerifier:
    def __init__(self, tokens: dict[str, AuthContext]) -> None:
        self._tokens = {hash_bearer_token(k): v for k, v in tokens.items()}

    async def verify_token(self, token_hash: str) -> AuthContext | None:
        return self._tokens.get(token_hash)


def _build_client(
    store: InMemoryStorageInventoryStore | None = None,
) -> tuple[TestClient, InMemoryStorageInventoryStore]:
    app = create_app()
    store_inst = store or InMemoryStorageInventoryStore()
    verifier = _FakeTokenVerifier(
        {
            "viewer-a": AuthContext(tenant_id=TENANT_A, actor_id=ACTOR_A, role="viewer"),
            "viewer-b": AuthContext(tenant_id=TENANT_B, actor_id=ACTOR_B, role="viewer"),
        }
    )
    app.dependency_overrides[get_token_verifier] = lambda: verifier
    app.dependency_overrides[get_storage_inventory_store] = lambda: store_inst
    return TestClient(app), store_inst


def _seed_tenant_a(store: InMemoryStorageInventoryStore) -> dict[str, str]:
    now = datetime(2026, 12, 13, 12, 0, 0, tzinfo=UTC)
    site_id = str(uuid4())
    source_ok_id = str(uuid4())
    source_stale_id = str(uuid4())
    arr_id = str(uuid4())
    pool_ok_id = str(uuid4())
    pool_no_hist_id = str(uuid4())
    pool_unlim_id = str(uuid4())
    port_id = str(uuid4())
    ag_healthy_id = str(uuid4())
    ag_degraded_id = str(uuid4())
    ag_zero_id = str(uuid4())
    init_ok_id = str(uuid4())
    init_unlogged_id = str(uuid4())
    init_ungrouped_id = str(uuid4())
    vol_id = str(uuid4())
    map_id = str(uuid4())
    health_id = str(uuid4())
    event_id = str(uuid4())

    store.seed_site(
        TENANT_A,
        {"id": site_id, "name": "US-East DC1", "region": "us-east"},
    )
    store.seed_source(
        TENANT_A,
        {
            "id": source_ok_id,
            "site_id": site_id,
            "name": "vsp-mgr-01",
            "poll_state": "healthy",
            "last_poll_at": now,
        },
    )
    store.seed_source(
        TENANT_A,
        {
            "id": source_stale_id,
            "site_id": site_id,
            "name": "ontap-stale-01",
            "poll_state": "unreachable",
            "last_poll_at": now,
        },
    )
    store.seed_array(
        TENANT_A,
        {
            "id": arr_id,
            "site_id": site_id,
            "source_id": source_ok_id,
            "external_id": "vsp-5500-01",
            "name": "hitachi-vsp-01",
            "vendor": "hitachi",
            "model": "VSP 5500",
            "serial": "SN-5500-1",
            "firmware": "90-08-01",
            "owner": "storage-ops",
            "state": "healthy",
            "tags": {"env": "prod"},
            "last_seen": now,
        },
    )

    # Pool 1: deterministic growth -> ok forecast
    gib = 1024**3
    store.seed_pool(
        TENANT_A,
        {
            "id": pool_ok_id,
            "site_id": site_id,
            "array_id": arr_id,
            "external_id": "pool-01",
            "name": "Tier0-NVMe",
            "tier": "nvme",
            "pool_type": "dp",
            "raw_bytes": 1200 * gib,
            "usable_bytes": 1000 * gib,
            "used_bytes": 500 * gib,
            "free_bytes": 500 * gib,
            "virtual_alloc_bytes": 1200 * gib,
            "is_thin": True,
            "is_unlimited": False,
            "subscription_limit": 2.0,
            "daily_growth_bytes": 10 * gib,
            "state": "ok",
            "last_seen": now,
        },
    )
    # Pool 2: no growth -> insufficient_history
    store.seed_pool(
        TENANT_A,
        {
            "id": pool_no_hist_id,
            "site_id": site_id,
            "array_id": arr_id,
            "external_id": "pool-02",
            "name": "=cmd|'/C calc'!A0",
            "tier": "+1",
            "pool_type": "-2",
            "raw_bytes": 500 * gib,
            "usable_bytes": 400 * gib,
            "used_bytes": 100 * gib,
            "free_bytes": 300 * gib,
            "virtual_alloc_bytes": 200 * gib,
            "is_thin": False,
            "is_unlimited": False,
            "daily_growth_bytes": 0,
            "state": "@sum",
            "last_seen": now,
        },
    )
    # Pool 3: unlimited
    store.seed_pool(
        TENANT_A,
        {
            "id": pool_unlim_id,
            "site_id": site_id,
            "array_id": arr_id,
            "external_id": "pool-03",
            "name": "Archive-Unlimited",
            "tier": "sata",
            "pool_type": "thin",
            "raw_bytes": 2000 * gib,
            "usable_bytes": 1600 * gib,
            "used_bytes": 400 * gib,
            "free_bytes": 1200 * gib,
            "virtual_alloc_bytes": 800 * gib,
            "is_thin": True,
            "is_unlimited": True,
            "daily_growth_bytes": 5 * gib,
            "state": "ok",
            "last_seen": now,
        },
    )

    store.seed_port(
        TENANT_A,
        {
            "id": port_id,
            "site_id": site_id,
            "array_id": arr_id,
            "external_id": "CL1-A",
            "name": "CL1-A",
            "port_type": "fc",
            "speed_mbps": 32000,
            "wwpn": "50:06:0e:80:07:2a:00:01",
            "fabric": "Fabric-A",
            "state": "online",
            "last_seen": now,
        },
    )

    store.seed_access_group(
        TENANT_A,
        {
            "id": ag_healthy_id,
            "site_id": site_id,
            "array_id": arr_id,
            "external_id": "ag-ok",
            "name": "esxi-cluster-01",
            "vendor_kind": "host_group",
            "os_personality": "VMware",
            "configured_paths": 4,
            "active_paths": 4,
            "state": "ok",
            "last_seen": now,
        },
    )
    store.seed_access_group(
        TENANT_A,
        {
            "id": ag_degraded_id,
            "site_id": site_id,
            "array_id": arr_id,
            "external_id": "ag-deg",
            "name": "db-prod-01",
            "vendor_kind": "host_group",
            "os_personality": "Linux",
            "configured_paths": 4,
            "active_paths": 2,
            "state": "warning",
            "last_seen": now,
        },
    )
    store.seed_access_group(
        TENANT_A,
        {
            "id": ag_zero_id,
            "site_id": site_id,
            "array_id": arr_id,
            "external_id": "ag-zero",
            "name": "app-offline-01",
            "vendor_kind": "host_group",
            "os_personality": "Windows",
            "configured_paths": 2,
            "active_paths": 0,
            "state": "critical",
            "last_seen": now,
        },
    )

    store.seed_initiator(
        TENANT_A,
        {
            "id": init_ok_id,
            "site_id": site_id,
            "array_id": arr_id,
            "access_group_id": ag_healthy_id,
            "external_id": "init-1",
            "initiator_addr": "10:00:00:90:fa:00:01:01",
            "protocol": "fc",
            "logged_in": True,
            "login_port_id": port_id,
            "state": "ok",
            "last_seen": now,
        },
    )
    store.seed_initiator(
        TENANT_A,
        {
            "id": init_unlogged_id,
            "site_id": site_id,
            "array_id": arr_id,
            "access_group_id": ag_degraded_id,
            "external_id": "init-2",
            "initiator_addr": "iqn.1994-05.com.redhat:db-prod-01",
            "protocol": "iscsi",
            "logged_in": False,
            "login_port_id": None,
            "state": "warning",
            "last_seen": now,
        },
    )
    store.seed_initiator(
        TENANT_A,
        {
            "id": init_ungrouped_id,
            "site_id": site_id,
            "array_id": arr_id,
            "access_group_id": None,
            "external_id": "init-3",
            "initiator_addr": "nqn.2014-08.org.nvmexpress:uuid:orphan",
            "protocol": "nvmeof",
            "logged_in": False,
            "login_port_id": None,
            "state": "warning",
            "last_seen": now,
        },
    )

    store.seed_volume(
        TENANT_A,
        {
            "id": vol_id,
            "site_id": site_id,
            "array_id": arr_id,
            "pool_id": pool_ok_id,
            "external_id": "00:1A",
            "name": "ora-data-01",
            "size_bytes": 250 * gib,
            "is_thin": True,
            "state": "ok",
            "tags": {"app": "oracle"},
            "last_seen": now,
        },
    )
    store.seed_mapping(
        TENANT_A,
        {
            "id": map_id,
            "site_id": site_id,
            "array_id": arr_id,
            "access_group_id": ag_healthy_id,
            "volume_id": vol_id,
            "port_id": port_id,
            "lun_id": "0",
            "state": "active",
        },
    )
    store.seed_health_state(
        TENANT_A,
        {
            "id": health_id,
            "site_id": site_id,
            "array_id": arr_id,
            "entity_kind": "access_group",
            "entity_id": ag_zero_id,
            "rule_id": "STR-04",
            "severity": "critical",
            "state": "critical",
            "reason": "Zero active paths on access group",
            "evidence": {"active_paths": 0},
            "evaluated_at": now,
        },
    )
    store.seed_change_event(
        TENANT_A,
        {
            "id": event_id,
            "site_id": site_id,
            "array_id": arr_id,
            "entity_kind": "volume",
            "entity_id": vol_id,
            "change_type": "created",
            "diff_json": {"size_bytes": 250 * gib},
            "observed_at": now,
        },
    )

    return {
        "site_id": site_id,
        "array_id": arr_id,
        "pool_ok_id": pool_ok_id,
        "pool_no_hist_id": pool_no_hist_id,
        "pool_unlim_id": pool_unlim_id,
    }


def test_storage_inventory_rbac_and_unauthenticated() -> None:
    client, store = _build_client()
    ids = _seed_tenant_a(store)
    paths = [
        "/api/v1/storage/overview",
        "/api/v1/storage/arrays",
        f"/api/v1/storage/arrays/{ids['array_id']}",
        "/api/v1/storage/volumes",
        "/api/v1/storage/capacity",
        "/api/v1/storage/capacity/export",
        "/api/v1/storage/paths",
        "/api/v1/storage/initiators",
    ]
    for path in paths:
        unauth = client.get(path)
        assert unauth.status_code == 401, f"Expected 401 on {path}, got {unauth.status_code}"

        ok = client.get(path, headers={"Authorization": "Bearer viewer-a"})
        assert ok.status_code == 200, f"Expected 200 for viewer on {path}, got {ok.status_code}"


def test_storage_inventory_cross_tenant_isolation() -> None:
    client, store = _build_client()
    ids = _seed_tenant_a(store)
    hdr_b = {"Authorization": "Bearer viewer-b"}

    ov = client.get("/api/v1/storage/overview", headers=hdr_b)
    assert ov.status_code == 200
    assert ov.json()["totals"]["arrays"] == 0
    assert ov.json()["sites"] == []

    assert client.get("/api/v1/storage/arrays", headers=hdr_b).json() == []
    assert client.get("/api/v1/storage/volumes", headers=hdr_b).json() == []
    assert client.get("/api/v1/storage/capacity", headers=hdr_b).json() == []
    assert client.get("/api/v1/storage/paths", headers=hdr_b).json() == []
    assert client.get("/api/v1/storage/initiators", headers=hdr_b).json() == []

    detail = client.get(f"/api/v1/storage/arrays/{ids['array_id']}", headers=hdr_b)
    assert detail.status_code == 404


def test_storage_overview_and_array_detail() -> None:
    client, store = _build_client()
    ids = _seed_tenant_a(store)
    hdr_a = {"Authorization": "Bearer viewer-a"}

    ov = client.get("/api/v1/storage/overview", headers=hdr_a).json()
    assert ov["totals"]["arrays"] == 1
    assert ov["totals"]["pools"] == 3
    assert ov["totals"]["ports"] == 1
    assert ov["totals"]["access_groups"] == 3
    assert ov["totals"]["volumes"] == 1
    assert ov["totals"]["initiators"] == 3
    assert ov["health_counts"]["healthy"] == 1
    assert len(ov["stale_sources"]) == 1
    assert ov["stale_sources"][0]["poll_state"] == "unreachable"
    assert len(ov["sites"]) == 1
    assert ov["sites"][0]["stale_sources"] == 1

    detail = client.get(f"/api/v1/storage/arrays/{ids['array_id']}", headers=hdr_a).json()
    assert detail["array"]["name"] == "hitachi-vsp-01"
    assert detail["array"]["health_issue_count"] == 1
    assert len(detail["pools"]) == 3
    assert len(detail["ports"]) == 1
    assert len(detail["access_groups"]) == 3
    assert len(detail["volumes"]) == 1
    assert len(detail["health_states"]) == 1
    assert len(detail["change_events"]) == 1


def test_storage_capacity_and_deterministic_forecast() -> None:
    client, store = _build_client()
    ids = _seed_tenant_a(store)
    hdr_a = {"Authorization": "Bearer viewer-a"}

    items = client.get("/api/v1/storage/capacity", headers=hdr_a).json()
    by_id = {item["pool_id"]: item for item in items}

    ok_pool = by_id[ids["pool_ok_id"]]
    assert ok_pool["used_pct"] == 50.0
    assert ok_pool["subscription_ratio"] == 1.2
    # 80% of 1000 GiB = 800 GiB -> +300 GiB / 10 GiB/day = 30.0 days
    assert ok_pool["days_to_80_pct"] == 30.0
    # 95% of 1000 GiB = 950 GiB -> +450 GiB / 10 GiB/day = 45.0 days
    assert ok_pool["days_to_95_pct"] == 45.0
    assert ok_pool["forecast_status"] == "ok"

    no_hist = by_id[ids["pool_no_hist_id"]]
    assert no_hist["forecast_status"] == "insufficient_history"
    assert no_hist["days_to_80_pct"] is None
    assert no_hist["days_to_95_pct"] is None

    unlim = by_id[ids["pool_unlim_id"]]
    assert unlim["forecast_status"] == "unlimited"
    assert unlim["days_to_80_pct"] is None
    assert unlim["days_to_95_pct"] is None


def test_storage_capacity_csv_export_units_and_formula_neutralization() -> None:
    client, store = _build_client()
    ids = _seed_tenant_a(store)
    hdr_a = {"Authorization": "Bearer viewer-a"}

    # All-sites binary export
    resp_bin = client.get("/api/v1/storage/capacity/export?unit=binary", headers=hdr_a)
    assert resp_bin.status_code == 200
    assert resp_bin.headers["content-type"].startswith("text/csv")
    assert 'filename="storage-capacity-all-sites.csv"' in resp_bin.headers["content-disposition"]

    rows = list(csv.reader(io.StringIO(resp_bin.text)))
    assert "Usable (GiB)" in rows[0]
    pool_names = [r[2] for r in rows[1:]]
    assert "'=cmd|'/C calc'!A0" in pool_names
    tiers = [r[3] for r in rows[1:]]
    types = [r[4] for r in rows[1:]]
    states = [r[-1] for r in rows[1:]]
    assert "'+1" in tiers
    assert "'-2" in types
    assert "'@sum" in states

    # Site-scoped decimal export
    resp_dec = client.get(
        f"/api/v1/storage/capacity/export?site_id={ids['site_id']}&unit=decimal",
        headers=hdr_a,
    )
    assert resp_dec.status_code == 200
    assert 'filename="storage-capacity-US-East-DC1.csv"' in resp_dec.headers["content-disposition"]
    dec_rows = list(csv.reader(io.StringIO(resp_dec.text)))
    assert "Usable (GB)" in dec_rows[0]


def test_storage_paths_triage_and_initiators_filters() -> None:
    client, store = _build_client()
    _seed_tenant_a(store)
    hdr_a = {"Authorization": "Bearer viewer-a"}

    degraded = client.get("/api/v1/storage/paths?triage=degraded", headers=hdr_a).json()
    assert len(degraded) == 1
    assert degraded[0]["name"] == "db-prod-01"
    assert degraded[0]["triage_status"] == "degraded"
    assert len(degraded[0]["remediation_steps"]) > 0

    zero = client.get("/api/v1/storage/paths?triage=no_active_paths", headers=hdr_a).json()
    assert len(zero) == 1
    assert zero[0]["name"] == "app-offline-01"
    assert zero[0]["triage_status"] == "no_active_paths"

    unlinked = client.get("/api/v1/storage/paths?triage=unlinked", headers=hdr_a).json()
    assert len(unlinked) == 1
    assert unlinked[0]["name"] == "Ungrouped Initiators"
    assert unlinked[0]["triage_status"] == "unlinked"

    logged_in = client.get("/api/v1/storage/initiators?logged_in=true", headers=hdr_a).json()
    assert len(logged_in) == 1
    assert logged_in[0]["protocol"] == "fc"

    nvme = client.get("/api/v1/storage/initiators?protocol=nvmeof", headers=hdr_a).json()
    assert len(nvme) == 1
    assert nvme[0]["logged_in"] is False


def test_topology_projects_storage_entities_and_blast_radius(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    now = datetime(2026, 12, 13, 12, 0, 0, tzinfo=UTC)
    arr_id = str(uuid4())
    port_id = str(uuid4())
    rel_id = str(uuid4())
    site_id = str(uuid4())
    src_id = str(uuid4())

    class _StorageTopoCursor:
        def __init__(self) -> None:
            self._rows: list[tuple[Any, ...]] = []

        def __enter__(self) -> _StorageTopoCursor:
            return self

        def __exit__(self, *args: Any) -> None:
            return None

        def execute(self, sql: str, params: Any = None) -> None:
            norm = " ".join(sql.split())
            if "FROM storage_arrays" in norm and "WHERE id::text" in norm:
                self._rows = [(arr_id,)] if params and params[0] == arr_id else []
            elif "FROM storage_arrays" in norm:
                self._rows = [
                    (
                        arr_id,
                        "vsp-01",
                        "hitachi-vsp-01",
                        "warning",
                        now,
                        {"site_id": site_id, "source_id": src_id, "vendor": "hitachi"},
                        "storage-ops",
                        {"env": "prod"},
                    )
                ]
            elif "FROM storage_ports" in norm and "WHERE id::text" not in norm:
                self._rows = [
                    (
                        port_id,
                        "CL1-A",
                        "CL1-A",
                        "ok",
                        now,
                        {"site_id": site_id, "array_id": arr_id, "port_type": "fc"},
                        None,
                        {},
                    )
                ]
            elif "FROM storage_relationships" in norm and "SELECT from_id, to_id" in norm:
                self._rows = [(arr_id, port_id)]
            elif "FROM storage_relationships" in norm:
                self._rows = [(rel_id, arr_id, port_id, "has_port")]
            elif "FROM storage_pools" in norm:
                raise psycopg.errors.UndefinedTable("missing storage_pools")
            else:
                self._rows = []

        def fetchall(self) -> list[tuple[Any, ...]]:
            return list(self._rows)

        def fetchone(self) -> tuple[Any, ...] | None:
            return self._rows[0] if self._rows else None

    cursor = _StorageTopoCursor()

    class _FakeConn:
        def __enter__(self) -> _FakeConn:
            return self

        def __exit__(self, *args: Any) -> None:
            return None

        def cursor(self) -> _StorageTopoCursor:
            return cursor

    monkeypatch.setattr(
        "app.routers.topology.psycopg.Connection.connect",
        lambda _dsn: _FakeConn(),
    )

    cfg = Settings(
        pg_app_dsn="postgresql://unused",
        ch_host="127.0.0.1",
        ch_port=8123,
        ch_user="default",
        ch_password="",
        ch_db="zenvora",
        cors_origins=["http://localhost:5173"],
    )
    app = create_app(cfg)
    verifier = _FakeTokenVerifier(
        {"viewer-a": AuthContext(tenant_id=TENANT_A, actor_id=ACTOR_A, role="viewer")}
    )
    app.dependency_overrides[get_token_verifier] = lambda: verifier
    app.dependency_overrides[get_topology_store] = lambda: PostgresTopologyStore(
        "postgresql://unused"
    )
    client = TestClient(app)
    hdr = {"Authorization": "Bearer viewer-a"}

    topo = client.get("/api/v1/topology", headers=hdr).json()
    node_types = {n["id"]: n["entity_type"] for n in topo["nodes"]}
    assert node_types[arr_id] == "storage_array"
    assert node_types[port_id] == "storage_port"
    arr_node = next(n for n in topo["nodes"] if n["id"] == arr_id)
    assert arr_node["max_severity"] == "warning"
    assert len(topo["edges"]) == 1
    assert topo["edges"][0]["relationship_type"] == "has_port"
    assert topo["edges"][0]["source_system"] == "storage_collector"

    # include_storage=false excludes storage nodes
    topo_no_storage = client.get("/api/v1/topology?include_storage=false", headers=hdr).json()
    assert topo_no_storage["nodes"] == []
    assert topo_no_storage["edges"] == []

    # Blast radius falls back to storage_arrays and traverses storage_relationships
    br = client.get(f"/api/v1/topology/blast-radius?entity_id={arr_id}", headers=hdr)
    assert br.status_code == 200
    assert port_id in br.json()["downstream_ids"]
