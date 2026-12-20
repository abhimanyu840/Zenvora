# ADR-011: Capability-Based Connector Manifests (`48-15`)

- **Status:** Accepted (architecture contract locked; runtime rollout queued for Phase 53)
- **Date:** 2026-12-16
- **Requirements:** `48-15`
- **Baseline:** `ad2a0f7`
- **Contract:** [connector-manifest.v1.schema.json](../../contracts/v1/connector-manifest.v1.schema.json)
- **Design Doc:** [connector-capabilities.md](../architecture/phase-48/connector-capabilities.md)
- **Related:** [ADR-004](ADR-004-collection-strategies-profile-packs-autodiscovery.md), [ADR-009](ADR-009-provenance-and-attribute-authority.md), [ADR-015](ADR-015-universal-profile-packs-and-autodiscovery.md)

## Context

Zenvora integrates heterogeneous telemetry and inventory sources across two runtimes:
1. **Python connectors (`connectors/`):** `servicenow/`, `dynatrace/`, and `manageengine/` (each containing `client.py`, `mapper.py`, `mock_server.py`, and `sync.py`).
2. **Go collectors (`collectors/internal/`):** `snmp`, `winrm`, `ssh`, `k8s`, `cloud`, `restapi`, and `storageengine`.

Not every upstream vendor supports every operation — for example, some REST APIs expose read-only inventory without delete/tombstone feeds, some forbid alert writeback, and some gate performance metrics behind optional licenses or vendor versions. Without a formal capability manifest:
- UIs and schedulers either assume every connector supports every capability or hardcode vendor name checks.
- Unsupported operations risk being silently simulated or retried endlessly as transient errors.
- Auth failures and missing permissions cannot be distinguished cleanly from upstream rate limits or unsupported API versions.

## Decision

1. **Declare every connector and collector with a `connector-manifest.v1` contract:**
   - Every Python connector and Go collector publishes a machine-validated manifest (`contracts/v1/connector-manifest.v1.schema.json`) scoped by `schema_version: "1.0.0"`, `tenant_id` (UUID), optional runtime `source_instance_id` (UUID), `connector_id`, `source_type`, `runtime` (`python_connector` | `go_collector` | `rust_agent_plugin` | `webhook_adapter`), and SemVer `version`.

2. **Enforce an explicit three-state capability taxonomy (never simulate unsupported operations):**
   - Every declared capability (`inventory_sync`, `relationship_sync`, `metric_poll`, `metric_stream`, `log_pull`, `event_pull`, `alert_webhook_ingest`, `alert_ack_writeback`, `alert_resolve_writeback`, `incremental_checkpoint`, `full_sync_snapshot`, `delete_tombstone_feed`, `backfill_range`, `topology_l2_l3`, `topology_san`, `flow_ingest`, `autodiscovery_probe`, `profile_pack_execution`) carries:
     - `supported`: Implemented and verified against the vendor API/protocol contract.
     - `unsupported`: Not supported by the vendor or intentionally disabled; callers must return `unsupported_op` rather than stubbing or faking success.
     - `conditional`: Supported only when an explicit `condition` is satisfied (license, API version, or permission scope), required by JSON Schema when `support_level == "conditional"`.

3. **Standardize auth/permission validation and five-class error classification:**
   - `auth_requirements` declares `supported_auth_types`, `secret_ref_required` (Vault KVv2 only per `ADR-009`), `required_permissions`, and `validation_probe` (`supported`, `checks_permissions`).
   - All connectors classify failures into exactly five canonical error classes:
     - `auth_failed` (never retried automatically)
     - `permission_denied` (never retried automatically)
     - `rate_limited` (retried with bounded exponential backoff)
     - `unsupported_op` (never retried automatically)
     - `transient` (retried with bounded exponential backoff)

4. **Enforce bounded operational limits in the manifest:**
   - `max_concurrent_requests` (`1..128`), `max_payload_bytes` (`<= 16,777,216` / `16 MiB` matching `AGENTS.md`), `min_poll_interval_seconds`, `supports_backfill`, and `supports_tombstone_delete_feed`.

## Rejected Alternatives

| Alternative | Why Rejected |
|---|---|
| **Implicit capabilities with `if source_type == "servicenow"` checks scattered across API/UI** | Leaks vendor-specific assumptions into schedulers and frontend MFEs; breaks when adding new vendors or Universal Profile Packs. |
| **Boolean-only capability flags (`true`/`false`)** | Cannot express conditional support (e.g., licensed API endpoints or minimum vendor firmware/version) without misleading operators. |
| **Silently no-oping or simulating unsupported writebacks/deletes** | Masks real capability gaps during "Coexist Day 1 → Decommission Day 2" migrations and corrupts incident/tombstone trust. |
| **Generic HTTP 5xx/exception retry loop without error classification** | Hammers vendor APIs on `auth_failed` / `permission_denied` (causing account lockouts) and wastes retries on `unsupported_op`. |

## Consequences

- **Positive:** Control-plane schedulers, freshness evaluators, and admin UIs render exact capability matrices directly from `connector-manifest.v1`.
- **Positive:** Strict five-class error handling eliminates credential-lockout retry storms and separates operator action items from transient blips.
- **Positive:** Existing Python connectors (`connectors/servicenow`, `connectors/dynatrace`, `connectors/manageengine`) and Go collectors (`collectors/internal/*`) adopt manifests incrementally in Phase 53 without rewriting working transport logic.
- **Trade-off:** Phase 53 must keep each connector's declared manifest synchronized with integration test coverage (e.g., a capability marked `supported` must have a matching verification fixture).
