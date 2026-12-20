"""Read-only Control-Plane API for Storage Inventory, Capacity, Paths & Access, and Initiators."""

from __future__ import annotations

import asyncio
import csv
import io
import json
import re
from datetime import UTC, datetime
from typing import Any, Literal, Protocol
from uuid import UUID

import psycopg
from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from pydantic import BaseModel, Field

from app.auth import AuthContext
from app.config import Settings, get_settings
from app.rbac import require_permission

router = APIRouter(prefix="/api/v1/storage", tags=["storage-inventory"])

_CSV_FORMULA_PREFIXES = ("=", "+", "-", "@", "\t", "\r")
_GIB = float(1024**3)
_GB = float(1000**3)


def _ensure_utc(dt: datetime | None) -> datetime | None:
    if dt is None:
        return None
    return dt.replace(tzinfo=UTC) if dt.tzinfo is None else dt.astimezone(UTC)


def _parse_json_dict(raw: Any) -> dict[str, Any]:
    if isinstance(raw, dict):
        return raw
    if isinstance(raw, str):
        try:
            loaded = json.loads(raw)
            return loaded if isinstance(loaded, dict) else {}
        except ValueError:
            return {}
    return {}


def _csv_safe_cell(value: Any) -> str:
    if value is None:
        return ""
    text = str(value)
    if text and text[0] in _CSV_FORMULA_PREFIXES:
        return f"'{text}"
    return text


def _sanitize_filename_slug(raw: str) -> str:
    cleaned = re.sub(r"[^A-Za-z0-9._-]+", "-", raw.strip()).strip("-")
    return cleaned or "site"


def _compute_capacity_metrics(
    usable_bytes: int | None,
    used_bytes: int | None,
    virtual_alloc_bytes: int | None,
    is_unlimited: bool,
    daily_growth_bytes: float | None,
) -> tuple[float | None, float | None, float | None, float | None, str]:
    used_pct: float | None = None
    if usable_bytes is not None and usable_bytes > 0 and used_bytes is not None:
        used_pct = round((used_bytes / usable_bytes) * 100.0, 2)

    subscription_ratio: float | None = None
    if usable_bytes is not None and usable_bytes > 0 and virtual_alloc_bytes is not None:
        subscription_ratio = round(virtual_alloc_bytes / usable_bytes, 4)

    if is_unlimited:
        return used_pct, subscription_ratio, None, None, "unlimited"

    if (
        usable_bytes is None
        or usable_bytes <= 0
        or used_bytes is None
        or daily_growth_bytes is None
        or daily_growth_bytes <= 0
    ):
        return used_pct, subscription_ratio, None, None, "insufficient_history"

    target_80 = 0.80 * usable_bytes
    target_95 = 0.95 * usable_bytes
    days_to_80 = (
        0.0
        if used_bytes >= target_80
        else round((target_80 - used_bytes) / daily_growth_bytes, 1)
    )
    days_to_95 = (
        0.0
        if used_bytes >= target_95
        else round((target_95 - used_bytes) / daily_growth_bytes, 1)
    )
    forecast_status = "threshold_reached" if used_bytes >= target_95 else "ok"
    return used_pct, subscription_ratio, days_to_80, days_to_95, forecast_status


def _classify_array_health(state: str) -> str:
    norm = state.strip().lower()
    if norm in ("critical", "failed", "error", "offline", "down"):
        return "critical"
    if norm in ("warning", "degraded", "impaired"):
        return "degraded"
    if norm in ("ok", "healthy", "online", "normal", "active"):
        return "healthy"
    return "unknown"


def _compute_path_triage(
    configured_paths: int,
    active_paths: int,
    initiator_count: int,
    logged_in_initiator_count: int,
    *,
    ungrouped: bool = False,
) -> tuple[str, list[str]]:
    if ungrouped:
        return (
            "unlinked",
            [
                "Assign ungrouped initiator(s) to a host/access group on the array.",
                "Verify fabric zoning and host HBA/iSCSI login status.",
            ],
        )
    if active_paths == 0:
        return (
            "no_active_paths",
            [
                "Verify SAN switch zoning and target port link state on the array.",
                "Confirm host HBA/iSCSI/NVMe-oF initiators are logged into the fabric.",
                "Inspect host multipathing daemon (multipathd / MPIO) for offline paths.",
            ],
        )
    if active_paths < configured_paths:
        return (
            "degraded",
            [
                "Check redundant fabric path (Fabric A / Fabric B) link and SFP health.",
                "Confirm all configured initiators are logged in across both controllers.",
            ],
        )
    if initiator_count == 0 or logged_in_initiator_count < initiator_count:
        return (
            "unlinked",
            [
                "Verify initiator WWPN/IQN/NQN registration matches host HBA configuration.",
                "Confirm host has completed fabric login (FLOGI/PLOGI) to array front-end ports.",
            ],
        )
    return ("healthy", [])


# --- Pydantic Response Models ---


class StorageSiteHealthSummary(BaseModel):
    site_id: str
    site_name: str
    region: str = ""
    array_count: int = 0
    healthy_arrays: int = 0
    degraded_arrays: int = 0
    critical_arrays: int = 0
    stale_sources: int = 0
    usable_bytes: int = 0
    used_bytes: int = 0


class StorageOverviewTotals(BaseModel):
    arrays: int = 0
    pools: int = 0
    ports: int = 0
    access_groups: int = 0
    volumes: int = 0
    initiators: int = 0
    raw_bytes: int = 0
    usable_bytes: int = 0
    used_bytes: int = 0
    free_bytes: int = 0
    virtual_alloc_bytes: int = 0


class StorageOverviewResponse(BaseModel):
    tenant_id: str
    sites: list[StorageSiteHealthSummary] = Field(default_factory=list)
    totals: StorageOverviewTotals = Field(default_factory=StorageOverviewTotals)
    health_counts: dict[str, int] = Field(default_factory=dict)
    stale_sources: list[dict[str, Any]] = Field(default_factory=list)
    last_poll_at: datetime | None = None


class StorageArraySummary(BaseModel):
    id: str
    site_id: str
    site_name: str = ""
    source_id: str
    external_id: str
    name: str
    vendor: str = ""
    model: str = ""
    serial: str = ""
    firmware: str = ""
    owner: str = ""
    state: str = "unknown"
    tags: dict[str, Any] = Field(default_factory=dict)
    pool_count: int = 0
    port_count: int = 0
    volume_count: int = 0
    usable_bytes: int = 0
    used_bytes: int = 0
    free_bytes: int = 0
    virtual_alloc_bytes: int = 0
    health_issue_count: int = 0
    last_seen: datetime | None = None


class StoragePoolSummary(BaseModel):
    id: str
    array_id: str
    site_id: str
    external_id: str
    name: str
    tier: str = ""
    pool_type: str = ""
    raw_bytes: int | None = None
    usable_bytes: int | None = None
    used_bytes: int | None = None
    free_bytes: int | None = None
    virtual_alloc_bytes: int | None = None
    is_thin: bool = False
    subscription_limit: float | None = None
    is_unlimited: bool = False
    state: str = "unknown"
    last_seen: datetime | None = None


class StoragePortSummary(BaseModel):
    id: str
    array_id: str
    site_id: str
    external_id: str
    name: str
    port_type: str = ""
    speed_mbps: int | None = None
    wwpn: str = ""
    iqn: str = ""
    fabric: str = ""
    state: str = "unknown"
    last_seen: datetime | None = None


class StorageAccessGroupSummary(BaseModel):
    id: str
    array_id: str
    site_id: str
    external_id: str
    name: str
    vendor_kind: str = ""
    os_personality: str = ""
    configured_paths: int = 0
    active_paths: int = 0
    state: str = "unknown"
    last_seen: datetime | None = None


class StorageVolumeSummary(BaseModel):
    id: str
    array_id: str
    array_name: str = ""
    site_id: str
    site_name: str = ""
    pool_id: str | None = None
    pool_name: str = ""
    external_id: str
    name: str
    size_bytes: int | None = None
    is_thin: bool = False
    state: str = "unknown"
    tags: dict[str, Any] = Field(default_factory=dict)
    last_seen: datetime | None = None


class StorageHealthStateItem(BaseModel):
    id: str
    array_id: str | None = None
    entity_kind: str
    entity_id: str
    rule_id: str
    severity: str
    state: str
    reason: str = ""
    evidence: dict[str, Any] = Field(default_factory=dict)
    evaluated_at: datetime | None = None


class StorageChangeEventItem(BaseModel):
    id: str
    array_id: str | None = None
    entity_kind: str
    entity_id: str
    change_type: str
    diff_json: dict[str, Any] = Field(default_factory=dict)
    observed_at: datetime | None = None


class StorageArrayDetailResponse(BaseModel):
    array: StorageArraySummary
    pools: list[StoragePoolSummary] = Field(default_factory=list)
    ports: list[StoragePortSummary] = Field(default_factory=list)
    access_groups: list[StorageAccessGroupSummary] = Field(default_factory=list)
    volumes: list[StorageVolumeSummary] = Field(default_factory=list)
    health_states: list[StorageHealthStateItem] = Field(default_factory=list)
    change_events: list[StorageChangeEventItem] = Field(default_factory=list)


class StoragePoolCapacityItem(BaseModel):
    pool_id: str
    array_id: str
    array_name: str = ""
    site_id: str
    site_name: str = ""
    name: str
    tier: str = ""
    pool_type: str = ""
    raw_bytes: int | None = None
    usable_bytes: int | None = None
    used_bytes: int | None = None
    free_bytes: int | None = None
    virtual_alloc_bytes: int | None = None
    is_thin: bool = False
    is_unlimited: bool = False
    subscription_limit: float | None = None
    used_pct: float | None = None
    subscription_ratio: float | None = None
    daily_growth_bytes: float | None = None
    days_to_80_pct: float | None = None
    days_to_95_pct: float | None = None
    forecast_status: str = "insufficient_history"
    state: str = "unknown"


class StoragePathAccessItem(BaseModel):
    access_group_id: str
    array_id: str
    array_name: str = ""
    site_id: str
    site_name: str = ""
    name: str
    vendor_kind: str = ""
    os_personality: str = ""
    configured_paths: int = 0
    active_paths: int = 0
    triage_status: str = "healthy"
    state: str = "unknown"
    mapped_volume_count: int = 0
    initiator_count: int = 0
    logged_in_initiator_count: int = 0
    sample_luns: list[dict[str, Any]] = Field(default_factory=list)
    initiators: list[dict[str, Any]] = Field(default_factory=list)
    remediation_steps: list[str] = Field(default_factory=list)


