"""Tests for weighted entity resolution, source-of-truth precedence, and merge/split."""

from __future__ import annotations

import json
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

import pytest
from connectors.canonical.models import CanonicalEntity
from connectors.resolution.matcher import score_entity_match
from connectors.resolution.precedence import (
    DEFAULT_SOURCE_PRECEDENCE,
    authority_policy_enabled,
    merge_attributes,
    resolve_attributes_with_provenance,
)
from connectors.resolution.service import EntityResolutionService


class InMemoryResolutionCursor:
    """Minimal Postgres-compatible cursor mock for EntityResolutionService unit tests."""

    def __init__(self) -> None:
        self.entities: dict[str, dict[str, Any]] = {}
        self.source_records: dict[tuple[str, str, str], dict[str, Any]] = {}
        self.merge_links: dict[str, dict[str, Any]] = {}
        self.candidates: dict[tuple[str, str, str], dict[str, Any]] = {}
        self.authority_policies: dict[tuple[str, str, str], dict[str, Any]] = {}
        self.manual_overrides: list[dict[str, Any]] = []
        self.attribute_conflicts: dict[tuple[str, str, str], dict[str, Any]] = {}
        self._results: list[tuple[Any, ...]] = []

    def execute(self, sql: str, params: tuple[Any, ...] = ()) -> None:
        normalized = " ".join(sql.split())
        self._results = []

        if normalized.startswith("SELECT set_config"):
            return

        if normalized.startswith(
            "SELECT id, entity_type, external_id, name, attributes FROM entities"
        ):
            tenant_id = str(params[0])
            self._results = [
                (
                    row["id"],
                    row["entity_type"],
                    row["external_id"],
                    row["name"],
                    row["attributes"],
                )
                for row in self.entities.values()
                if row["tenant_id"] == tenant_id
            ]
            return

        if normalized.startswith(
            "SELECT id, attributes FROM entities WHERE tenant_id = %s AND id = %s"
        ):
            tenant_id, entity_id = str(params[0]), str(params[1])
            row = self.entities.get(entity_id)
            if row and row["tenant_id"] == tenant_id:
                self._results = [(row["id"], row["attributes"])]
            return

        if normalized.startswith("INSERT INTO entities"):
            tenant_id, entity_type, external_id, name, attrs_json, last_seen_at = params
            attrs = json.loads(attrs_json) if isinstance(attrs_json, str) else dict(attrs_json)
            existing = next(
                (
                    r
                    for r in self.entities.values()
                    if r["tenant_id"] == str(tenant_id)
                    and r["entity_type"] == entity_type
                    and r["external_id"] == external_id
                ),
                None,
            )
            if existing is not None:
                existing["name"] = name
                existing["attributes"] = attrs
                existing["last_seen_at"] = last_seen_at
                self._results = [(existing["id"],)]
            else:
                new_id = str(uuid4())
                self.entities[new_id] = {
                    "id": new_id,
                    "tenant_id": str(tenant_id),
                    "entity_type": entity_type,
                    "external_id": external_id,
                    "name": name,
                    "attributes": attrs,
                    "last_seen_at": last_seen_at,
                }
                self._results = [(new_id,)]
            return

        if normalized.startswith("UPDATE entities SET attributes = %s::jsonb"):
            attrs_json, last_seen_at, tenant_id, entity_id = params
            row = self.entities[str(entity_id)]
            assert row["tenant_id"] == str(tenant_id)
            row["attributes"] = json.loads(attrs_json)
            row["last_seen_at"] = last_seen_at
            return

        if normalized.startswith("INSERT INTO entity_source_records"):
            (
                tenant_id,
                entity_id,
                source_system,
                source_instance_id,
                source_type,
                external_id,
                name,
                attrs_json,
                last_seen_at,
                source_event_time,
                observed_time,
                collected_time,
                ingested_time,
            ) = params
            attrs = json.loads(attrs_json) if isinstance(attrs_json, str) else dict(attrs_json)
            if source_instance_id is not None:
                key = (str(tenant_id), str(source_instance_id), str(external_id))
            else:
                key = (str(tenant_id), str(source_system), str(external_id))
            rec_id = self.source_records.get(key, {}).get("id") or str(uuid4())
            self.source_records[key] = {
                "id": rec_id,
                "tenant_id": str(tenant_id),
                "entity_id": str(entity_id),
                "source_system": str(source_system),
                "source_instance_id": source_instance_id,
                "source_type": source_type,
                "external_id": str(external_id),
                "name": str(name),
                "attributes": attrs,
                "last_seen_at": last_seen_at,
                "source_event_time": source_event_time,
                "observed_time": observed_time,
                "collected_time": collected_time,
                "ingested_time": ingested_time,
            }
            self._results = [(rec_id,)]
            return

        if normalized.startswith(
            "SELECT source_system, external_id, name, attributes, last_seen_at "
            "FROM entity_source_records"
        ):
            tenant_id, entity_id = str(params[0]), str(params[1])
            self._results = [
                (
                    r["source_system"],
                    r["external_id"],
                    r["name"],
                    r["attributes"],
                    r["last_seen_at"],
                )
                for r in self.source_records.values()
                if r["tenant_id"] == tenant_id and r["entity_id"] == entity_id
            ]
            return

        if normalized.startswith(
            "SELECT source_system, external_id, name, attributes, last_seen_at, "
            "source_instance_id"
        ):
            tenant_id, entity_id = str(params[0]), str(params[1])
            self._results = [
                (
                    r["source_system"],
                    r["external_id"],
                    r["name"],
                    r["attributes"],
                    r["last_seen_at"],
                    r.get("source_instance_id"),
                    r.get("source_type"),
                    r.get("source_event_time"),
                    r.get("observed_time"),
                    r.get("collected_time"),
                    r.get("ingested_time"),
                )
                for r in self.source_records.values()
                if r["tenant_id"] == tenant_id and r["entity_id"] == entity_id
            ]
            return

        if normalized.startswith(
            "SELECT entity_type FROM entities WHERE tenant_id = %s AND id = %s"
        ):
            tenant_id, entity_id = str(params[0]), str(params[1])
            row = self.entities.get(entity_id)
            if row and row["tenant_id"] == tenant_id:
                self._results = [(row["entity_type"],)]
            return

        if normalized.startswith(
            "SELECT attribute_name, authorities, max_age_seconds, stale_fallback, enabled "
            "FROM attribute_authority_policies"
        ):
            tenant_id, entity_type = str(params[0]), str(params[1])
            self._results = [
                (
                    p["attribute_name"],
                    p["authorities"],
                    p["max_age_seconds"],
                    p["stale_fallback"],
                    p["enabled"],
                )
                for p in self.authority_policies.values()
                if p["tenant_id"] == tenant_id
                and p["entity_type"] == entity_type
                and p.get("enabled", True)
            ]
            return

        if normalized.startswith(
            "SELECT id, attribute_name, override_value, actor, reason, expires_at, revoked_at "
            "FROM attribute_manual_overrides"
        ):
            tenant_id, entity_id = str(params[0]), str(params[1])
            now_dt = datetime.now(UTC)
            self._results = [
                (
                    o["id"],
                    o["attribute_name"],
                    o["override_value"],
                    o["actor"],
                    o["reason"],
                    o.get("expires_at"),
                    o.get("revoked_at"),
                )
                for o in self.manual_overrides
                if o["tenant_id"] == tenant_id
                and o["entity_id"] == entity_id
                and o.get("revoked_at") is None
                and (o.get("expires_at") is None or o["expires_at"] > now_dt)
            ]
            return

        if normalized.startswith("INSERT INTO attribute_conflicts"):
            (
                tenant_id,
                entity_id,
                attribute_name,
                winning_value_json,
                winning_source_instance_id,
                resolution_reason,
                competing_assertions_json,
                status,
            ) = params
            key = (str(tenant_id), str(entity_id), str(attribute_name))
            self.attribute_conflicts[key] = {
                "tenant_id": str(tenant_id),
                "entity_id": str(entity_id),
                "attribute_name": str(attribute_name),
                "winning_value": json.loads(winning_value_json),
                "winning_source_instance_id": winning_source_instance_id,
                "resolution_reason": resolution_reason,
                "competing_assertions": json.loads(competing_assertions_json),
                "status": status,
            }
            return

        if normalized.startswith(
            "UPDATE entity_source_records SET entity_id = %s "
            "WHERE tenant_id = %s AND entity_id = %s"
        ):
            new_entity_id, tenant_id, old_entity_id = str(params[0]), str(params[1]), str(params[2])
            for r in self.source_records.values():
                if r["tenant_id"] == tenant_id and r["entity_id"] == old_entity_id:
                    r["entity_id"] = new_entity_id
            return

        if normalized.startswith(
            "UPDATE entity_source_records SET entity_id = %s WHERE tenant_id = %s AND id = %s"
        ):
            new_entity_id, tenant_id, rec_id = str(params[0]), str(params[1]), str(params[2])
            for r in self.source_records.values():
                if r["tenant_id"] == tenant_id and r["id"] == rec_id:
                    r["entity_id"] = new_entity_id
            return

        if normalized.startswith("INSERT INTO entity_merge_links"):
            (
                tenant_id,
                canonical_entity_id,
                merged_entity_id,
                source_system,
                confidence,
                signals_json,
                resolved_by,
            ) = params
            link_id = str(uuid4())
            self.merge_links[link_id] = {
                "id": link_id,
                "tenant_id": str(tenant_id),
                "canonical_entity_id": str(canonical_entity_id),
                "merged_entity_id": str(merged_entity_id),
                "source_system": str(source_system),
                "confidence": float(confidence),
                "match_signals": json.loads(signals_json),
                "status": "active",
                "resolved_by": str(resolved_by),
                "split_at": None,
            }
            self._results = [(link_id,)]
            return

        if normalized.startswith(
            "SELECT id, canonical_entity_id, merged_entity_id, source_system, status "
            "FROM entity_merge_links"
        ):
            tenant_id, link_id = str(params[0]), str(params[1])
            link = self.merge_links.get(link_id)
            if link and link["tenant_id"] == tenant_id:
                self._results = [
                    (
                        link["id"],
                        link["canonical_entity_id"],
                        link["merged_entity_id"],
                        link["source_system"],
                        link["status"],
                    )
                ]
            return

        if normalized.startswith("UPDATE entity_merge_links SET status = 'split'"):
            resolved_by, tenant_id, link_id = str(params[0]), str(params[1]), str(params[2])
            link = self.merge_links[link_id]
            assert link["tenant_id"] == tenant_id
            link["status"] = "split"
            link["resolved_by"] = resolved_by
            link["split_at"] = datetime.now(UTC)
            return

        if normalized.startswith("INSERT INTO entity_resolution_candidates"):
            tenant_id, source_id, target_id, confidence, signals_json = params
            key = (str(tenant_id), str(source_id), str(target_id))
            cand_id = self.candidates.get(key, {}).get("id") or str(uuid4())
            self.candidates[key] = {
                "id": cand_id,
                "tenant_id": str(tenant_id),
                "source_entity_id": str(source_id),
                "target_entity_id": str(target_id),
                "confidence": float(confidence),
                "match_signals": json.loads(signals_json),
                "status": "pending",
                "reviewed_by": None,
            }
            self._results = [(cand_id,)]
            return

        if normalized.startswith("SELECT id, source_entity_id, target_entity_id, confidence"):
            tenant_id, status = str(params[0]), str(params[1])
            self._results = [
                (
                    c["id"],
                    c["source_entity_id"],
                    c["target_entity_id"],
                    c["confidence"],
                    c["match_signals"],
                    c["status"],
                    c["reviewed_by"],
                )
                for c in self.candidates.values()
                if c["tenant_id"] == tenant_id and c["status"] == status
            ]
            return

        if normalized.startswith("UPDATE entity_resolution_candidates SET status = 'merged'"):
            reviewed_by, tenant_id, left_id, right_id = (
                str(params[0]),
                str(params[1]),
                str(params[2]),
                str(params[3]),
            )
            for c in self.candidates.values():
                if c["tenant_id"] == tenant_id and {
                    c["source_entity_id"],
                    c["target_entity_id"],
                } == {left_id, right_id}:
                    c["status"] = "merged"
                    c["reviewed_by"] = reviewed_by
            return

        if normalized.startswith(
            "UPDATE entity_source_records SET entity_id = %s WHERE id = %s"
        ):
            new_entity_id, rec_id = str(params[0]), str(params[1])
            for r in self.source_records.values():
                if r["id"] == rec_id:
                    r["entity_id"] = new_entity_id
            return

        if normalized.startswith(
            "SELECT id, external_id, name, attributes, last_seen_at FROM entity_source_records"
        ):
            tenant_id, entity_id, source_system = str(params[0]), str(params[1]), str(params[2])
            self._results = [
                (r["id"], r["external_id"], r["name"], r["attributes"], r["last_seen_at"])
                for r in self.source_records.values()
                if r["tenant_id"] == tenant_id
                and r["entity_id"] == entity_id
                and r["source_system"] == source_system
            ]
            return

        raise AssertionError(f"Unhandled SQL in mock cursor: {normalized}")

    def fetchone(self) -> tuple[Any, ...] | None:
        return self._results[0] if self._results else None

    def fetchall(self) -> list[tuple[Any, ...]]:
        return list(self._results)


