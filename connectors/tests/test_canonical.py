"""Tests for canonical OTel-aligned models and ServiceNow CI/relationship mapping."""

from __future__ import annotations

from datetime import UTC, datetime
from uuid import uuid4

import pytest
from connectors.canonical.models import (
    CanonicalAlert,
    CanonicalEntity,
    CanonicalRelationship,
    CanonicalTicket,
    is_routable_ip,
    normalize_fqdn,
    normalize_ip,
    normalize_short_hostname,
)
from connectors.servicenow.mapper import (
    map_cmdb_ci,
    map_cmdb_rel_ci,
    parse_servicenow_webhook,
)
from pydantic import ValidationError


def test_normalization_helpers() -> None:
    assert normalize_fqdn("  Web-01.Prod.Example.COM. ") == "web-01.prod.example.com"
    assert normalize_fqdn("") is None
    assert normalize_fqdn(None) is None

    assert normalize_short_hostname("Web-01.Prod.Example.COM.") == "web-01"
    assert normalize_short_hostname("  DB01  ") == "db01"
    assert normalize_short_hostname("   ") is None

    assert is_routable_ip("10.20.30.40") is True
    assert is_routable_ip("2001:db8::1") is True
    assert is_routable_ip("127.0.0.1") is False
    assert is_routable_ip("::1") is False
    assert is_routable_ip("0.0.0.0") is False
    assert is_routable_ip("not-an-ip") is False

    assert normalize_ip(" 10.20.30.40 ") == "10.20.30.40"
    assert normalize_ip("127.0.0.1") is None
    assert normalize_ip("::1") is None


def test_canonical_entity_otel_attributes() -> None:
    tenant_id = uuid4()
    entity = CanonicalEntity(
        tenant_id=tenant_id,
        source_system="agent",
        external_id="host-01",
        entity_type="host",
        name="Web-01.Prod.Example.COM.",
        attributes={
            "host.name": "Web-01.Prod.Example.COM.",
            "host.id": "host-01",
            "net.host.ip": "10.0.1.15",
            "service.name": "checkout-api",
        },
        last_seen_at=datetime(2026, 12, 5, 12, 0, tzinfo=UTC),
    )

    assert entity.attributes["host.name"] == "web-01.prod.example.com"
    assert entity.attributes["host.id"] == "host-01"
    assert entity.attributes["net.host.ip"] == "10.0.1.15"
    assert entity.attributes["service.name"] == "checkout-api"

    # Loopback IP should be stripped from net.host.ip during normalization
    loopback_entity = CanonicalEntity(
        tenant_id=tenant_id,
        source_system="agent",
        external_id="host-02",
        entity_type="host",
        name="localhost",
        attributes={"net.host.ip": "127.0.0.1"},
    )
    assert "net.host.ip" not in loopback_entity.attributes


def test_canonical_relationship_alert_and_ticket_validation() -> None:
    tenant_id = uuid4()
    rel = CanonicalRelationship(
        tenant_id=tenant_id,
        source_system="servicenow",
        source_external_id="servicenow:ci-1",
        target_external_id="servicenow:ci-2",
        relationship_type="runs_on",
        confidence=0.95,
    )
    assert rel.confidence == 0.95
    dumped = rel.model_dump(mode="json")
    assert dumped["tenant_id"] == str(tenant_id)
    assert dumped["relationship_type"] == "runs_on"

    with pytest.raises(ValidationError):
        CanonicalRelationship(
            tenant_id=tenant_id,
            source_system="servicenow",
            source_external_id="a",
            target_external_id="b",
            relationship_type="depends_on",
            confidence=1.5,
        )

    alert = CanonicalAlert(
        tenant_id=tenant_id,
        source_system="zenvora",
        external_id="alert-1",
        title="High CPU on web-01",
        severity="critical",
        status="firing",
        entity_external_id="host-01",
        metric_name="system.cpu.utilization",
        value=0.98,
        threshold=0.90,
        fired_at=datetime(2026, 12, 5, 12, 5, tzinfo=UTC),
    )
    assert alert.severity == "critical"

    ticket = CanonicalTicket(
        tenant_id=tenant_id,
        source_system="servicenow",
        external_id="INC0010001",
        title="Database latency spike",
        status="open",
        priority="p1",
        ci_external_id="servicenow:ci-2",
    )
    assert ticket.external_id == "INC0010001"