class StorageInitiatorItem(BaseModel):
    id: str
    array_id: str
    array_name: str = ""
    site_id: str
    site_name: str = ""
    access_group_id: str | None = None
    access_group_name: str = ""
    external_id: str
    initiator_addr: str = ""
    protocol: str = ""
    logged_in: bool = False
    login_port_id: str | None = None
    login_port_name: str = ""
    state: str = "unknown"
    last_seen: datetime | None = None


# --- Store Protocol ---


class StorageInventoryStore(Protocol):
    async def get_overview(
        self, tenant_id: UUID, site_id: str | None = None
    ) -> StorageOverviewResponse: ...

    async def list_arrays(
        self,
        tenant_id: UUID,
        site_id: str | None = None,
        vendor: str | None = None,
        state: str | None = None,
        q: str | None = None,
    ) -> list[StorageArraySummary]: ...

    async def get_array_detail(
        self, tenant_id: UUID, array_id: str
    ) -> StorageArrayDetailResponse | None: ...

    async def list_volumes(
        self,
        tenant_id: UUID,
        site_id: str | None = None,
        array_id: str | None = None,
        pool_id: str | None = None,
        state: str | None = None,
        q: str | None = None,
    ) -> list[StorageVolumeSummary]: ...

    async def list_capacity(
        self,
        tenant_id: UUID,
        site_id: str | None = None,
        array_id: str | None = None,
    ) -> list[StoragePoolCapacityItem]: ...

    async def list_paths(
        self,
        tenant_id: UUID,
        site_id: str | None = None,
        array_id: str | None = None,
        triage: str | None = None,
        q: str | None = None,
    ) -> list[StoragePathAccessItem]: ...

    async def list_initiators(
        self,
        tenant_id: UUID,
        site_id: str | None = None,
        array_id: str | None = None,
        logged_in: bool | None = None,
        protocol: str | None = None,
        q: str | None = None,
    ) -> list[StorageInitiatorItem]: ...


# --- In-Memory Store ---


