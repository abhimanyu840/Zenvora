"""Postgres RLS sync and host-to-CI merging for ServiceNow CMDB."""

from __future__ import annotations

import json
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any
from uuid import UUID

from connectors.canonical.models import (
    CanonicalEntity,
    CanonicalRelationship,
    normalize_fqdn,
    normalize_ip,
    normalize_short_hostname,
)
from connectors.servicenow.client import ServiceNowClient
from connectors.servicenow.mapper import (
    map_change_request_to_change_event,
    map_cmdb_ci,
    map_cmdb_rel_ci,
    parse_servicenow_webhook,
)


@dataclass(frozen=True, slots=True)
class ServiceNowSyncResult:
    """Summary of a ServiceNow CMDB sync or webhook ingest run."""

    cis_fetched: int
    hosts_matched: int
    cis_created_or_updated: int
    relationships_upserted: int
    new_watermark: str | None = None


@dataclass(frozen=True, slots=True)
class ServiceNowChangeSyncResult:
    """Summary of a ServiceNow change_request sync run."""

    fetched: int
    inserted: int
    updated: int
    skipped: int
    new_watermark: str | None = None
    truncated: bool = False


def _format_watermark(value: Any) -> str | None:
    """Convert a persisted Postgres watermark (datetime or str) to ServiceNow query format."""
    if value is None:
        return None
    if isinstance(value, datetime):
        dt = value.replace(tzinfo=UTC) if value.tzinfo is None else value.astimezone(UTC)
        return dt.strftime("%Y-%m-%d %H:%M:%S")
    cleaned = str(value).strip()
    return cleaned or None


def _build_host_lookup(
    cur: Any,
    tenant_id: UUID,
) -> tuple[dict[str, str], dict[str, str], dict[str, str]]:
    """Load existing host entities for the tenant and index by FQDN, short hostname, and IP."""
    cur.execute(
        "SELECT id, external_id, name, attributes FROM entities "
        "WHERE tenant_id = %s AND entity_type = 'host'",
        (str(tenant_id),),
    )
    by_fqdn: dict[str, str] = {}
    by_short: dict[str, str] = {}
    by_ip: dict[str, str] = {}

    for row in cur.fetchall():
        entity_id = str(row[0])
        name = row[2]
        raw_attrs = row[3]
        attrs = json.loads(raw_attrs) if isinstance(raw_attrs, str) else dict(raw_attrs or {})

        for candidate in (attrs.get("host.name"), attrs.get("fqdn"), name):
            fqdn = normalize_fqdn(candidate) if isinstance(candidate, str) else None
            if fqdn and fqdn not in by_fqdn:
                by_fqdn[fqdn] = entity_id
            short = normalize_short_hostname(candidate) if isinstance(candidate, str) else None
            if short and short not in by_short:
                by_short[short] = entity_id

        short_attr = attrs.get("short_hostname")
        if isinstance(short_attr, str):
            short = normalize_short_hostname(short_attr)
            if short and short not in by_short:
                by_short[short] = entity_id

        for ip_candidate in (attrs.get("net.host.ip"), attrs.get("ip_address")):
            ip_norm = normalize_ip(ip_candidate) if isinstance(ip_candidate, str) else None
            if ip_norm and ip_norm not in by_ip:
                by_ip[ip_norm] = entity_id

    return by_fqdn, by_short, by_ip


def _match_host_id(
    entity: CanonicalEntity,
    by_fqdn: Mapping[str, str],
    by_short: Mapping[str, str],
    by_ip: Mapping[str, str],
) -> str | None:
    """Find a matching agent-discovered host entity UUID by FQDN, short hostname, or IP."""
    attrs = entity.attributes
    fqdn = normalize_fqdn(attrs.get("host.name"))
    if fqdn and fqdn in by_fqdn:
        return by_fqdn[fqdn]

    short = normalize_short_hostname(attrs.get("short_hostname") or attrs.get("host.name"))
    if short and short in by_short:
        return by_short[short]

    ip_norm = normalize_ip(attrs.get("net.host.ip"))
    if ip_norm and ip_norm in by_ip:
        return by_ip[ip_norm]

    return None