def _entity(
    tenant_id: UUID,
    source: str,
    ext_id: str,
    name: str,
    attrs: dict[str, Any],
    entity_type: str = "host",
) -> CanonicalEntity:
    return CanonicalEntity(
        tenant_id=tenant_id,
        source_system=source,
        external_id=ext_id,
        entity_type=entity_type,
        name=name,
        attributes=attrs,
    )


def test_score_entity_match_tiers() -> None:
    tid = uuid4()
    base = _entity(
        tid,
        "agent",
        "agent:1",
        "web-01.prod.internal",
        {
            "host.name": "web-01.prod.internal",
            "net.host.ip": "10.20.1.10",
            "serial_number": "SN-998877",
            "cloud.instance.id": "i-0abc1234",
        },
    )

    same_serial = _entity(
        tid, "servicenow", "sn:1", "different-name", {"serial_number": "sn-998877"}
    )
    assert score_entity_match(base, same_serial).confidence == pytest.approx(1.0)

    same_cloud = _entity(
        tid, "dynatrace", "dt:1", "other", {"cloud.instance.id": "i-0abc1234"}
    )
    assert score_entity_match(base, same_cloud).confidence == pytest.approx(1.0)

    same_fqdn = _entity(
        tid, "dynatrace", "dt:2", "WEB-01.PROD.INTERNAL.", {"host.name": "WEB-01.PROD.INTERNAL."}
    )
    assert score_entity_match(base, same_fqdn).confidence == pytest.approx(0.90)

    same_ip_short = _entity(
        tid,
        "manageengine",
        "me:1",
        "web-01",
        {"host.name": "web-01", "net.host.ip": "10.20.1.10"},
    )
    assert score_entity_match(base, same_ip_short).confidence == pytest.approx(0.85)

    same_short_only = _entity(
        tid,
        "manageengine",
        "me:2",
        "web-01",
        {"short_hostname": "web-01", "net.host.ip": "10.99.9.9"},
    )
    assert score_entity_match(base, same_short_only).confidence == pytest.approx(0.65)

    no_match = _entity(
        tid,
        "manageengine",
        "me:3",
        "db-99.prod.internal",
        {"host.name": "db-99.prod.internal", "net.host.ip": "10.99.9.9"},
    )
    assert score_entity_match(base, no_match).confidence < 0.60