class InMemoryStorageInventoryStore:
    """In-memory tenant-scoped store for Storage Inventory unit & integration tests."""

    def __init__(self) -> None:
        self.sites: dict[UUID, dict[str, dict[str, Any]]] = {}
        self.sources: dict[UUID, dict[str, dict[str, Any]]] = {}
        self.arrays: dict[UUID, dict[str, dict[str, Any]]] = {}
        self.pools: dict[UUID, dict[str, dict[str, Any]]] = {}
        self.ports: dict[UUID, dict[str, dict[str, Any]]] = {}
        self.access_groups: dict[UUID, dict[str, dict[str, Any]]] = {}
        self.initiators: dict[UUID, dict[str, dict[str, Any]]] = {}
        self.volumes: dict[UUID, dict[str, dict[str, Any]]] = {}
        self.mappings: dict[UUID, dict[str, dict[str, Any]]] = {}
        self.health_states: dict[UUID, dict[str, dict[str, Any]]] = {}
        self.change_events: dict[UUID, dict[str, dict[str, Any]]] = {}

    def seed_site(self, tenant_id: UUID, item: dict[str, Any]) -> None:
        self.sites.setdefault(tenant_id, {})[str(item["id"])] = dict(item)

    def seed_source(self, tenant_id: UUID, item: dict[str, Any]) -> None:
        self.sources.setdefault(tenant_id, {})[str(item["id"])] = dict(item)

    def seed_array(self, tenant_id: UUID, item: dict[str, Any]) -> None:
        self.arrays.setdefault(tenant_id, {})[str(item["id"])] = dict(item)

    def seed_pool(self, tenant_id: UUID, item: dict[str, Any]) -> None:
        self.pools.setdefault(tenant_id, {})[str(item["id"])] = dict(item)

    def seed_port(self, tenant_id: UUID, item: dict[str, Any]) -> None:
        self.ports.setdefault(tenant_id, {})[str(item["id"])] = dict(item)

    def seed_access_group(self, tenant_id: UUID, item: dict[str, Any]) -> None:
        self.access_groups.setdefault(tenant_id, {})[str(item["id"])] = dict(item)

    def seed_initiator(self, tenant_id: UUID, item: dict[str, Any]) -> None:
        self.initiators.setdefault(tenant_id, {})[str(item["id"])] = dict(item)

    def seed_volume(self, tenant_id: UUID, item: dict[str, Any]) -> None:
        self.volumes.setdefault(tenant_id, {})[str(item["id"])] = dict(item)

    def seed_mapping(self, tenant_id: UUID, item: dict[str, Any]) -> None:
        self.mappings.setdefault(tenant_id, {})[str(item["id"])] = dict(item)

    def seed_health_state(self, tenant_id: UUID, item: dict[str, Any]) -> None:
        self.health_states.setdefault(tenant_id, {})[str(item["id"])] = dict(item)

    def seed_change_event(self, tenant_id: UUID, item: dict[str, Any]) -> None:
        self.change_events.setdefault(tenant_id, {})[str(item["id"])] = dict(item)

    def _array_summary(
        self, tenant_id: UUID, arr: dict[str, Any]
    ) -> StorageArraySummary:
        aid = str(arr["id"])
        sid = str(arr["site_id"])
        site = self.sites.get(tenant_id, {}).get(sid, {})
        pools = [
            p
            for p in self.pools.get(tenant_id, {}).values()
            if str(p.get("array_id")) == aid
        ]
        ports = [
            p
            for p in self.ports.get(tenant_id, {}).values()
            if str(p.get("array_id")) == aid
        ]
        vols = [
            v
            for v in self.volumes.get(tenant_id, {}).values()
            if str(v.get("array_id")) == aid
        ]
        issues = [
            h
            for h in self.health_states.get(tenant_id, {}).values()
            if str(h.get("array_id")) == aid
            and str(h.get("state", "")).lower() in ("warning", "critical", "not_reporting")
        ]
        return StorageArraySummary(
            id=aid,
            site_id=sid,
            site_name=str(site.get("name", "")),
            source_id=str(arr.get("source_id", "")),
            external_id=str(arr.get("external_id", "")),
            name=str(arr.get("name", "")),
            vendor=str(arr.get("vendor", "")),
            model=str(arr.get("model", "")),
            serial=str(arr.get("serial", "")),
            firmware=str(arr.get("firmware", "")),
            owner=str(arr.get("owner", "")),
            state=str(arr.get("state", "unknown")),
            tags=dict(arr.get("tags") or {}),
            pool_count=len(pools),
            port_count=len(ports),
            volume_count=len(vols),
            usable_bytes=sum(int(p.get("usable_bytes") or 0) for p in pools),
            used_bytes=sum(int(p.get("used_bytes") or 0) for p in pools),
            free_bytes=sum(int(p.get("free_bytes") or 0) for p in pools),
            virtual_alloc_bytes=sum(
                int(p.get("virtual_alloc_bytes") or 0) for p in pools
            ),
            health_issue_count=len(issues),
            last_seen=_ensure_utc(arr.get("last_seen")),
        )

    async def get_overview(
        self, tenant_id: UUID, site_id: str | None = None
    ) -> StorageOverviewResponse:
        sites_map = self.sites.get(tenant_id, {})
        sources_list = list(self.sources.get(tenant_id, {}).values())
        arrays_list = list(self.arrays.get(tenant_id, {}).values())
        pools_list = list(self.pools.get(tenant_id, {}).values())
        ports_list = list(self.ports.get(tenant_id, {}).values())
        ag_list = list(self.access_groups.get(tenant_id, {}).values())
        vol_list = list(self.volumes.get(tenant_id, {}).values())
        init_list = list(self.initiators.get(tenant_id, {}).values())

        if site_id:
            sources_list = [s for s in sources_list if str(s.get("site_id")) == site_id]
            arrays_list = [a for a in arrays_list if str(a.get("site_id")) == site_id]
            pools_list = [p for p in pools_list if str(p.get("site_id")) == site_id]
            ports_list = [p for p in ports_list if str(p.get("site_id")) == site_id]
            ag_list = [g for g in ag_list if str(g.get("site_id")) == site_id]
            vol_list = [v for v in vol_list if str(v.get("site_id")) == site_id]
            init_list = [i for i in init_list if str(i.get("site_id")) == site_id]

        stale_sources: list[dict[str, Any]] = []
        last_poll_at: datetime | None = None
        for src in sources_list:
            poll_dt = _ensure_utc(src.get("last_poll_at"))
            if poll_dt is not None and (last_poll_at is None or poll_dt > last_poll_at):
                last_poll_at = poll_dt
            if str(src.get("poll_state", "")).lower() in (
                "degraded",
                "credential_error",
                "unreachable",
            ):
                sid = str(src.get("site_id", ""))
                stale_sources.append(
                    {
                        "id": str(src["id"]),
                        "name": str(src.get("name", "")),
                        "site_id": sid,
                        "site_name": str(sites_map.get(sid, {}).get("name", "")),
                        "poll_state": str(src.get("poll_state", "")),
                        "last_poll_at": poll_dt.isoformat() if poll_dt else None,
                    }
                )

        health_counts: dict[str, int] = {
            "healthy": 0,
            "degraded": 0,
            "critical": 0,
            "unknown": 0,
        }
        site_summaries: dict[str, StorageSiteHealthSummary] = {}
        for sid, sdata in sites_map.items():
            if site_id and sid != site_id:
                continue
            site_summaries[sid] = StorageSiteHealthSummary(
                site_id=sid,
                site_name=str(sdata.get("name", "")),
                region=str(sdata.get("region", "")),
            )

        for src in stale_sources:
            sid = src["site_id"]
            if sid in site_summaries:
                site_summaries[sid].stale_sources += 1

        for arr in arrays_list:
            bucket = _classify_array_health(str(arr.get("state", "unknown")))
            health_counts[bucket] = health_counts.get(bucket, 0) + 1
            sid = str(arr.get("site_id", ""))
            summary = site_summaries.setdefault(
                sid,
                StorageSiteHealthSummary(
                    site_id=sid,
                    site_name=str(sites_map.get(sid, {}).get("name", "")),
                    region=str(sites_map.get(sid, {}).get("region", "")),
                ),
            )
            summary.array_count += 1
            if bucket == "healthy":
                summary.healthy_arrays += 1
            elif bucket == "degraded":
                summary.degraded_arrays += 1
            elif bucket == "critical":
                summary.critical_arrays += 1

        for pool in pools_list:
            sid = str(pool.get("site_id", ""))
            if sid in site_summaries:
                site_summaries[sid].usable_bytes += int(pool.get("usable_bytes") or 0)
                site_summaries[sid].used_bytes += int(pool.get("used_bytes") or 0)

        totals = StorageOverviewTotals(
            arrays=len(arrays_list),
            pools=len(pools_list),
            ports=len(ports_list),
            access_groups=len(ag_list),
            volumes=len(vol_list),
            initiators=len(init_list),
            raw_bytes=sum(int(p.get("raw_bytes") or 0) for p in pools_list),
            usable_bytes=sum(int(p.get("usable_bytes") or 0) for p in pools_list),
            used_bytes=sum(int(p.get("used_bytes") or 0) for p in pools_list),
            free_bytes=sum(int(p.get("free_bytes") or 0) for p in pools_list),
            virtual_alloc_bytes=sum(
                int(p.get("virtual_alloc_bytes") or 0) for p in pools_list
            ),
        )
        return StorageOverviewResponse(
            tenant_id=str(tenant_id),
            sites=sorted(site_summaries.values(), key=lambda s: s.site_name.lower()),
            totals=totals,
            health_counts=health_counts,
            stale_sources=stale_sources,
            last_poll_at=last_poll_at,
        )

    async def list_arrays(
        self,
        tenant_id: UUID,
        site_id: str | None = None,
        vendor: str | None = None,
        state: str | None = None,
        q: str | None = None,
    ) -> list[StorageArraySummary]:
        results: list[StorageArraySummary] = []
        q_lower = q.strip().lower() if q else None
        for arr in self.arrays.get(tenant_id, {}).values():
            if site_id and str(arr.get("site_id")) != site_id:
                continue
            if vendor and str(arr.get("vendor", "")).lower() != vendor.strip().lower():
                continue
            if state and str(arr.get("state", "")).lower() != state.strip().lower():
                continue
            summary = self._array_summary(tenant_id, arr)
            if q_lower:
                haystack = " ".join(
                    [
                        summary.name,
                        summary.vendor,
                        summary.model,
                        summary.serial,
                        summary.site_name,
                    ]
                ).lower()
                if q_lower not in haystack:
                    continue
            results.append(summary)
        return sorted(results, key=lambda a: a.name.lower())

    async def get_array_detail(
        self, tenant_id: UUID, array_id: str
    ) -> StorageArrayDetailResponse | None:
        arr = self.arrays.get(tenant_id, {}).get(array_id)
        if arr is None:
            return None
        summary = self._array_summary(tenant_id, arr)
        pools_map = {
            str(p["id"]): p
            for p in self.pools.get(tenant_id, {}).values()
            if str(p.get("array_id")) == array_id
        }
        pools = [
            StoragePoolSummary(
                id=str(p["id"]),
                array_id=array_id,
                site_id=str(p.get("site_id", "")),
                external_id=str(p.get("external_id", "")),
                name=str(p.get("name", "")),
                tier=str(p.get("tier", "")),
                pool_type=str(p.get("pool_type", "")),
                raw_bytes=p.get("raw_bytes"),
                usable_bytes=p.get("usable_bytes"),
                used_bytes=p.get("used_bytes"),
                free_bytes=p.get("free_bytes"),
                virtual_alloc_bytes=p.get("virtual_alloc_bytes"),
                is_thin=bool(p.get("is_thin", False)),
                subscription_limit=p.get("subscription_limit"),
                is_unlimited=bool(p.get("is_unlimited", False)),
                state=str(p.get("state", "unknown")),
                last_seen=_ensure_utc(p.get("last_seen")),
            )
            for p in sorted(pools_map.values(), key=lambda x: str(x.get("name", "")).lower())
        ]
        ports = [
            StoragePortSummary(
                id=str(p["id"]),
                array_id=array_id,
                site_id=str(p.get("site_id", "")),
                external_id=str(p.get("external_id", "")),
                name=str(p.get("name", "")),
                port_type=str(p.get("port_type", "")),
                speed_mbps=p.get("speed_mbps"),
                wwpn=str(p.get("wwpn", "")),
                iqn=str(p.get("iqn", "")),
                fabric=str(p.get("fabric", "")),
                state=str(p.get("state", "unknown")),
                last_seen=_ensure_utc(p.get("last_seen")),
            )
            for p in self.ports.get(tenant_id, {}).values()
            if str(p.get("array_id")) == array_id
        ]
        access_groups = [
            StorageAccessGroupSummary(
                id=str(g["id"]),
                array_id=array_id,
                site_id=str(g.get("site_id", "")),
                external_id=str(g.get("external_id", "")),
                name=str(g.get("name", "")),
                vendor_kind=str(g.get("vendor_kind", "")),
                os_personality=str(g.get("os_personality", "")),
                configured_paths=int(g.get("configured_paths", 0)),
                active_paths=int(g.get("active_paths", 0)),
                state=str(g.get("state", "unknown")),
                last_seen=_ensure_utc(g.get("last_seen")),
            )
            for g in self.access_groups.get(tenant_id, {}).values()
            if str(g.get("array_id")) == array_id
        ]
        volumes = [
            StorageVolumeSummary(
                id=str(v["id"]),
                array_id=array_id,
                array_name=summary.name,
                site_id=str(v.get("site_id", "")),
                site_name=summary.site_name,
                pool_id=str(v["pool_id"]) if v.get("pool_id") else None,
                pool_name=str(pools_map.get(str(v.get("pool_id")), {}).get("name", "")),
                external_id=str(v.get("external_id", "")),
                name=str(v.get("name", "")),
                size_bytes=v.get("size_bytes"),
                is_thin=bool(v.get("is_thin", False)),
                state=str(v.get("state", "unknown")),
                tags=dict(v.get("tags") or {}),
                last_seen=_ensure_utc(v.get("last_seen")),
            )
            for v in self.volumes.get(tenant_id, {}).values()
            if str(v.get("array_id")) == array_id
        ]
        health_states = [
            StorageHealthStateItem(
                id=str(h["id"]),
                array_id=array_id,
                entity_kind=str(h.get("entity_kind", "")),
                entity_id=str(h.get("entity_id", "")),
                rule_id=str(h.get("rule_id", "")),
                severity=str(h.get("severity", "info")),
                state=str(h.get("state", "unknown")),
                reason=str(h.get("reason", "")),
                evidence=dict(h.get("evidence") or {}),
                evaluated_at=_ensure_utc(h.get("evaluated_at")),
            )
            for h in self.health_states.get(tenant_id, {}).values()
            if str(h.get("array_id")) == array_id
        ]
        change_events = [
            StorageChangeEventItem(
                id=str(e["id"]),
                array_id=array_id,
                entity_kind=str(e.get("entity_kind", "")),
                entity_id=str(e.get("entity_id", "")),
                change_type=str(e.get("change_type", "")),
                diff_json=dict(e.get("diff_json") or {}),
                observed_at=_ensure_utc(e.get("observed_at")),
            )
            for e in self.change_events.get(tenant_id, {}).values()
            if str(e.get("array_id")) == array_id
        ]
        return StorageArrayDetailResponse(
            array=summary,
            pools=pools,
            ports=ports,
            access_groups=access_groups,
            volumes=volumes,
            health_states=health_states,
            change_events=change_events,
        )

    async def list_volumes(
        self,
        tenant_id: UUID,
        site_id: str | None = None,
        array_id: str | None = None,
        pool_id: str | None = None,
        state: str | None = None,
        q: str | None = None,
    ) -> list[StorageVolumeSummary]:
        sites_map = self.sites.get(tenant_id, {})
        arrays_map = self.arrays.get(tenant_id, {})
        pools_map = self.pools.get(tenant_id, {})
        q_lower = q.strip().lower() if q else None
        out: list[StorageVolumeSummary] = []
        for v in self.volumes.get(tenant_id, {}).values():
            if site_id and str(v.get("site_id")) != site_id:
                continue
            if array_id and str(v.get("array_id")) != array_id:
                continue
            if pool_id and str(v.get("pool_id") or "") != pool_id:
                continue
            if state and str(v.get("state", "")).lower() != state.strip().lower():
                continue
            aid = str(v.get("array_id", ""))
            sid = str(v.get("site_id", ""))
            pid = str(v["pool_id"]) if v.get("pool_id") else None
            arr_name = str(arrays_map.get(aid, {}).get("name", ""))
            site_name = str(sites_map.get(sid, {}).get("name", ""))
            pool_name = str(pools_map.get(pid or "", {}).get("name", ""))
            if q_lower:
                hay = f"{v.get('name', '')} {v.get('external_id', '')} {arr_name}".lower()
                if q_lower not in hay:
                    continue
            out.append(
                StorageVolumeSummary(
                    id=str(v["id"]),
                    array_id=aid,
                    array_name=arr_name,
                    site_id=sid,
                    site_name=site_name,
                    pool_id=pid,
                    pool_name=pool_name,
                    external_id=str(v.get("external_id", "")),
                    name=str(v.get("name", "")),
                    size_bytes=v.get("size_bytes"),
                    is_thin=bool(v.get("is_thin", False)),
                    state=str(v.get("state", "unknown")),
                    tags=dict(v.get("tags") or {}),
                    last_seen=_ensure_utc(v.get("last_seen")),
                )
            )
        return sorted(out, key=lambda x: x.name.lower())

    async def list_capacity(
        self,
        tenant_id: UUID,
        site_id: str | None = None,
        array_id: str | None = None,
    ) -> list[StoragePoolCapacityItem]:
        sites_map = self.sites.get(tenant_id, {})
        arrays_map = self.arrays.get(tenant_id, {})
        items: list[StoragePoolCapacityItem] = []
        for p in self.pools.get(tenant_id, {}).values():
            if site_id and str(p.get("site_id")) != site_id:
                continue
            if array_id and str(p.get("array_id")) != array_id:
                continue
            aid = str(p.get("array_id", ""))
            sid = str(p.get("site_id", ""))
            raw_attrs = _parse_json_dict(p.get("raw_attrs"))
            raw_growth = p.get("daily_growth_bytes", raw_attrs.get("daily_growth_bytes"))
            daily_growth: float | None = None
            if raw_growth is not None:
                try:
                    daily_growth = float(raw_growth)
                except (TypeError, ValueError):
                    daily_growth = None

            usable = p.get("usable_bytes")
            used = p.get("used_bytes")
            virt = p.get("virtual_alloc_bytes")
            is_unlim = bool(p.get("is_unlimited", False))
            used_pct, sub_ratio, d80, d95, f_status = _compute_capacity_metrics(
                usable, used, virt, is_unlim, daily_growth
            )
            items.append(
                StoragePoolCapacityItem(
                    pool_id=str(p["id"]),
                    array_id=aid,
                    array_name=str(arrays_map.get(aid, {}).get("name", "")),
                    site_id=sid,
                    site_name=str(sites_map.get(sid, {}).get("name", "")),
                    name=str(p.get("name", "")),
                    tier=str(p.get("tier", "")),
                    pool_type=str(p.get("pool_type", "")),
                    raw_bytes=p.get("raw_bytes"),
                    usable_bytes=usable,
                    used_bytes=used,
                    free_bytes=p.get("free_bytes"),
                    virtual_alloc_bytes=virt,
                    is_thin=bool(p.get("is_thin", False)),
                    is_unlimited=is_unlim,
                    subscription_limit=p.get("subscription_limit"),
                    used_pct=used_pct,
                    subscription_ratio=sub_ratio,
                    daily_growth_bytes=daily_growth,
                    days_to_80_pct=d80,
                    days_to_95_pct=d95,
                    forecast_status=f_status,
                    state=str(p.get("state", "unknown")),
                )
            )
        return sorted(items, key=lambda x: (x.array_name.lower(), x.name.lower()))

    async def list_paths(
        self,
        tenant_id: UUID,
        site_id: str | None = None,
        array_id: str | None = None,
        triage: str | None = None,
        q: str | None = None,
    ) -> list[StoragePathAccessItem]:
        sites_map = self.sites.get(tenant_id, {})
        arrays_map = self.arrays.get(tenant_id, {})
        ports_map = self.ports.get(tenant_id, {})
        vols_map = self.volumes.get(tenant_id, {})
        inits_list = list(self.initiators.get(tenant_id, {}).values())
        maps_list = list(self.mappings.get(tenant_id, {}).values())

        q_lower = q.strip().lower() if q else None
        triage_norm = triage.strip().lower() if triage else None

        items: list[StoragePathAccessItem] = []
        for ag in self.access_groups.get(tenant_id, {}).values():
            ag_id = str(ag["id"])
            aid = str(ag.get("array_id", ""))
            sid = str(ag.get("site_id", ""))
            if site_id and sid != site_id:
                continue
            if array_id and aid != array_id:
                continue

            ag_inits = [i for i in inits_list if str(i.get("access_group_id") or "") == ag_id]
            logged_in_cnt = sum(1 for i in ag_inits if bool(i.get("logged_in", False)))
            configured = int(ag.get("configured_paths", 0))
            active = int(ag.get("active_paths", 0))

            triage_status, remediation = _compute_path_triage(
                configured, active, len(ag_inits), logged_in_cnt
            )
            if triage_norm and triage_status != triage_norm:
                continue

            ag_maps = [m for m in maps_list if str(m.get("access_group_id") or "") == ag_id]
            sample_luns = []
            for m in ag_maps[:5]:
                vid = str(m.get("volume_id") or "")
                vol = vols_map.get(vid, {})
                sample_luns.append(
                    {
                        "lun_id": str(m.get("lun_id", "")),
                        "volume_id": vid or None,
                        "volume_name": str(vol.get("name", "")),
                        "size_bytes": vol.get("size_bytes"),
                    }
                )
            init_dicts = [
                {
                    "id": str(i["id"]),
                    "initiator_addr": str(i.get("initiator_addr", "")),
                    "protocol": str(i.get("protocol", "")),
                    "logged_in": bool(i.get("logged_in", False)),
                    "login_port_id": str(i["login_port_id"]) if i.get("login_port_id") else None,
                    "login_port_name": str(
                        ports_map.get(str(i.get("login_port_id") or ""), {}).get("name", "")
                    ),
                    "state": str(i.get("state", "unknown")),
                }
                for i in ag_inits
            ]
            arr_name = str(arrays_map.get(aid, {}).get("name", ""))
            site_name = str(sites_map.get(sid, {}).get("name", ""))
            item = StoragePathAccessItem(
                access_group_id=ag_id,
                array_id=aid,
                array_name=arr_name,
                site_id=sid,
                site_name=site_name,
                name=str(ag.get("name", "")),
                vendor_kind=str(ag.get("vendor_kind", "")),
                os_personality=str(ag.get("os_personality", "")),
                configured_paths=configured,
                active_paths=active,
                triage_status=triage_status,
                state=str(ag.get("state", "unknown")),
                mapped_volume_count=len(ag_maps),
                initiator_count=len(ag_inits),
                logged_in_initiator_count=logged_in_cnt,
                sample_luns=sample_luns,
                initiators=init_dicts,
                remediation_steps=remediation,
            )
            if q_lower:
                hay = " ".join(
                    [item.name, item.array_name, item.os_personality]
                    + [i["initiator_addr"] for i in init_dicts]
                ).lower()
                if q_lower not in hay:
                    continue
            items.append(item)

        # Include ungrouped initiators grouped per array as unlinked triage items
        ungrouped_by_array: dict[str, list[dict[str, Any]]] = {}
        for init in inits_list:
            if init.get("access_group_id"):
                continue
            aid = str(init.get("array_id", ""))
            sid = str(init.get("site_id", ""))
            if site_id and sid != site_id:
                continue
            if array_id and aid != array_id:
                continue
            ungrouped_by_array.setdefault(aid, []).append(init)

        for aid, u_inits in ungrouped_by_array.items():
            triage_status, remediation = _compute_path_triage(
                0, 0, len(u_inits), sum(1 for i in u_inits if i.get("logged_in")), ungrouped=True
            )
            if triage_norm and triage_status != triage_norm:
                continue
            arr = arrays_map.get(aid, {})
            sid = str(arr.get("site_id", u_inits[0].get("site_id", "")))
            init_dicts = [
                {
                    "id": str(i["id"]),
                    "initiator_addr": str(i.get("initiator_addr", "")),
                    "protocol": str(i.get("protocol", "")),
                    "logged_in": bool(i.get("logged_in", False)),
                    "login_port_id": str(i["login_port_id"]) if i.get("login_port_id") else None,
                    "login_port_name": str(
                        ports_map.get(str(i.get("login_port_id") or ""), {}).get("name", "")
                    ),
                    "state": str(i.get("state", "unknown")),
                }
                for i in u_inits
            ]
            item = StoragePathAccessItem(
                access_group_id=f"ungrouped:{aid}",
                array_id=aid,
                array_name=str(arr.get("name", "")),
                site_id=sid,
                site_name=str(sites_map.get(sid, {}).get("name", "")),
                name="Ungrouped Initiators",
                vendor_kind="ungrouped",
                os_personality="",
                configured_paths=0,
                active_paths=0,
                triage_status=triage_status,
                state="warning",
                mapped_volume_count=0,
                initiator_count=len(u_inits),
                logged_in_initiator_count=sum(1 for i in u_inits if bool(i.get("logged_in"))),
                sample_luns=[],
                initiators=init_dicts,
                remediation_steps=remediation,
            )
            if q_lower:
                hay = " ".join(
                    [item.name, item.array_name] + [i["initiator_addr"] for i in init_dicts]
                ).lower()
                if q_lower not in hay:
                    continue
            items.append(item)

        return sorted(items, key=lambda x: (x.array_name.lower(), x.name.lower()))

    async def list_initiators(
        self,
        tenant_id: UUID,
        site_id: str | None = None,
        array_id: str | None = None,
        logged_in: bool | None = None,
        protocol: str | None = None,
        q: str | None = None,
    ) -> list[StorageInitiatorItem]:
        sites_map = self.sites.get(tenant_id, {})
        arrays_map = self.arrays.get(tenant_id, {})
        ag_map = self.access_groups.get(tenant_id, {})
        ports_map = self.ports.get(tenant_id, {})
        q_lower = q.strip().lower() if q else None
        proto_lower = protocol.strip().lower() if protocol else None

        out: list[StorageInitiatorItem] = []
        for init in self.initiators.get(tenant_id, {}).values():
            sid = str(init.get("site_id", ""))
            aid = str(init.get("array_id", ""))
            if site_id and sid != site_id:
                continue
            if array_id and aid != array_id:
                continue
            is_logged = bool(init.get("logged_in", False))
            if logged_in is not None and is_logged != logged_in:
                continue
            init_proto = str(init.get("protocol", ""))
            if proto_lower and init_proto.lower() != proto_lower:
                continue

            ag_id = str(init["access_group_id"]) if init.get("access_group_id") else None
            lp_id = str(init["login_port_id"]) if init.get("login_port_id") else None
            arr_name = str(arrays_map.get(aid, {}).get("name", ""))
            site_name = str(sites_map.get(sid, {}).get("name", ""))
            ag_name = str(ag_map.get(ag_id or "", {}).get("name", ""))
            lp_name = str(ports_map.get(lp_id or "", {}).get("name", ""))
            addr = str(init.get("initiator_addr", ""))
            if q_lower:
                hay = f"{addr} {init_proto} {arr_name} {ag_name} {lp_name}".lower()
                if q_lower not in hay:
                    continue
            out.append(
                StorageInitiatorItem(
                    id=str(init["id"]),
                    array_id=aid,
                    array_name=arr_name,
                    site_id=sid,
                    site_name=site_name,
                    access_group_id=ag_id,
                    access_group_name=ag_name,
                    external_id=str(init.get("external_id", "")),
                    initiator_addr=addr,
                    protocol=init_proto,
                    logged_in=is_logged,
                    login_port_id=lp_id,
                    login_port_name=lp_name,
                    state=str(init.get("state", "unknown")),
                    last_seen=_ensure_utc(init.get("last_seen")),
                )
            )
        return sorted(out, key=lambda x: x.initiator_addr.lower())