def _resolve_entity_uuid(
    cur: Any,
    tenant_id: UUID,
    external_id: str,
    sys_id_to_uuid: dict[str, str],
) -> str | None:
    """Resolve a canonical 'servicenow:<sys_id>' external_id to a Postgres entity UUID."""
    sys_id = (
        external_id[len("servicenow:") :]
        if external_id.startswith("servicenow:")
        else external_id
    )
    if sys_id in sys_id_to_uuid:
        return sys_id_to_uuid[sys_id]

    cur.execute(
        "SELECT id FROM entities WHERE tenant_id = %s "
        "AND (attributes->>'cmdb_sys_id' = %s OR external_id = %s)",
        (str(tenant_id), sys_id, external_id),
    )
    row = cur.fetchone()
    if row is None:
        return None
    resolved = str(row[0])
    sys_id_to_uuid[sys_id] = resolved
    return resolved


def _persist_ci_and_rel_batch(
    cur: Any,
    tenant_id: UUID,
    entities: list[CanonicalEntity],
    relationships: list[CanonicalRelationship],
) -> tuple[int, int, int]:
    """Merge/upsert CIs and upsert relationships within an active RLS transaction."""
    by_fqdn, by_short, by_ip = _build_host_lookup(cur, tenant_id)
    sys_id_to_uuid: dict[str, str] = {}
    hosts_matched = 0
    cis_created_or_updated = 0
    relationships_upserted = 0

    for entity in entities:
        sys_id = str(entity.attributes.get("cmdb_sys_id") or "")
        if not sys_id and entity.external_id.startswith("servicenow:"):
            sys_id = entity.external_id[len("servicenow:") :]

        matched_host_id = _match_host_id(entity, by_fqdn, by_short, by_ip)
        if matched_host_id is not None:
            cur.execute(
                "UPDATE entities SET attributes = attributes || %s::jsonb, "
                "last_seen_at = now() WHERE id = %s",
                (json.dumps(entity.attributes), matched_host_id),
            )
            hosts_matched += 1
            if sys_id:
                sys_id_to_uuid[sys_id] = matched_host_id
            continue

        cur.execute(
            "INSERT INTO entities (tenant_id, entity_type, external_id, name, attributes, "
            "last_seen_at) VALUES (%s, 'cmdb_ci', %s, %s, %s::jsonb, %s) "
            "ON CONFLICT (tenant_id, entity_type, external_id) DO UPDATE "
            "SET name = EXCLUDED.name, "
            "attributes = entities.attributes || EXCLUDED.attributes, "
            "last_seen_at = EXCLUDED.last_seen_at "
            "RETURNING id",
            (
                str(tenant_id),
                entity.external_id,
                entity.name,
                json.dumps(entity.attributes),
                entity.last_seen_at,
            ),
        )
        row = cur.fetchone()
        if row is not None and sys_id:
            sys_id_to_uuid[sys_id] = str(row[0])
        cis_created_or_updated += 1

    for rel in relationships:
        src_uuid = _resolve_entity_uuid(cur, tenant_id, rel.source_external_id, sys_id_to_uuid)
        dst_uuid = _resolve_entity_uuid(cur, tenant_id, rel.target_external_id, sys_id_to_uuid)
        if src_uuid is None or dst_uuid is None or src_uuid == dst_uuid:
            continue

        cur.execute(
            "INSERT INTO entity_relationships (tenant_id, source_entity_id, target_entity_id, "
            "relationship_type, confidence, source) VALUES (%s, %s, %s, %s, %s, 'servicenow') "
            "ON CONFLICT (tenant_id, source_entity_id, target_entity_id, relationship_type) "
            "DO UPDATE SET confidence = EXCLUDED.confidence, source = 'servicenow'",
            (str(tenant_id), src_uuid, dst_uuid, rel.relationship_type, rel.confidence),
        )
        relationships_upserted += 1

    return hosts_matched, cis_created_or_updated, relationships_upserted


