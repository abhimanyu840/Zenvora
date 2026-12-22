# Canonical Connector Models

## Overview

Defines the OpenTelemetry-aligned Pydantic v2 canonical data models (`CanonicalEntity`, `CanonicalRelationship`, `CanonicalAlert`, `CanonicalTicket`) and host/network normalization helpers shared by all external CMDB and monitoring connectors.

## Interface

Re-exported from `__init__.py` (`__all__`):

- [`models.py:AlertSeverity`] — `Literal["info", "warning", "critical"]` canonical alert severity type.
- [`models.py:normalize_fqdn`] — Trims whitespace, strips trailing dots, and lowercases an FQDN string (returns `None` when empty).
- [`models.py:normalize_short_hostname`] — Returns the lowercased label before the first dot of a normalized FQDN (returns `None` when empty).
- [`models.py:is_routable_ip`] — Parses an IP string (unwrapping IPv4-mapped IPv6 addresses) and returns `True` if it is not loopback, unspecified, or multicast.
- [`models.py:normalize_ip`] — Returns the canonical `ipaddress.ip_address` string form when `is_routable_ip` is `True`, otherwise `None`.
- [`models.py:CanonicalEntity`] — Inventory entity model with `tenant_id`, `source_system`, `external_id`, `entity_type`, `name`, normalized `attributes`, `last_seen_at`, and optional provenance/timestamp fields (`source_instance_id`, `source_type`, `source_event_time`, `observed_time`, `collected_time`, `ingested_time`).
- [`models.py:CanonicalRelationship`] — Directed edge model with `tenant_id`, `source_system`, `source_external_id`, `target_external_id`, `relationship_type`, `confidence` (`[0.0, 1.0]`), `attributes`, and optional provenance/timestamp fields.
- [`models.py:CanonicalAlert`] — Alert firing model with `tenant_id`, `source_system`, `external_id`, `title`, `severity` (`AlertSeverity`), `status` (default `"firing"`), optional `entity_external_id`, `metric_name`, `value`, `threshold`, `fired_at`, `attributes`, and optional provenance/timestamp fields.
- [`models.py:CanonicalTicket`] — ITSM ticket/incident model with `tenant_id`, `source_system`, `external_id`, `title`, `status` (default `"open"`), optional `priority`, `ci_external_id`, `created_at`, `updated_at`, `attributes`, and optional provenance/timestamp fields.

## Invariants

- [`models.py:CanonicalEntity`] — Every canonical model requires `tenant_id: UUID`, non-empty bounded `source_system` (`1..64`), `external_id` (`1..256`), and type/title fields enforced by Pydantic `Field` constraints.
- [`models.py:_normalize_otel_attributes`] — `CanonicalEntity` validates and normalizes `attributes` on construction: `host.name` via `normalize_fqdn`, `host.id` and `service.name` stripped, `net.host.ip` via `normalize_ip`, and `cloud.provider` stripped and lowercased; empty or invalid values are popped from the dict.
- [`models.py:is_routable_ip`] — Rejects loopback, unspecified, and multicast addresses (including IPv4-mapped IPv6 forms), while permitting RFC 1918 private addresses.
- [`models.py:CanonicalRelationship`] — `confidence` is bounded to `0.0 <= confidence <= 1.0` (default `1.0`).

## Side Effects

- None. Pure in-memory validation and normalization; defaults `last_seen_at`, `fired_at`, `created_at`, and `updated_at` to `datetime.now(UTC)` when omitted.

## Verification

Run from repo root (with `PYTHONPATH=.;api`):

```powershell
$env:PYTHONPATH = ".;api"
python -m pytest connectors/tests/test_canonical.py -q
```

Full connectors test suite:

```powershell
$env:PYTHONPATH = ".;api"
python -m pytest connectors/tests -q
```