# --- Postgres Store ---


class PostgresStorageInventoryStore:
    """Postgres RLS-enforced read-only store for Storage Inventory endpoints."""

    def __init__(self, dsn: str) -> None:
        self._dsn = dsn

    def _connect_tenant(self, tenant_id: UUID) -> psycopg.Connection[Any]:
        conn = psycopg.connect(self._dsn)
        with conn.cursor() as cur:
            cur.execute(
                "SELECT set_config('app.tenant_id', %s, true)",
                (str(tenant_id),),
            )
        return conn

    def _get_overview_sync(
        self, tenant_id: UUID, site_id: str | None
    ) -> StorageOverviewResponse:
        try:
            with self._connect_tenant(tenant_id) as conn, conn.cursor() as cur:
                cur.execute("SELECT id, name, region FROM storage_sites ORDER BY name ASC")
                site_rows = cur.fetchall()

                site_filter_sql = "WHERE site_id::text = %s" if site_id else ""
                site_params: tuple[Any, ...] = (site_id,) if site_id else ()

                cur.execute(
                    f"""
                    SELECT id, site_id, name, poll_state, last_poll_at
                    FROM storage_sources
                    {site_filter_sql}
                    """,
                    site_params,
                )
                source_rows = cur.fetchall()

                cur.execute(
                    f"""
                    SELECT id, site_id, state
                    FROM storage_arrays
                    {site_filter_sql}
                    """,
                    site_params,
                )
                array_rows = cur.fetchall()

                cur.execute(
                    f"""
                    SELECT site_id, raw_bytes, usable_bytes, used_bytes,
                           free_bytes, virtual_alloc_bytes
                    FROM storage_pools
                    {site_filter_sql}
                    """,
                    site_params,
                )
                pool_rows = cur.fetchall()

                cur.execute(
                    f"SELECT COUNT(*) FROM storage_ports {site_filter_sql}",
                    site_params,
                )
                port_count = int((cur.fetchone() or (0,))[0] or 0)

                cur.execute(
                    f"SELECT COUNT(*) FROM storage_access_groups {site_filter_sql}",
                    site_params,
                )
                ag_count = int((cur.fetchone() or (0,))[0] or 0)

                cur.execute(
                    f"SELECT COUNT(*) FROM storage_volumes {site_filter_sql}",
                    site_params,
                )
                vol_count = int((cur.fetchone() or (0,))[0] or 0)

                cur.execute(
                    f"SELECT COUNT(*) FROM storage_initiators {site_filter_sql}",
                    site_params,
                )
                init_count = int((cur.fetchone() or (0,))[0] or 0)
        except psycopg.errors.UndefinedTable:
            return StorageOverviewResponse(
                tenant_id=str(tenant_id),
                health_counts={"healthy": 0, "degraded": 0, "critical": 0, "unknown": 0},
            )

        sites_map = {str(r[0]): (str(r[1]), str(r[2] or "")) for r in site_rows}
        site_summaries: dict[str, StorageSiteHealthSummary] = {}
        for sid, (sname, sregion) in sites_map.items():
            if site_id and sid != site_id:
                continue
            site_summaries[sid] = StorageSiteHealthSummary(
                site_id=sid, site_name=sname, region=sregion
            )

        stale_sources: list[dict[str, Any]] = []
        last_poll_at: datetime | None = None
        for r in source_rows:
            poll_dt = _ensure_utc(r[4])
            if poll_dt is not None and (last_poll_at is None or poll_dt > last_poll_at):
                last_poll_at = poll_dt
            pstate = str(r[3] or "").lower()
            if pstate in ("degraded", "credential_error", "unreachable"):
                sid = str(r[1])
                stale_sources.append(
                    {
                        "id": str(r[0]),
                        "name": str(r[2]),
                        "site_id": sid,
                        "site_name": sites_map.get(sid, ("", ""))[0],
                        "poll_state": pstate,
                        "last_poll_at": poll_dt.isoformat() if poll_dt else None,
                    }
                )
                if sid in site_summaries:
                    site_summaries[sid].stale_sources += 1

        health_counts: dict[str, int] = {
            "healthy": 0,
            "degraded": 0,
            "critical": 0,
            "unknown": 0,
        }
        for r in array_rows:
            sid = str(r[1])
            bucket = _classify_array_health(str(r[2] or "unknown"))
            health_counts[bucket] = health_counts.get(bucket, 0) + 1
            if sid in site_summaries:
                site_summaries[sid].array_count += 1
                if bucket == "healthy":
                    site_summaries[sid].healthy_arrays += 1
                elif bucket == "degraded":
                    site_summaries[sid].degraded_arrays += 1
                elif bucket == "critical":
                    site_summaries[sid].critical_arrays += 1

        raw_total = usable_total = used_total = free_total = virt_total = 0
        for r in pool_rows:
            sid = str(r[0])
            raw_b = int(r[1] or 0)
            usable_b = int(r[2] or 0)
            used_b = int(r[3] or 0)
            free_b = int(r[4] or 0)
            virt_b = int(r[5] or 0)
            raw_total += raw_b
            usable_total += usable_b
            used_total += used_b
            free_total += free_b
            virt_total += virt_b
            if sid in site_summaries:
                site_summaries[sid].usable_bytes += usable_b
                site_summaries[sid].used_bytes += used_b

        return StorageOverviewResponse(
            tenant_id=str(tenant_id),
            sites=list(site_summaries.values()),
            totals=StorageOverviewTotals(
                arrays=len(array_rows),
                pools=len(pool_rows),
                ports=port_count,
                access_groups=ag_count,
                volumes=vol_count,
                initiators=init_count,
                raw_bytes=raw_total,
                usable_bytes=usable_total,
                used_bytes=used_total,
                free_bytes=free_total,
                virtual_alloc_bytes=virt_total,
            ),
            health_counts=health_counts,
            stale_sources=stale_sources,
            last_poll_at=last_poll_at,
        )

    async def get_overview(
        self, tenant_id: UUID, site_id: str | None = None
    ) -> StorageOverviewResponse:
        return await asyncio.to_thread(self._get_overview_sync, tenant_id, site_id)

    def _list_arrays_sync(
        self,
        tenant_id: UUID,
        site_id: str | None,
        vendor: str | None,
        state: str | None,
        q: str | None,
    ) -> list[StorageArraySummary]:
        clauses: list[str] = []
        params: list[Any] = []
        if site_id:
            clauses.append("a.site_id::text = %s")
            params.append(site_id)
        if vendor:
            clauses.append("LOWER(a.vendor) = LOWER(%s)")
            params.append(vendor.strip())
        if state:
            clauses.append("LOWER(a.state) = LOWER(%s)")
            params.append(state.strip())
        if q:
            like_q = f"%{q.strip()}%"
            clauses.append(
                "(a.name ILIKE %s OR a.vendor ILIKE %s OR a.model ILIKE %s "
                "OR a.serial ILIKE %s OR s.name ILIKE %s)"
            )
            params.extend([like_q, like_q, like_q, like_q, like_q])
        where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        try:
            with self._connect_tenant(tenant_id) as conn, conn.cursor() as cur:
                cur.execute(
                    f"""
                    SELECT
                        a.id, a.site_id, COALESCE(s.name, ''), a.source_id, a.external_id,
                        a.name, a.vendor, a.model, a.serial, a.firmware, a.owner,
                        a.state, a.tags, a.last_seen,
                        COALESCE(p.pool_count, 0),
                        COALESCE(p.usable_bytes, 0),
                        COALESCE(p.used_bytes, 0),
                        COALESCE(p.free_bytes, 0),
                        COALESCE(p.virtual_alloc_bytes, 0),
                        COALESCE(pt.port_count, 0),
                        COALESCE(v.vol_count, 0),
                        COALESCE(h.issue_count, 0)
                    FROM storage_arrays a
                    LEFT JOIN storage_sites s ON s.id = a.site_id
                    LEFT JOIN (
                        SELECT array_id,
                               COUNT(*) AS pool_count,
                               COALESCE(SUM(usable_bytes), 0) AS usable_bytes,
                               COALESCE(SUM(used_bytes), 0) AS used_bytes,
                               COALESCE(SUM(free_bytes), 0) AS free_bytes,
                               COALESCE(SUM(virtual_alloc_bytes), 0) AS virtual_alloc_bytes
                        FROM storage_pools
                        GROUP BY array_id
                    ) p ON p.array_id = a.id
                    LEFT JOIN (
                        SELECT array_id, COUNT(*) AS port_count
                        FROM storage_ports GROUP BY array_id
                    ) pt ON pt.array_id = a.id
                    LEFT JOIN (
                        SELECT array_id, COUNT(*) AS vol_count
                        FROM storage_volumes GROUP BY array_id
                    ) v ON v.array_id = a.id
                    LEFT JOIN (
                        SELECT array_id, COUNT(*) AS issue_count
                        FROM storage_health_states
                        WHERE state IN ('warning', 'critical', 'not_reporting')
                        GROUP BY array_id
                    ) h ON h.array_id = a.id
                    {where_sql}
                    ORDER BY a.name ASC
                    """,
                    tuple(params),
                )
                rows = cur.fetchall()
        except psycopg.errors.UndefinedTable:
            return []

        return [
            StorageArraySummary(
                id=str(r[0]),
                site_id=str(r[1]),
                site_name=str(r[2] or ""),
                source_id=str(r[3]),
                external_id=str(r[4]),
                name=str(r[5]),
                vendor=str(r[6] or ""),
                model=str(r[7] or ""),
                serial=str(r[8] or ""),
                firmware=str(r[9] or ""),
                owner=str(r[10] or ""),
                state=str(r[11] or "unknown"),
                tags=_parse_json_dict(r[12]),
                last_seen=_ensure_utc(r[13]),
                pool_count=int(r[14] or 0),
                usable_bytes=int(r[15] or 0),
                used_bytes=int(r[16] or 0),
                free_bytes=int(r[17] or 0),
                virtual_alloc_bytes=int(r[18] or 0),
                port_count=int(r[19] or 0),
                volume_count=int(r[20] or 0),
                health_issue_count=int(r[21] or 0),
            )
            for r in rows
        ]

    async def list_arrays(
        self,
        tenant_id: UUID,
        site_id: str | None = None,
        vendor: str | None = None,
        state: str | None = None,
        q: str | None = None,
    ) -> list[StorageArraySummary]:
        return await asyncio.to_thread(
            self._list_arrays_sync, tenant_id, site_id, vendor, state, q
        )

    def _get_array_detail_sync(
        self, tenant_id: UUID, array_id: str
    ) -> StorageArrayDetailResponse | None:
        try:
            with self._connect_tenant(tenant_id) as conn, conn.cursor() as cur:
                cur.execute(
                    """
                    SELECT a.id, a.site_id, COALESCE(s.name, ''), a.source_id, a.external_id,
                           a.name, a.vendor, a.model, a.serial, a.firmware, a.owner,
                           a.state, a.tags, a.last_seen
                    FROM storage_arrays a
                    LEFT JOIN storage_sites s ON s.id = a.site_id
                    WHERE a.id::text = %s
                    """,
                    (array_id,),
                )
                arr_row = cur.fetchone()
                if arr_row is None:
                    return None

                cur.execute(
                    """
                    SELECT id, site_id, external_id, name, tier, pool_type,
                           raw_bytes, usable_bytes, used_bytes, free_bytes,
                           virtual_alloc_bytes, is_thin, subscription_limit,
                           is_unlimited, state, last_seen
                    FROM storage_pools
                    WHERE array_id::text = %s
                    ORDER BY name ASC
                    """,
                    (array_id,),
                )
                pool_rows = cur.fetchall()

                cur.execute(
                    """
                    SELECT id, site_id, external_id, name, port_type, speed_mbps,
                           wwpn, iqn, fabric, state, last_seen
                    FROM storage_ports
                    WHERE array_id::text = %s
                    ORDER BY name ASC
                    """,
                    (array_id,),
                )
                port_rows = cur.fetchall()

                cur.execute(
                    """
                    SELECT id, site_id, external_id, name, vendor_kind, os_personality,
                           configured_paths, active_paths, state, last_seen
                    FROM storage_access_groups
                    WHERE array_id::text = %s
                    ORDER BY name ASC
                    """,
                    (array_id,),
                )
                ag_rows = cur.fetchall()

                cur.execute(
                    """
                    SELECT v.id, v.site_id, v.pool_id, COALESCE(p.name, ''),
                           v.external_id, v.name, v.size_bytes, v.is_thin,
                           v.state, v.tags, v.last_seen
                    FROM storage_volumes v
                    LEFT JOIN storage_pools p ON p.id = v.pool_id
                    WHERE v.array_id::text = %s
                    ORDER BY v.name ASC
                    LIMIT 1000
                    """,
                    (array_id,),
                )
                vol_rows = cur.fetchall()

                cur.execute(
                    """
                    SELECT id, entity_kind, entity_id, rule_id, severity, state,
                           reason, evidence, evaluated_at
                    FROM storage_health_states
                    WHERE array_id::text = %s
                    ORDER BY evaluated_at DESC
                    LIMIT 500
                    """,
                    (array_id,),
                )
                health_rows = cur.fetchall()

                cur.execute(
                    """
                    SELECT id, entity_kind, entity_id, change_type, diff_json, observed_at
                    FROM storage_change_events
                    WHERE array_id::text = %s
                    ORDER BY observed_at DESC
                    LIMIT 200
                    """,
                    (array_id,),
                )
                event_rows = cur.fetchall()
        except psycopg.errors.UndefinedTable:
            return None

        pools = [
            StoragePoolSummary(
                id=str(r[0]),
                array_id=array_id,
                site_id=str(r[1]),
                external_id=str(r[2]),
                name=str(r[3]),
                tier=str(r[4] or ""),
                pool_type=str(r[5] or ""),
                raw_bytes=r[6],
                usable_bytes=r[7],
                used_bytes=r[8],
                free_bytes=r[9],
                virtual_alloc_bytes=r[10],
                is_thin=bool(r[11]),
                subscription_limit=r[12],
                is_unlimited=bool(r[13]),
                state=str(r[14] or "unknown"),
                last_seen=_ensure_utc(r[15]),
            )
            for r in pool_rows
        ]
        ports = [
            StoragePortSummary(
                id=str(r[0]),
                array_id=array_id,
                site_id=str(r[1]),
                external_id=str(r[2]),
                name=str(r[3]),
                port_type=str(r[4] or ""),
                speed_mbps=r[5],
                wwpn=str(r[6] or ""),
                iqn=str(r[7] or ""),
                fabric=str(r[8] or ""),
                state=str(r[9] or "unknown"),
                last_seen=_ensure_utc(r[10]),
            )
            for r in port_rows
        ]
        access_groups = [
            StorageAccessGroupSummary(
                id=str(r[0]),
                array_id=array_id,
                site_id=str(r[1]),
                external_id=str(r[2]),
                name=str(r[3]),
                vendor_kind=str(r[4] or ""),
                os_personality=str(r[5] or ""),
                configured_paths=int(r[6] or 0),
                active_paths=int(r[7] or 0),
                state=str(r[8] or "unknown"),
                last_seen=_ensure_utc(r[9]),
            )
            for r in ag_rows
        ]
        arr_name = str(arr_row[5])
        site_name = str(arr_row[2] or "")
        volumes = [
            StorageVolumeSummary(
                id=str(r[0]),
                array_id=array_id,
                array_name=arr_name,
                site_id=str(r[1]),
                site_name=site_name,
                pool_id=str(r[2]) if r[2] else None,
                pool_name=str(r[3] or ""),
                external_id=str(r[4]),
                name=str(r[5]),
                size_bytes=r[6],
                is_thin=bool(r[7]),
                state=str(r[8] or "unknown"),
                tags=_parse_json_dict(r[9]),
                last_seen=_ensure_utc(r[10]),
            )
            for r in vol_rows
        ]
        health_states = [
            StorageHealthStateItem(
                id=str(r[0]),
                array_id=array_id,
                entity_kind=str(r[1]),
                entity_id=str(r[2]),
                rule_id=str(r[3]),
                severity=str(r[4]),
                state=str(r[5]),
                reason=str(r[6] or ""),
                evidence=_parse_json_dict(r[7]),
                evaluated_at=_ensure_utc(r[8]),
            )
            for r in health_rows
        ]
        change_events = [
            StorageChangeEventItem(
                id=str(r[0]),
                array_id=array_id,
                entity_kind=str(r[1]),
                entity_id=str(r[2]),
                change_type=str(r[3]),
                diff_json=_parse_json_dict(r[4]),
                observed_at=_ensure_utc(r[5]),
            )
            for r in event_rows
        ]

        issue_cnt = sum(
            1
            for h in health_states
            if h.state.lower() in ("warning", "critical", "not_reporting")
        )
        array_summary = StorageArraySummary(
            id=str(arr_row[0]),
            site_id=str(arr_row[1]),
            site_name=site_name,
            source_id=str(arr_row[3]),
            external_id=str(arr_row[4]),
            name=arr_name,
            vendor=str(arr_row[6] or ""),
            model=str(arr_row[7] or ""),
            serial=str(arr_row[8] or ""),
            firmware=str(arr_row[9] or ""),
            owner=str(arr_row[10] or ""),
            state=str(arr_row[11] or "unknown"),
            tags=_parse_json_dict(arr_row[12]),
            pool_count=len(pools),
            port_count=len(ports),
            volume_count=len(volumes),
            usable_bytes=sum(int(p.usable_bytes or 0) for p in pools),
            used_bytes=sum(int(p.used_bytes or 0) for p in pools),
            free_bytes=sum(int(p.free_bytes or 0) for p in pools),
            virtual_alloc_bytes=sum(int(p.virtual_alloc_bytes or 0) for p in pools),
            health_issue_count=issue_cnt,
            last_seen=_ensure_utc(arr_row[13]),
        )
        return StorageArrayDetailResponse(
            array=array_summary,
            pools=pools,
            ports=ports,
            access_groups=access_groups,
            volumes=volumes,
            health_states=health_states,
            change_events=change_events,
        )

    async def get_array_detail(
        self, tenant_id: UUID, array_id: str
    ) -> StorageArrayDetailResponse | None:
        return await asyncio.to_thread(self._get_array_detail_sync, tenant_id, array_id)

    def _list_volumes_sync(
        self,
        tenant_id: UUID,
        site_id: str | None,
        array_id: str | None,
        pool_id: str | None,
        state: str | None,
        q: str | None,
    ) -> list[StorageVolumeSummary]:
        clauses: list[str] = []
        params: list[Any] = []
        if site_id:
            clauses.append("v.site_id::text = %s")
            params.append(site_id)
        if array_id:
            clauses.append("v.array_id::text = %s")
            params.append(array_id)
        if pool_id:
            clauses.append("v.pool_id::text = %s")
            params.append(pool_id)
        if state:
            clauses.append("LOWER(v.state) = LOWER(%s)")
            params.append(state.strip())
        if q:
            like_q = f"%{q.strip()}%"
            clauses.append("(v.name ILIKE %s OR v.external_id ILIKE %s OR a.name ILIKE %s)")
            params.extend([like_q, like_q, like_q])
        where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        try:
            with self._connect_tenant(tenant_id) as conn, conn.cursor() as cur:
                cur.execute(
                    f"""
                    SELECT v.id, v.array_id, COALESCE(a.name, ''), v.site_id,
                           COALESCE(s.name, ''), v.pool_id, COALESCE(p.name, ''),
                           v.external_id, v.name, v.size_bytes, v.is_thin,
                           v.state, v.tags, v.last_seen
                    FROM storage_volumes v
                    LEFT JOIN storage_arrays a ON a.id = v.array_id
                    LEFT JOIN storage_sites s ON s.id = v.site_id
                    LEFT JOIN storage_pools p ON p.id = v.pool_id
                    {where_sql}
                    ORDER BY v.name ASC
                    LIMIT 2000
                    """,
                    tuple(params),
                )
                rows = cur.fetchall()
        except psycopg.errors.UndefinedTable:
            return []

        return [
            StorageVolumeSummary(
                id=str(r[0]),
                array_id=str(r[1]),
                array_name=str(r[2] or ""),
                site_id=str(r[3]),
                site_name=str(r[4] or ""),
                pool_id=str(r[5]) if r[5] else None,
                pool_name=str(r[6] or ""),
                external_id=str(r[7]),
                name=str(r[8]),
                size_bytes=r[9],
                is_thin=bool(r[10]),
                state=str(r[11] or "unknown"),
                tags=_parse_json_dict(r[12]),
                last_seen=_ensure_utc(r[13]),
            )
            for r in rows
        ]

    async def list_volumes(
        self,
        tenant_id: UUID,
        site_id: str | None = None,
        array_id: str | None = None,
        pool_id: str | None = None,
        state: str | None = None,
        q: str | None = None,
    ) -> list[StorageVolumeSummary]:
        return await asyncio.to_thread(
            self._list_volumes_sync, tenant_id, site_id, array_id, pool_id, state, q
        )

    def _list_capacity_sync(
        self,
        tenant_id: UUID,
        site_id: str | None,
        array_id: str | None,
    ) -> list[StoragePoolCapacityItem]:
        clauses: list[str] = []
        params: list[Any] = []
        if site_id:
            clauses.append("p.site_id::text = %s")
            params.append(site_id)
        if array_id:
            clauses.append("p.array_id::text = %s")
            params.append(array_id)
        where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        try:
            with self._connect_tenant(tenant_id) as conn, conn.cursor() as cur:
                cur.execute(
                    f"""
                    SELECT p.id, p.array_id, COALESCE(a.name, ''), p.site_id,
                           COALESCE(s.name, ''), p.name, p.tier, p.pool_type,
                           p.raw_bytes, p.usable_bytes, p.used_bytes, p.free_bytes,
                           p.virtual_alloc_bytes, p.is_thin, p.is_unlimited,
                           p.subscription_limit, p.state, p.raw_attrs
                    FROM storage_pools p
                    LEFT JOIN storage_arrays a ON a.id = p.array_id
                    LEFT JOIN storage_sites s ON s.id = p.site_id
                    {where_sql}
                    ORDER BY a.name ASC, p.name ASC
                    """,
                    tuple(params),
                )
                rows = cur.fetchall()
        except psycopg.errors.UndefinedTable:
            return []

        items: list[StoragePoolCapacityItem] = []
        for r in rows:
            raw_attrs = _parse_json_dict(r[17])
            raw_growth = raw_attrs.get("daily_growth_bytes")
            daily_growth: float | None = None
            if raw_growth is not None:
                try:
                    daily_growth = float(raw_growth)
                except (TypeError, ValueError):
                    daily_growth = None
            usable = r[9]
            used = r[10]
            virt = r[12]
            is_unlim = bool(r[14])
            used_pct, sub_ratio, d80, d95, f_status = _compute_capacity_metrics(
                usable, used, virt, is_unlim, daily_growth
            )
            items.append(
                StoragePoolCapacityItem(
                    pool_id=str(r[0]),
                    array_id=str(r[1]),
                    array_name=str(r[2] or ""),
                    site_id=str(r[3]),
                    site_name=str(r[4] or ""),
                    name=str(r[5]),
                    tier=str(r[6] or ""),
                    pool_type=str(r[7] or ""),
                    raw_bytes=r[8],
                    usable_bytes=usable,
                    used_bytes=used,
                    free_bytes=r[11],
                    virtual_alloc_bytes=virt,
                    is_thin=bool(r[13]),
                    is_unlimited=is_unlim,
                    subscription_limit=r[15],
                    used_pct=used_pct,
                    subscription_ratio=sub_ratio,
                    daily_growth_bytes=daily_growth,
                    days_to_80_pct=d80,
                    days_to_95_pct=d95,
                    forecast_status=f_status,
                    state=str(r[16] or "unknown"),
                )
            )
        return items

    async def list_capacity(
        self,
        tenant_id: UUID,
        site_id: str | None = None,
        array_id: str | None = None,
    ) -> list[StoragePoolCapacityItem]:
        return await asyncio.to_thread(
            self._list_capacity_sync, tenant_id, site_id, array_id
        )

    def _list_paths_sync(
        self,
        tenant_id: UUID,
        site_id: str | None,
        array_id: str | None,
        triage: str | None,
        q: str | None,
    ) -> list[StoragePathAccessItem]:
        clauses: list[str] = []
        params: list[Any] = []
        if site_id:
            clauses.append("ag.site_id::text = %s")
            params.append(site_id)
        if array_id:
            clauses.append("ag.array_id::text = %s")
            params.append(array_id)
        where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        try:
            with self._connect_tenant(tenant_id) as conn, conn.cursor() as cur:
                cur.execute(
                    f"""
                    SELECT ag.id, ag.array_id, COALESCE(a.name, ''), ag.site_id,
                           COALESCE(s.name, ''), ag.name, ag.vendor_kind, ag.os_personality,
                           ag.configured_paths, ag.active_paths, ag.state
                    FROM storage_access_groups ag
                    LEFT JOIN storage_arrays a ON a.id = ag.array_id
                    LEFT JOIN storage_sites s ON s.id = ag.site_id
                    {where_sql}
                    ORDER BY a.name ASC, ag.name ASC
                    """,
                    tuple(params),
                )
                ag_rows = cur.fetchall()

                init_clauses: list[str] = []
                init_params: list[Any] = []
                if site_id:
                    init_clauses.append("i.site_id::text = %s")
                    init_params.append(site_id)
                if array_id:
                    init_clauses.append("i.array_id::text = %s")
                    init_params.append(array_id)
                init_where = f"WHERE {' AND '.join(init_clauses)}" if init_clauses else ""

                cur.execute(
                    f"""
                    SELECT i.id, i.array_id, COALESCE(a.name, ''), i.site_id,
                           COALESCE(s.name, ''), i.access_group_id, i.initiator_addr,
                           i.protocol, i.logged_in, i.login_port_id,
                           COALESCE(p.name, ''), i.state
                    FROM storage_initiators i
                    LEFT JOIN storage_arrays a ON a.id = i.array_id
                    LEFT JOIN storage_sites s ON s.id = i.site_id
                    LEFT JOIN storage_ports p ON p.id = i.login_port_id
                    {init_where}
                    """,
                    tuple(init_params),
                )
                init_rows = cur.fetchall()

                cur.execute(
                    """
                    SELECT m.access_group_id, m.lun_id, m.volume_id,
                           COALESCE(v.name, ''), v.size_bytes
                    FROM storage_mappings m
                    LEFT JOIN storage_volumes v ON v.id = m.volume_id
                    WHERE m.access_group_id IS NOT NULL
                    """
                )
                map_rows = cur.fetchall()
        except psycopg.errors.UndefinedTable:
            return []

        inits_by_ag: dict[str, list[dict[str, Any]]] = {}
        ungrouped_by_array: dict[str, tuple[str, str, str, list[dict[str, Any]]]] = {}
        for r in init_rows:
            init_dict = {
                "id": str(r[0]),
                "initiator_addr": str(r[6] or ""),
                "protocol": str(r[7] or ""),
                "logged_in": bool(r[8]),
                "login_port_id": str(r[9]) if r[9] else None,
                "login_port_name": str(r[10] or ""),
                "state": str(r[11] or "unknown"),
            }
            if r[5] is not None:
                inits_by_ag.setdefault(str(r[5]), []).append(init_dict)
            else:
                aid = str(r[1])
                if aid not in ungrouped_by_array:
                    ungrouped_by_array[aid] = (str(r[2] or ""), str(r[3]), str(r[4] or ""), [])
                ungrouped_by_array[aid][3].append(init_dict)

        maps_by_ag: dict[str, list[dict[str, Any]]] = {}
        for r in map_rows:
            maps_by_ag.setdefault(str(r[0]), []).append(
                {
                    "lun_id": str(r[1] or ""),
                    "volume_id": str(r[2]) if r[2] else None,
                    "volume_name": str(r[3] or ""),
                    "size_bytes": r[4],
                }
            )

        q_lower = q.strip().lower() if q else None
        triage_norm = triage.strip().lower() if triage else None
        items: list[StoragePathAccessItem] = []
        for r in ag_rows:
            ag_id = str(r[0])
            ag_inits = inits_by_ag.get(ag_id, [])
            logged_in_cnt = sum(1 for i in ag_inits if i["logged_in"])
            configured = int(r[8] or 0)
            active = int(r[9] or 0)
            triage_status, remediation = _compute_path_triage(
                configured, active, len(ag_inits), logged_in_cnt
            )
            if triage_norm and triage_status != triage_norm:
                continue
            ag_maps = maps_by_ag.get(ag_id, [])
            item = StoragePathAccessItem(
                access_group_id=ag_id,
                array_id=str(r[1]),
                array_name=str(r[2] or ""),
                site_id=str(r[3]),
                site_name=str(r[4] or ""),
                name=str(r[5]),
                vendor_kind=str(r[6] or ""),
                os_personality=str(r[7] or ""),
                configured_paths=configured,
                active_paths=active,
                triage_status=triage_status,
                state=str(r[10] or "unknown"),
                mapped_volume_count=len(ag_maps),
                initiator_count=len(ag_inits),
                logged_in_initiator_count=logged_in_cnt,
                sample_luns=ag_maps[:5],
                initiators=ag_inits,
                remediation_steps=remediation,
            )
            if q_lower:
                hay = " ".join(
                    [item.name, item.array_name, item.os_personality]
                    + [i["initiator_addr"] for i in ag_inits]
                ).lower()
                if q_lower not in hay:
                    continue
            items.append(item)

        for aid, (arr_name, sid, site_name, u_inits) in ungrouped_by_array.items():
            triage_status, remediation = _compute_path_triage(
                0, 0, len(u_inits), sum(1 for i in u_inits if i["logged_in"]), ungrouped=True
            )
            if triage_norm and triage_status != triage_norm:
                continue
            item = StoragePathAccessItem(
                access_group_id=f"ungrouped:{aid}",
                array_id=aid,
                array_name=arr_name,
                site_id=sid,
                site_name=site_name,
                name="Ungrouped Initiators",
                vendor_kind="ungrouped",
                os_personality="",
                configured_paths=0,
                active_paths=0,
                triage_status=triage_status,
                state="warning",
                mapped_volume_count=0,
                initiator_count=len(u_inits),
                logged_in_initiator_count=sum(1 for i in u_inits if i["logged_in"]),
                sample_luns=[],
                initiators=u_inits,
                remediation_steps=remediation,
            )
            if q_lower:
                hay = " ".join(
                    [item.name, item.array_name] + [i["initiator_addr"] for i in u_inits]
                ).lower()
                if q_lower not in hay:
                    continue
            items.append(item)

        return items

    async def list_paths(
        self,
        tenant_id: UUID,
        site_id: str | None = None,
        array_id: str | None = None,
        triage: str | None = None,
        q: str | None = None,
    ) -> list[StoragePathAccessItem]:
        return await asyncio.to_thread(
            self._list_paths_sync, tenant_id, site_id, array_id, triage, q
        )

    def _list_initiators_sync(
        self,
        tenant_id: UUID,
        site_id: str | None,
        array_id: str | None,
        logged_in: bool | None,
        protocol: str | None,
        q: str | None,
    ) -> list[StorageInitiatorItem]:
        clauses: list[str] = []
        params: list[Any] = []
        if site_id:
            clauses.append("i.site_id::text = %s")
            params.append(site_id)
        if array_id:
            clauses.append("i.array_id::text = %s")
            params.append(array_id)
        if logged_in is not None:
            clauses.append("i.logged_in = %s")
            params.append(logged_in)
        if protocol:
            clauses.append("LOWER(i.protocol) = LOWER(%s)")
            params.append(protocol.strip())
        if q:
            like_q = f"%{q.strip()}%"
            clauses.append(
                "(i.initiator_addr ILIKE %s OR i.protocol ILIKE %s "
                "OR a.name ILIKE %s OR ag.name ILIKE %s)"
            )
            params.extend([like_q, like_q, like_q, like_q])
        where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        try:
            with self._connect_tenant(tenant_id) as conn, conn.cursor() as cur:
                cur.execute(
                    f"""
                    SELECT i.id, i.array_id, COALESCE(a.name, ''), i.site_id,
                           COALESCE(s.name, ''), i.access_group_id, COALESCE(ag.name, ''),
                           i.external_id, i.initiator_addr, i.protocol, i.logged_in,
                           i.login_port_id, COALESCE(p.name, ''), i.state, i.last_seen
                    FROM storage_initiators i
                    LEFT JOIN storage_arrays a ON a.id = i.array_id
                    LEFT JOIN storage_sites s ON s.id = i.site_id
                    LEFT JOIN storage_access_groups ag ON ag.id = i.access_group_id
                    LEFT JOIN storage_ports p ON p.id = i.login_port_id
                    {where_sql}
                    ORDER BY i.initiator_addr ASC
                    LIMIT 2000
                    """,
                    tuple(params),
                )
                rows = cur.fetchall()
        except psycopg.errors.UndefinedTable:
            return []

        return [
            StorageInitiatorItem(
                id=str(r[0]),
                array_id=str(r[1]),
                array_name=str(r[2] or ""),
                site_id=str(r[3]),
                site_name=str(r[4] or ""),
                access_group_id=str(r[5]) if r[5] else None,
                access_group_name=str(r[6] or ""),
                external_id=str(r[7]),
                initiator_addr=str(r[8] or ""),
                protocol=str(r[9] or ""),
                logged_in=bool(r[10]),
                login_port_id=str(r[11]) if r[11] else None,
                login_port_name=str(r[12] or ""),
                state=str(r[13] or "unknown"),
                last_seen=_ensure_utc(r[14]),
            )
            for r in rows
        ]

    async def list_initiators(
        self,
        tenant_id: UUID,
        site_id: str | None = None,
        array_id: str | None = None,
        logged_in: bool | None = None,
        protocol: str | None = None,
        q: str | None = None,
    ) -> list[StorageInitiatorItem]:
        return await asyncio.to_thread(
            self._list_initiators_sync,
            tenant_id,
            site_id,
            array_id,
            logged_in,
            protocol,
            q,
        )