async def sync_servicenow_cmdb(
    conn: Any,
    tenant_id: UUID,
    client: ServiceNowClient,
    *,
    connector_name: str = "servicenow-default",
) -> ServiceNowSyncResult:
    """Incrementally poll ServiceNow CMDB and merge/upsert into Postgres under tenant RLS."""
    with conn.cursor() as cur:
        cur.execute("SELECT set_config('app.tenant_id', %s, true)", (str(tenant_id),))
        cur.execute(
            "SELECT last_watermark FROM connector_watermarks "
            "WHERE tenant_id = %s AND connector_kind = %s AND connector_name = %s",
            (str(tenant_id), "servicenow", connector_name),
        )
        wm_row = cur.fetchone()
        watermark = _format_watermark(wm_row[0]) if wm_row else None

    ci_records = await client.fetch_cis(watermark=watermark)
    rel_records = await client.fetch_relationships(watermark=watermark)

    entities = [map_cmdb_ci(tenant_id, rec) for rec in ci_records if rec.get("sys_id")]
    relationships: list[CanonicalRelationship] = []
    for rec in rel_records:
        mapped = map_cmdb_rel_ci(tenant_id, rec)
        if mapped is not None:
            relationships.append(mapped)

    updated_values = [
        str(rec["sys_updated_on"]).strip()
        for rec in (*ci_records, *rel_records)
        if isinstance(rec.get("sys_updated_on"), str) and str(rec["sys_updated_on"]).strip()
    ]
    new_watermark = max(updated_values) if updated_values else watermark

    with conn.cursor() as cur:
        cur.execute("SELECT set_config('app.tenant_id', %s, true)", (str(tenant_id),))
        hosts_matched, cis_created_or_updated, relationships_upserted = _persist_ci_and_rel_batch(
            cur, tenant_id, entities, relationships
        )
        if new_watermark is not None:
            cur.execute(
                "INSERT INTO connector_watermarks (tenant_id, connector_kind, connector_name, "
                "last_watermark, last_synced_at, records_synced, updated_at) "
                "VALUES (%s, %s, %s, %s, now(), %s, now()) "
                "ON CONFLICT (tenant_id, connector_kind, connector_name) DO UPDATE "
                "SET last_watermark = EXCLUDED.last_watermark, "
                "last_synced_at = now(), "
                "records_synced = EXCLUDED.records_synced, "
                "updated_at = now()",
                (str(tenant_id), "servicenow", connector_name, new_watermark, len(entities)),
            )

    conn.commit()
    return ServiceNowSyncResult(
        cis_fetched=len(entities),
        hosts_matched=hosts_matched,
        cis_created_or_updated=cis_created_or_updated,
        relationships_upserted=relationships_upserted,
        new_watermark=new_watermark,
    )


def ingest_servicenow_webhook(
    conn: Any,
    tenant_id: UUID,
    payload: Mapping[str, Any],
) -> ServiceNowSyncResult:
    """Normalize and persist an inbound ServiceNow CMDB webhook payload under tenant RLS."""
    entities, relationships = parse_servicenow_webhook(tenant_id, payload)
    with conn.cursor() as cur:
        cur.execute("SELECT set_config('app.tenant_id', %s, true)", (str(tenant_id),))
        hosts_matched, cis_created_or_updated, relationships_upserted = _persist_ci_and_rel_batch(
            cur, tenant_id, entities, relationships
        )
    conn.commit()
    return ServiceNowSyncResult(
        cis_fetched=len(entities),
        hosts_matched=hosts_matched,
        cis_created_or_updated=cis_created_or_updated,
        relationships_upserted=relationships_upserted,
        new_watermark=None,
    )