def test_servicenow_cmdb_ci_and_rel_mapping_tracer() -> None:
    tenant_id = uuid4()
    ci_record = {
        "sys_id": "abc123sysid",
        "name": "WEB-01",
        "fqdn": "Web-01.Prod.Local.",
        "host_name": "web-01",
        "ip_address": "10.10.2.50",
        "sys_class_name": "cmdb_ci_linux_server",
        "operational_status": "1",
        "sys_updated_on": "2026-12-05 11:30:00",
    }

    entity = map_cmdb_ci(tenant_id, ci_record)
    assert entity.source_system == "servicenow"
    assert entity.external_id == "servicenow:abc123sysid"
    assert entity.entity_type == "cmdb_ci"
    assert entity.name == "WEB-01"
    assert entity.attributes["host.name"] == "web-01.prod.local"
    assert entity.attributes["net.host.ip"] == "10.10.2.50"
    assert entity.attributes["cmdb_sys_id"] == "abc123sysid"
    assert entity.attributes["cmdb_class"] == "cmdb_ci_linux_server"
    assert entity.attributes["source_cmdb"] is True

    rel_record = {
        "sys_id": "rel-001",
        "parent": {"value": "abc123sysid"},
        "child": {"value": "def456sysid"},
        "type": {"display_value": "Runs on::Runs"},
    }
    rel = map_cmdb_rel_ci(
        tenant_id,
        rel_record,
        ci_id_map={"abc123sysid": "host-uuid-1", "def456sysid": "host-uuid-2"},
    )
    assert rel is not None
    assert rel.source_external_id == "host-uuid-1"
    assert rel.target_external_id == "host-uuid-2"
    assert rel.relationship_type == "runs_on"

    entities, relationships = parse_servicenow_webhook(
        tenant_id,
        {
            "records": [ci_record],
            "relationships": [rel_record],
        },
    )
    assert len(entities) == 1
    assert len(relationships) == 1
    assert entities[0].external_id == "servicenow:abc123sysid"
    assert relationships[0].source_external_id == "servicenow:abc123sysid"


def test_canonical_models_additive_provenance_fields() -> None:
    tenant_id = uuid4()
    instance_id = uuid4()
    t_event = datetime(2026, 12, 15, 10, 0, 0, tzinfo=UTC)
    t_obs = datetime(2026, 12, 15, 10, 0, 5, tzinfo=UTC)
    t_col = datetime(2026, 12, 15, 10, 0, 10, tzinfo=UTC)
    t_ing = datetime(2026, 12, 15, 10, 0, 12, tzinfo=UTC)

    provenance = {
        "source_instance_id": instance_id,
        "source_type": "servicenow",
        "source_event_time": t_event,
        "observed_time": t_obs,
        "collected_time": t_col,
        "ingested_time": t_ing,
    }

    legacy_entity = CanonicalEntity(
        tenant_id=tenant_id,
        source_system="agent",
        external_id="legacy-1",
        entity_type="host",
        name="legacy-host",
    )
    assert legacy_entity.source_instance_id is None
    assert legacy_entity.source_type is None
    assert legacy_entity.source_event_time is None
    assert legacy_entity.observed_time is None
    assert legacy_entity.collected_time is None
    assert legacy_entity.ingested_time is None

    entity = CanonicalEntity(
        tenant_id=tenant_id,
        source_system="servicenow",
        external_id="sn-1",
        entity_type="cmdb_ci",
        name="web-01",
        **provenance,
    )
    rel = CanonicalRelationship(
        tenant_id=tenant_id,
        source_system="servicenow",
        source_external_id="a",
        target_external_id="b",
        relationship_type="runs_on",
        **provenance,
    )
    alert = CanonicalAlert(
        tenant_id=tenant_id,
        source_system="dynatrace",
        external_id="dt-alert-1",
        title="Latency spike",
        **provenance,
    )
    ticket = CanonicalTicket(
        tenant_id=tenant_id,
        source_system="servicenow",
        external_id="INC0099",
        title="Node down",
        **provenance,
    )

    for model in (entity, rel, alert, ticket):
        assert model.source_instance_id == instance_id
        assert model.source_type == "servicenow"
        assert model.source_event_time == t_event
        assert model.observed_time == t_obs
        assert model.collected_time == t_col
        assert model.ingested_time == t_ing

    with pytest.raises(ValidationError):
        CanonicalEntity(
            tenant_id=tenant_id,
            source_system="servicenow",
            external_id="bad-uuid",
            entity_type="host",
            name="bad",
            source_instance_id="not-a-valid-uuid",  # type: ignore[arg-type]
        )