def get_storage_inventory_store(
    settings: Settings = Depends(get_settings),  # noqa: B008
) -> StorageInventoryStore:
    return PostgresStorageInventoryStore(settings.pg_app_dsn)


# --- Endpoints ---


@router.get("/overview", response_model=StorageOverviewResponse)
async def get_storage_overview(
    site_id: str | None = Query(default=None),
    auth: AuthContext = Depends(require_permission("storage:read")),  # noqa: B008
    store: StorageInventoryStore = Depends(get_storage_inventory_store),  # noqa: B008
) -> StorageOverviewResponse:
    return await store.get_overview(auth.tenant_id, site_id=site_id)


@router.get("/arrays", response_model=list[StorageArraySummary])
async def list_storage_arrays(
    site_id: str | None = Query(default=None),
    vendor: str | None = Query(default=None),
    state: str | None = Query(default=None),
    q: str | None = Query(default=None),
    auth: AuthContext = Depends(require_permission("storage:read")),  # noqa: B008
    store: StorageInventoryStore = Depends(get_storage_inventory_store),  # noqa: B008
) -> list[StorageArraySummary]:
    return await store.list_arrays(
        auth.tenant_id, site_id=site_id, vendor=vendor, state=state, q=q
    )


@router.get("/arrays/{array_id}", response_model=StorageArrayDetailResponse)
async def get_storage_array_detail(
    array_id: str,
    auth: AuthContext = Depends(require_permission("storage:read")),  # noqa: B008
    store: StorageInventoryStore = Depends(get_storage_inventory_store),  # noqa: B008
) -> StorageArrayDetailResponse:
    detail = await store.get_array_detail(auth.tenant_id, array_id)
    if detail is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Storage array not found"
        )
    return detail


