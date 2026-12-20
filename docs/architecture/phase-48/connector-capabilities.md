# Capability-Based Connector Manifests (`48-15`)

**Date:** 2026-12-16  
**Plan:** `48-07-PLAN.md` (Wave 4, Requirement `48-15`)  
**ADR:** [ADR-011](../../adr/ADR-011-capability-based-connectors.md)  
**Schema:** [connector-manifest.v1.schema.json](../../../contracts/v1/connector-manifest.v1.schema.json)

---

## 1. Three-State Capability Taxonomy

Every Python connector (`connectors/`) and Go collector (`collectors/internal/`) declares each capability explicitly with one of three values:

| Value | Meaning | Scheduler / UI Behavior |
|---|---|---|
| `supported` | Implemented and verified end to end | Enabled in UI and sync scheduler |
| `unsupported` | Not offered by vendor or intentionally disabled | Hidden/disabled in UI; runtime returns `unsupported_op` (never simulates success) |
| `conditional` | Available only when `condition` holds (license, vendor version, permission scope) | Shown with explicit prerequisite note; verified by `validation_probe` |

---

## 2. Five-Class Error Classification

| Error Class | Auto-Retry? | Operator Action |
|---|---|---|
| `auth_failed` | **No** | Verify Vault `secret_ref` credentials/tokens |
| `permission_denied` | **No** | Grant missing read/API scopes listed in `auth_requirements.required_permissions` |
| `rate_limited` | Yes (bounded backoff) | Reduce poll frequency or adjust vendor quota |
| `unsupported_op` | **No** | Capability not supported on this connector/vendor version |
| `transient` | Yes (bounded backoff) | Investigate upstream latency or network blip |

---

## 3. Baseline Mapping to Existing Repo Connectors & Collectors

| Source | Runtime | Path (Verified) | Expected Initial Capabilities (Phase 53 Validation) |
|---|---|---|---|
| `servicenow` | `python_connector` | `connectors/servicenow/` | `inventory_sync`, `relationship_sync`, `incremental_checkpoint`, `full_sync_snapshot` (`supported`); `delete_tombstone_feed` (`conditional`); `metric_poll`, `log_pull`, `flow_ingest` (`unsupported`) |
| `dynatrace` | `python_connector` | `connectors/dynatrace/` | `inventory_sync`, `relationship_sync`, `metric_poll`, `event_pull` (`supported`); `alert_ack_writeback`, `alert_resolve_writeback` (`conditional`); `flow_ingest` (`unsupported`) |
| `manageengine` | `python_connector` | `connectors/manageengine/` | `inventory_sync`, `metric_poll`, `event_pull` (`supported`); `relationship_sync`, `delete_tombstone_feed` (`conditional`); `flow_ingest` (`unsupported`) |
| `snmp` | `go_collector` | `collectors/internal/snmp/` | `metric_poll`, `autodiscovery_probe`, `profile_pack_execution` (`supported`); `topology_l2_l3` (`conditional`, Phase 50 GetBulk) |
| `restapi` | `go_collector` | `collectors/internal/restapi/` | `inventory_sync`, `metric_poll`, `profile_pack_execution` (`supported`); `incremental_checkpoint` (`conditional`) |
| `storageengine` | `go_collector` | `collectors/internal/storageengine/` | `inventory_sync`, `relationship_sync`, `metric_poll`, `topology_san`, `profile_pack_execution` (`supported`) |
| `ssh` / `winrm` | `go_collector` | `collectors/internal/{ssh,winrm}/` | `inventory_sync`, `metric_poll`, `profile_pack_execution` (`supported`); `flow_ingest` (`unsupported`) |
| `k8s` / `cloud` | `go_collector` | `collectors/internal/{k8s,cloud}/` | `inventory_sync`, `relationship_sync`, `metric_poll` (`supported`) |

*Note: Exact `supported` vs. `conditional` status for each connector is ratified in Phase 53 once integration test fixtures run against live/mock endpoints.*
