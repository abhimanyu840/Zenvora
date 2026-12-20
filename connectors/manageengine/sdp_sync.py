"""Postgres RLS sync for ManageEngine ServiceDesk Plus v3 REST connector."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any
from uuid import UUID

from connectors.canonical.models import CanonicalAlert, CanonicalEntity
from connectors.manageengine.sdp_client import ServiceDeskPlusClient
from connectors.manageengine.sdp_mapper import (
    map_sdp_asset_to_entity,
    map_sdp_ci_to_entity,
    map_sdp_request_to_alert,
)
from connectors.resolution.service import EntityResolutionService


@dataclass(frozen=True, slots=True)
class SdpSyncResult:
    """Summary of a ManageEngine ServiceDesk Plus v3 sync run."""

    assets_fetched: int
    cis_fetched: int
    entities_created: int
    entities_merged: int
    entities_queued: int
    alerts_mapped: int
    new_watermark: str | None = None


async def sync_sdp_once(
    conn: Any,
    tenant_id: UUID,
    client: ServiceDeskPlusClient,
    *,
    connector_name: str = "manageengine_sdp-default",
    resolution_service: EntityResolutionService | None = None,
) -> SdpSyncResult:
    """Sync assets, CMDB CIs, and requests from ServiceDesk Plus v3 under tenant RLS."""
    resolver = resolution_service or EntityResolutionService()

    raw_assets = await client.fetch_assets()
    raw_cis = await client.fetch_cis()
    raw_requests = await client.fetch_requests()

    asset_entities: list[CanonicalEntity] = [
        map_sdp_asset_to_entity(tenant_id, rec)
        for rec in raw_assets
        if rec.get("id")
    ]
    ci_entities: list[CanonicalEntity] = [
        map_sdp_ci_to_entity(tenant_id, rec)
        for rec in raw_cis
        if rec.get("id")
    ]
    alerts: list[CanonicalAlert] = [
        map_sdp_request_to_alert(tenant_id, rec)
        for rec in raw_requests
        if rec.get("id")
    ]

    created = 0
    merged = 0
    queued = 0
    new_watermark = datetime.now(UTC).isoformat()

    with conn.cursor() as cur:
        cur.execute("SELECT set_config('app.tenant_id', %s, true)", (str(tenant_id),))
        for entity in (*asset_entities, *ci_entities):
            res = resolver.resolve_entity(cur, tenant_id, entity)
            if res.action == "created":
                created += 1
            elif res.action == "auto_merged":
                merged += 1
            elif res.action == "queued_for_review":
                queued += 1

        total_entities = len(asset_entities) + len(ci_entities)
        cur.execute(
            "INSERT INTO connector_watermarks (tenant_id, connector_kind, connector_name, "
            "last_watermark, last_synced_at, records_synced, updated_at) "
            "VALUES (%s, %s, %s, %s, now(), %s, now()) "
            "ON CONFLICT (tenant_id, connector_kind, connector_name) DO UPDATE "
            "SET last_watermark = EXCLUDED.last_watermark, "
            "last_synced_at = now(), "
            "records_synced = EXCLUDED.records_synced, "
            "updated_at = now()",
            (str(tenant_id), "manageengine_sdp", connector_name, new_watermark, total_entities),
        )

    conn.commit()
    return SdpSyncResult(
        assets_fetched=len(asset_entities),
        cis_fetched=len(ci_entities),
        entities_created=created,
        entities_merged=merged,
        entities_queued=queued,
        alerts_mapped=len(alerts),
        new_watermark=new_watermark,
    )