@router.get("/volumes", response_model=list[StorageVolumeSummary])
async def list_storage_volumes(
    site_id: str | None = Query(default=None),
    array_id: str | None = Query(default=None),
    pool_id: str | None = Query(default=None),
    state: str | None = Query(default=None),
    q: str | None = Query(default=None),
    auth: AuthContext = Depends(require_permission("storage:read")),  # noqa: B008
    store: StorageInventoryStore = Depends(get_storage_inventory_store),  # noqa: B008
) -> list[StorageVolumeSummary]:
    return await store.list_volumes(
        auth.tenant_id,
        site_id=site_id,
        array_id=array_id,
        pool_id=pool_id,
        state=state,
        q=q,
    )


@router.get("/capacity", response_model=list[StoragePoolCapacityItem])
async def list_storage_capacity(
    site_id: str | None = Query(default=None),
    array_id: str | None = Query(default=None),
    auth: AuthContext = Depends(require_permission("storage:read")),  # noqa: B008
    store: StorageInventoryStore = Depends(get_storage_inventory_store),  # noqa: B008
) -> list[StoragePoolCapacityItem]:
    return await store.list_capacity(
        auth.tenant_id, site_id=site_id, array_id=array_id
    )


@router.get("/capacity/export")
async def export_storage_capacity_csv(
    site_id: str | None = Query(default=None),
    array_id: str | None = Query(default=None),
    unit: Literal["binary", "decimal"] = Query(default="binary"),
    auth: AuthContext = Depends(require_permission("storage:read")),  # noqa: B008
    store: StorageInventoryStore = Depends(get_storage_inventory_store),  # noqa: B008
) -> Response:
    items = await store.list_capacity(
        auth.tenant_id, site_id=site_id, array_id=array_id
    )
    divisor = _GIB if unit == "binary" else _GB
    unit_label = "GiB" if unit == "binary" else "GB"

    site_slug = "all-sites"
    if site_id:
        matched_name = next((item.site_name for item in items if item.site_name), "")
        site_slug = _sanitize_filename_slug(matched_name or site_id)

    def _fmt_cap(val: int | float | None) -> str:
        if val is None:
            return ""
        return f"{val / divisor:.2f}"

    buf = io.StringIO()
    writer = csv.writer(buf, lineterminator="\n")
    writer.writerow(
        [
            "Site",
            "Array",
            "Pool",
            "Tier",
            "Type",
            f"Raw ({unit_label})",
            f"Usable ({unit_label})",
            f"Used ({unit_label})",
            f"Free ({unit_label})",
            f"Virtual Allocated ({unit_label})",
            "Used (%)",
            "Subscription Ratio",
            f"Daily Growth ({unit_label}/day)",
            "Days to 80%",
            "Days to 95%",
            "Forecast Status",
            "State",
        ]
    )
    for item in items:
        writer.writerow(
            [
                _csv_safe_cell(item.site_name or item.site_id),
                _csv_safe_cell(item.array_name or item.array_id),
                _csv_safe_cell(item.name),
                _csv_safe_cell(item.tier),
                _csv_safe_cell(item.pool_type),
                _fmt_cap(item.raw_bytes),
                _fmt_cap(item.usable_bytes),
                _fmt_cap(item.used_bytes),
                _fmt_cap(item.free_bytes),
                _fmt_cap(item.virtual_alloc_bytes),
                f"{item.used_pct:.2f}" if item.used_pct is not None else "",
                f"{item.subscription_ratio:.4f}" if item.subscription_ratio is not None else "",
                _fmt_cap(item.daily_growth_bytes),
                f"{item.days_to_80_pct:.1f}" if item.days_to_80_pct is not None else "",
                f"{item.days_to_95_pct:.1f}" if item.days_to_95_pct is not None else "",
                _csv_safe_cell(item.forecast_status),
                _csv_safe_cell(item.state),
            ]
        )

    return Response(
        content=buf.getvalue(),
        media_type="text/csv",
        headers={
            "Content-Disposition": f'attachment; filename="storage-capacity-{site_slug}.csv"'
        },
    )