async def sync_servicenow_changes(
    conn: Any,
    tenant_id: UUID,
    client: ServiceNowClient,
    *,
    connector_name: str = "servicenow-default",
    watermark: str | None = None,
    limit: int | None = None,
    max_pages: int | None = None,
) -> ServiceNowChangeSyncResult:
    """Incrementally poll ServiceNow change_request rows into change_events under RLS."""
    with conn.cursor() as cur:
        cur.execute("SELECT set_config('app.tenant_id', %s, true)", (str(tenant_id),))
        cur.execute(
            "SELECT last_watermark FROM connector_watermarks "
            "WHERE tenant_id = %s AND connector_kind = %s AND connector_name = %s",
            (str(tenant_id), "servicenow_changes", connector_name),
        )
        wm_row = cur.fetchone()
        persisted_watermark = _format_watermark(wm_row[0]) if wm_row else None

    effective_watermark = watermark if watermark is not None else persisted_watermark
    rows = await client.fetch_changes(
        watermark=effective_watermark,
        limit=limit,
        max_pages=max_pages,
    )

    page_size = min(limit or client.config.page_limit, 1000)
    page_cap = max_pages or client.config.max_pages
    truncated = len(rows) >= page_size * page_cap

    events: list[dict[str, Any]] = []
    skipped = 0
    for row in rows:
        mapped = map_change_request_to_change_event(row)
        if mapped is None:
            skipped += 1
            continue
        events.append(mapped)

    updated_values = [
        str(row["sys_updated_on"]).strip()
        for row in rows
        if isinstance(row.get("sys_updated_on"), str) and str(row["sys_updated_on"]).strip()
    ]
    new_watermark = (
        effective_watermark
        if truncated
        else (max(updated_values) if updated_values else effective_watermark)
    )

    inserted = 0
    updated = 0
    with conn.cursor() as cur:
        cur.execute("SELECT set_config('app.tenant_id', %s, true)", (str(tenant_id),))
        for event in events:
            cur.execute(
                "INSERT INTO change_events ("
                "tenant_id, event_type, title, version, source, "
                "actor, environment, occurred_at, metadata"
                ") VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s::jsonb) "
                "ON CONFLICT (tenant_id, source, (metadata->>'sys_id')) "
                "WHERE source = 'servicenow' AND metadata ? 'sys_id' "
                "DO UPDATE SET "
                "event_type = EXCLUDED.event_type, "
                "title = EXCLUDED.title, "
                "version = EXCLUDED.version, "
                "actor = EXCLUDED.actor, "
                "environment = EXCLUDED.environment, "
                "occurred_at = EXCLUDED.occurred_at, "
                "metadata = EXCLUDED.metadata "
                "RETURNING (xmax = 0)",
                (
                    str(tenant_id),
                    event["event_type"],
                    event["title"],
                    event["version"],
                    event["source"],
                    event["actor"],
                    event["environment"],
                    event["occurred_at"],
                    json.dumps(event["metadata"]),
                ),
            )
            res = cur.fetchone()
            if res is None or bool(res[0]):
                inserted += 1
            else:
                updated += 1

        if not truncated and new_watermark is not None:
            cur.execute(
                "INSERT INTO connector_watermarks (tenant_id, connector_kind, connector_name, "
                "last_watermark, last_synced_at, records_synced, updated_at) "
                "VALUES (%s, %s, %s, %s, now(), %s, now()) "
                "ON CONFLICT (tenant_id, connector_kind, connector_name) DO UPDATE "
                "SET last_watermark = EXCLUDED.last_watermark, "
                "last_synced_at = now(), "
                "records_synced = EXCLUDED.records_synced, "
                "updated_at = now()",
                (str(tenant_id), "servicenow_changes", connector_name, new_watermark, len(events)),
            )

    conn.commit()
    return ServiceNowChangeSyncResult(
        fetched=len(rows),
        inserted=inserted,
        updated=updated,
        skipped=skipped,
        new_watermark=new_watermark,
        truncated=truncated,
    )