def test_merge_attributes_precedence_and_per_field_override() -> None:
    assert DEFAULT_SOURCE_PRECEDENCE == ("servicenow", "dynatrace", "manageengine", "agent")

    records = [
        ("agent", {"host.name": "web-01", "os.type": "linux", "cpu_cores": 8}),
        ("manageengine", {"host.name": "web-01.me", "os.type": "RHEL 9", "vendor": "Dell"}),
        ("dynatrace", {"host.name": "web-01.dt", "dt_entity_id": "HOST-123"}),
        ("servicenow", {"host.name": "web-01.prod.internal", "owner_group": "SRE-Core"}),
    ]

    merged = merge_attributes(records)
    assert merged["host.name"] == "web-01.prod.internal"
    assert merged["os.type"] == "RHEL 9"
    assert merged["vendor"] == "Dell"
    assert merged["dt_entity_id"] == "HOST-123"
    assert merged["owner_group"] == "SRE-Core"
    assert merged["cpu_cores"] == 8

    custom = merge_attributes(
        records,
        field_precedence={"os.type": ("agent", "manageengine")},
    )
    assert custom["os.type"] == "linux"
    assert custom["host.name"] == "web-01.prod.internal"


def test_resolution_service_auto_merge_review_queue_and_manual_split() -> None:
    tid = uuid4()
    cur = InMemoryResolutionCursor()
    svc = EntityResolutionService()

    # 1. Seed initial agent entity
    agent_ent = _entity(
        tid,
        "agent",
        "agent:web-01",
        "web-01.prod.internal",
        {"host.name": "web-01.prod.internal", "net.host.ip": "10.20.1.10", "os.type": "linux"},
    )
    r1 = svc.resolve_entity(cur, tid, agent_ent)
    assert r1.action == "created"
    canonical_id = r1.canonical_entity_id

    # 2. ServiceNow CI with matching FQDN (0.90 >= 0.85) -> auto-merge + precedence wins
    sn_ent = _entity(
        tid,
        "servicenow",
        "servicenow:sn-1",
        "web-01.prod.internal",
        {
            "host.name": "web-01.prod.internal",
            "cmdb_sys_id": "sn-1",
            "owner_group": "Platform",
            "os.type": "RedHat Enterprise Linux",
        },
        entity_type="cmdb_ci",
    )
    r2 = svc.resolve_entity(cur, tid, sn_ent)
    assert r2.action == "auto_merged"
    assert r2.canonical_entity_id == canonical_id
    assert r2.confidence == pytest.approx(0.90)
    assert cur.entities[canonical_id]["attributes"]["os.type"] == "RedHat Enterprise Linux"
    assert cur.entities[canonical_id]["attributes"]["owner_group"] == "Platform"
    assert len(cur.source_records) == 2

    # 3. ManageEngine device with short hostname only (0.65 in [0.60, 0.85)) -> review queue
    me_ent = _entity(
        tid,
        "manageengine",
        "manageengine:me-99",
        "web-01",
        {"short_hostname": "web-01", "net.host.ip": "10.88.1.5", "vendor": "Cisco"},
    )
    r3 = svc.resolve_entity(cur, tid, me_ent)
    assert r3.action == "queued_for_review"
    assert r3.confidence == pytest.approx(0.65)
    pending = svc.list_candidates(cur, tid, status="pending")
    assert len(pending) == 1
    assert pending[0]["target_entity_id"] == canonical_id

    # 4. Manual merge of the queued candidate
    merge_res = svc.manual_merge(
        cur, tid, canonical_id, r3.canonical_entity_id, reviewed_by="admin@acme.test"
    )
    assert merge_res["status"] == "active"
    assert svc.list_candidates(cur, tid, status="pending") == []
    assert cur.entities[canonical_id]["attributes"]["vendor"] == "Cisco"

    # 5. Manual split restores unmerged ManageEngine entity & removes its attributes from canonical
    split_res = svc.manual_split(cur, tid, merge_res["link_id"], reviewed_by="admin@acme.test")
    assert split_res["status"] == "split"
    restored_id = split_res["restored_entity_id"]
    assert restored_id != canonical_id
    assert cur.entities[restored_id]["attributes"]["vendor"] == "Cisco"
    assert "vendor" not in cur.entities[canonical_id]["attributes"]