@router.get("/paths", response_model=list[StoragePathAccessItem])
async def list_storage_paths(
    site_id: str | None = Query(default=None),
    array_id: str | None = Query(default=None),
    triage: str | None = Query(default=None),
    q: str | None = Query(default=None),
    auth: AuthContext = Depends(require_permission("storage:read")),  # noqa: B008
    store: StorageInventoryStore = Depends(get_storage_inventory_store),  # noqa: B008
) -> list[StoragePathAccessItem]:
    return await store.list_paths(
        auth.tenant_id,
        site_id=site_id,
        array_id=array_id,
        triage=triage,
        q=q,
    )


@router.get("/initiators", response_model=list[StorageInitiatorItem])
async def list_storage_initiators(
    site_id: str | None = Query(default=None),
    array_id: str | None = Query(default=None),
    logged_in: bool | None = Query(default=None),
    protocol: str | None = Query(default=None),
    q: str | None = Query(default=None),
    auth: AuthContext = Depends(require_permission("storage:read")),  # noqa: B008
    store: StorageInventoryStore = Depends(get_storage_inventory_store),  # noqa: B008
) -> list[StorageInitiatorItem]:
    return await store.list_initiators(
        auth.tenant_id,
        site_id=site_id,
        array_id=array_id,
        logged_in=logged_in,
        protocol=protocol,
        q=q,
    )