def test_authority_policy_default_off_rollback_parity(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("AUTHORITY_POLICY_ENABLED", raising=False)
    assert authority_policy_enabled() is False

    ref = datetime(2026, 12, 15, 12, 0, 0, tzinfo=UTC)
    records = [
        {
            "source_system": "agent",
            "source_type": "agent",
            "source_instance_id": "inst-agent-1",
            "observed_time": ref,
            "attributes": {"owner_group": "Agent-Fallback"},
        },
        {
            "source_system": "servicenow",
            "source_type": "servicenow",
            "source_instance_id": "inst-sn-1",
            "observed_time": ref - timedelta(hours=48),
            "attributes": {"owner_group": "CMDB-Owner"},
        },
    ]
    policy = {
        "owner_group": {"authorities": ["inst-agent-1", "servicenow"], "max_age_seconds": 3600}
    }

    merged = merge_attributes(records, authority_policy=policy, now=ref)
    assert merged["owner_group"] == "CMDB-Owner"


def test_authority_policy_enabled_fresh_winner_and_stale_fallback(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("AUTHORITY_POLICY_ENABLED", "true")
    assert authority_policy_enabled() is True

    ref = datetime(2026, 12, 15, 12, 0, 0, tzinfo=UTC)
    policy = {
        "os.type": {"authorities": ["inst-sn-prod", "dynatrace", "agent"], "max_age_seconds": 600},
        "owner_group": {"authorities": ["inst-sn-prod", "servicenow"]},
    }

    # Policy on with None falls back cleanly to DEFAULT_SOURCE_PRECEDENCE
    fallback_merged = merge_attributes(
        [
            {"source_system": "agent", "attributes": {"owner_group": "Ops"}},
            {"source_system": "servicenow", "attributes": {"owner_group": "Platform"}},
        ],
        authority_policy=None,
        now=ref,
    )
    assert fallback_merged["owner_group"] == "Platform"

    # Fresh lower-ranked source beats stale higher-ranked source
    records = [
        {
            "source_system": "servicenow",
            "source_type": "servicenow",
            "source_instance_id": "inst-sn-prod",
            "observed_time": ref - timedelta(seconds=1200),
            "attributes": {"os.type": "RHEL-Stale", "owner_group": "SRE-Prod"},
        },
        {
            "source_system": "dynatrace",
            "source_type": "dynatrace",
            "source_instance_id": "inst-dt-1",
            "observed_time": ref - timedelta(seconds=120),
            "attributes": {"os.type": "RHEL-Fresh"},
        },
    ]
    merged = merge_attributes(records, authority_policy=policy, now=ref)
    assert merged["os.type"] == "RHEL-Fresh"
    assert merged["owner_group"] == "SRE-Prod"


def test_authority_policy_deterministic_tie_breaking(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("AUTHORITY_POLICY_ENABLED", "true")
    ref = datetime(2026, 12, 15, 12, 0, 0, tzinfo=UTC)
    policy = {"env": {"authorities": ["servicenow"], "max_age_seconds": 3600}}

    # Same rank -> latest observed_time wins
    r_obs = merge_attributes(
        [
            {
                "source_system": "servicenow",
                "source_instance_id": "00000000-0000-0000-0000-000000000001",
                "observed_time": ref - timedelta(seconds=300),
                "ingested_time": ref - timedelta(seconds=10),
                "attributes": {"env": "older-obs"},
            },
            {
                "source_system": "servicenow",
                "source_instance_id": "00000000-0000-0000-0000-000000000002",
                "observed_time": ref - timedelta(seconds=60),
                "ingested_time": ref - timedelta(seconds=30),
                "attributes": {"env": "newer-obs"},
            },
        ],
        authority_policy=policy,
        now=ref,
    )
    assert r_obs["env"] == "newer-obs"

    # Same rank + observed_time -> latest ingested_time wins
    same_obs = ref - timedelta(seconds=60)
    r_ing = merge_attributes(
        [
            {
                "source_system": "servicenow",
                "source_instance_id": "00000000-0000-0000-0000-000000000001",
                "observed_time": same_obs,
                "ingested_time": ref - timedelta(seconds=50),
                "attributes": {"env": "older-ing"},
            },
            {
                "source_system": "servicenow",
                "source_instance_id": "00000000-0000-0000-0000-000000000002",
                "observed_time": same_obs,
                "ingested_time": ref - timedelta(seconds=5),
                "attributes": {"env": "newer-ing"},
            },
        ],
        authority_policy=policy,
        now=ref,
    )
    assert r_ing["env"] == "newer-ing"

    # Same rank + observed_time + ingested_time -> smallest source_instance_id wins
    same_ing = ref - timedelta(seconds=5)
    r_id = merge_attributes(
        [
            {
                "source_system": "servicenow",
                "source_instance_id": "00000000-0000-0000-0000-00000000000b",
                "observed_time": same_obs,
                "ingested_time": same_ing,
                "attributes": {"env": "id-b"},
            },
            {
                "source_system": "servicenow",
                "source_instance_id": "00000000-0000-0000-0000-00000000000a",
                "observed_time": same_obs,
                "ingested_time": same_ing,
                "attributes": {"env": "id-a"},
            },
        ],
        authority_policy=policy,
        now=ref,
    )
    assert r_id["env"] == "id-a"


def test_resolve_attributes_stale_fallback_modes_and_conflicts(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("AUTHORITY_POLICY_ENABLED", "true")
    ref = datetime(2026, 12, 15, 12, 0, 0, tzinfo=UTC)
    records = [
        {
            "source_system": "servicenow",
            "source_type": "servicenow",
            "source_instance_id": "inst-sn-1",
            "external_id": "ci-1",
            "observed_time": ref - timedelta(hours=2),
            "attributes": {"owner_group": "Stale-CMDB", "env": "prod", "tier": "t1"},
        },
        {
            "source_system": "dynatrace",
            "source_type": "dynatrace",
            "source_instance_id": "inst-dt-1",
            "external_id": "dt-1",
            "observed_time": ref - timedelta(minutes=2),
            "attributes": {"owner_group": "Fresh-DT"},
        },
        {
            "source_system": "agent",
            "source_type": "agent",
            "source_instance_id": "inst-ag-1",
            "external_id": "ag-1",
            "observed_time": ref - timedelta(hours=3),
            "attributes": {"env": "staging", "tier": "t2"},
        },
    ]
    policy = {
        "owner_group": {
            "authorities": ["inst-sn-1", "inst-dt-1"],
            "max_age_seconds": 600,
            "stale_fallback": "allow_lower_rank_if_fresh",
        },
        "env": {
            "authorities": ["inst-sn-1", "inst-ag-1"],
            "max_age_seconds": 600,
            "stale_fallback": "keep_last_known",
        },
        "tier": {
            "authorities": ["inst-sn-1", "inst-ag-1"],
            "max_age_seconds": 600,
            "stale_fallback": "mark_unknown",
        },
    }

    merged, resolutions, conflicts = resolve_attributes_with_provenance(
        records, authority_policy=policy, now=ref
    )
    assert merged["owner_group"] == "Fresh-DT"
    assert resolutions["owner_group"]["resolution_reason"] == "stale_fallback_lower_rank_fresh"
    assert merged["env"] == "prod"
    assert resolutions["env"]["resolution_reason"] == "stale_fallback_keep_last_known"
    assert "tier" not in merged
    assert resolutions["tier"]["resolution_reason"] == "stale_fallback_mark_unknown"

    conflict_by_attr = {c["attribute_name"]: c for c in conflicts}
    assert set(conflict_by_attr) == {"owner_group", "env", "tier"}
    assert len(conflict_by_attr["owner_group"]["competing_assertions"]) == 2
    assert len(conflict_by_attr["tier"]["competing_assertions"]) == 2


def test_resolve_attributes_manual_override_precedence_and_expiry(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("AUTHORITY_POLICY_ENABLED", "true")
    ref = datetime(2026, 12, 15, 12, 0, 0, tzinfo=UTC)
    records = [
        {
            "source_system": "servicenow",
            "source_instance_id": "inst-sn-1",
            "observed_time": ref,
            "attributes": {"owner_group": "CMDB-Team", "env": "prod"},
        },
        {
            "source_system": "dynatrace",
            "source_instance_id": "inst-dt-1",
            "observed_time": ref,
            "attributes": {"owner_group": "DT-Team"},
        },
    ]
    overrides = {
        "owner_group": {
            "id": "ovr-1",
            "override_value": "Manual-SRE",
            "actor": "admin@acme.test",
            "reason": "Incident escalation",
            "expires_at": ref + timedelta(hours=4),
        },
        "env": {
            "id": "ovr-2",
            "override_value": "dr",
            "actor": "admin@acme.test",
            "reason": "Expired drill",
            "expires_at": ref - timedelta(minutes=1),
        },
    }

    merged, resolutions, conflicts = resolve_attributes_with_provenance(
        records, manual_overrides=overrides, now=ref
    )
    assert merged["owner_group"] == "Manual-SRE"
    assert resolutions["owner_group"]["resolution_reason"] == "manual_override"
    assert merged["env"] == "prod"
    assert len(conflicts) == 1
    assert conflicts[0]["status"] == "overridden"


def test_resolution_service_persists_instance_provenance_and_conflicts() -> None:
    cur = InMemoryResolutionCursor()
    svc = EntityResolutionService()
    tid = uuid4()
    inst_sn = uuid4()
    inst_dt = uuid4()
    obs_time = datetime(2026, 12, 15, 11, 55, 0, tzinfo=UTC)

    sn_entity = CanonicalEntity(
        tenant_id=tid,
        source_system="servicenow",
        source_instance_id=inst_sn,
        source_type="servicenow",
        external_id="sn:ci:101",
        entity_type="cmdb_ci",
        name="app-01.prod.internal",
        attributes={"host.name": "app-01.prod.internal", "owner_group": "Platform"},
        source_event_time=obs_time - timedelta(seconds=10),
        observed_time=obs_time,
        collected_time=obs_time + timedelta(seconds=2),
        ingested_time=obs_time + timedelta(seconds=5),
    )
    dt_entity = CanonicalEntity(
        tenant_id=tid,
        source_system="dynatrace",
        source_instance_id=inst_dt,
        source_type="dynatrace",
        external_id="dt:HOST-101",
        entity_type="host",
        name="app-01.prod.internal",
        attributes={"host.name": "app-01.prod.internal", "owner_group": "AppOps"},
        observed_time=obs_time,
    )

    res1 = svc.resolve_entity(cur, tid, sn_entity)
    assert res1.action == "created"
    res2 = svc.resolve_entity(cur, tid, dt_entity)
    assert res2.action == "auto_merged"
    assert len(cur.source_records) == 2

    sn_key = (str(tid), str(inst_sn), "sn:ci:101")
    assert cur.source_records[sn_key]["source_instance_id"] == str(inst_sn)
    assert cur.source_records[sn_key]["observed_time"] == obs_time

    conflict_key = (str(tid), res1.canonical_entity_id, "owner_group")
    assert conflict_key in cur.attribute_conflicts
    assert cur.attribute_conflicts[conflict_key]["winning_value"] == "Platform"
    assert len(cur.attribute_conflicts[conflict_key]["competing_assertions"]) == 2
