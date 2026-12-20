---
phase: 48-architecture-data-contracts
plan: "07"
subsystem: contracts-and-architecture
tags: [universal-profile-packs, autodiscovery, connector-capabilities, open-box-correlation, json-schema, adr]
requires:
  - "48-02"
  - "48-03"
  - "48-05"
provides:
  - "ADR-011, ADR-015, ADR-016"
  - "connector-manifest.v1.schema.json"
  - "universal-profile-pack.v1.schema.json"
  - "autodiscovery-policy.v1.schema.json"
  - "alert-event.v1.schema.json"
  - "open-box-correlation-policy.v1.schema.json"
affects:
  - "Phase 50 (Universal Profile Packs, SNMP GetBulk/Trap, Auto-Discovery)"
  - "Phase 52 (Deterministic Open-Box Event Correlation)"
  - "Phase 53 (Capability-Based Connector Runtime)"
key-files:
  created:
    - docs/adr/ADR-011-capability-based-connectors.md
    - docs/adr/ADR-015-universal-profile-packs-and-autodiscovery.md
    - docs/adr/ADR-016-deterministic-open-box-event-correlation.md
    - docs/architecture/phase-48/connector-capabilities.md
    - docs/architecture/phase-48/universal-profile-packs-and-discovery.md
    - docs/architecture/phase-48/open-box-event-correlation.md
    - contracts/v1/connector-manifest.v1.schema.json
    - contracts/v1/universal-profile-pack.v1.schema.json
    - contracts/v1/autodiscovery-policy.v1.schema.json
    - contracts/v1/alert-event.v1.schema.json
    - contracts/v1/open-box-correlation-policy.v1.schema.json
status: complete
completed: 2026-12-16
actuals:
  tasks: 3
  commits: 0
  notes: "No git commit run per orchestrator instructions (docs/contracts only)."
---

# Phase 48 Plan 07: Universal Profile Packs, Auto-Discovery, Connector Capabilities & Open-Box Correlation Summary

Locked `ADR-011`, `ADR-015`, `ADR-016`, three architecture design docs, and five strict JSON Schema Draft 2020-12 contracts under `contracts/v1/` covering Universal Signed Profile Packs (with 100% `zenvora/storage-profile/v1` top-level compatibility), SSRF-guarded Site-Collector Auto-Discovery, capability-based connector manifests, and deterministic Open-Box event correlation.

## Tasks Completed

| Task | Requirement | Key Outputs |
|---|---|---|
| Task 1: Universal Signed Profile Packs & Auto-Discovery | `48-09b` | `ADR-015`, `universal-profile-packs-and-discovery.md`, `universal-profile-pack.v1.schema.json`, `autodiscovery-policy.v1.schema.json` |
| Task 2: Capability-Based Connector Manifest | `48-15` | `ADR-011`, `connector-capabilities.md`, `connector-manifest.v1.schema.json` |
| Task 3: Deterministic Open-Box Event Correlation & Enrichment | `48-10b` | `ADR-016`, `open-box-event-correlation.md`, `alert-event.v1.schema.json`, `open-box-correlation-policy.v1.schema.json` |

## Key Decisions Locked

1. **Universal Profile Packs (`ADR-015`):** Generalizes `zenvora/storage-profile/v1` across `snmp_scalar`, `snmp_table`, `snmp_trap`, `rest_pipeline`, `redfish`, `ssh_command`, `winrm_query`, and `local_json`. Enforces `SEC-15` Ed25519 detached signatures, `BUDGET_LIMITS` (`max_calls <= 5000`, `max_seconds <= 300`, `max_fanout <= 128`, `max_pages <= 100`, `max_bytes <= 16 MiB`, `local_json <= 1 MiB`), `cel_cost_limit <= 10000`, and `labels <= 16` / `128 B`. Provides 100% compatibility mapping for all 16 top-level properties of `storage/profiles/schema/storage-profile.v1.schema.json` (`id -> pack_id`, others 1:1).
2. **Allowlisted Auto-Discovery (`ADR-015`):** Runs strictly on Site Collectors with explicit `allowlisted_cidrs`/`denied_cidrs`, mandatory SSRF guards (`dns_pinning: true`, `block_loopback: true`, `block_link_local: true`, `block_multicast: true`, `allow_redirects: false`), `require_signed_pack: true`, observed L2/L3/SAN edge discovery, and `discovered_staged` default onboarding (requiring explicit `auto_enroll_enabled: true` for `active`).
3. **Capability-Based Connector Manifests (`ADR-011`):** Explicit `supported` / `unsupported` / `conditional` (with required `condition`) capability declarations; never simulates unsupported operations. Locks 5-class error taxonomy (`auth_failed`, `permission_denied`, `rate_limited`, `unsupported_op`, `transient`) with automatic retries limited strictly to `rate_limited` and `transient`.
4. **Deterministic Open-Box Event Correlation (`ADR-016`):** Stateful `AlertEvent` (`fingerprint`, `external_alert_id`, `source_instance_id`, `status`, `flapping_state`, `suppression_state`, `original_severity`, `original_payload_json`, bounded enrichment, `correlation_explanation`). Policy hard-locks `audit.require_explanation: true` and `audit.llm_enabled: false`, extending `ai/correlation/engine.py` (`300s`, `2` hops) to configurable `W`-second windows, `K`-hop BFS (`0..4`), and tag-equality + topology modes.

## Verification Output

- **Schema validation (`python` + `jsonschema 4.26.0` `Draft202012Validator.check_schema`):**
  - `VALID Draft 2020-12: contracts/v1/connector-manifest.v1.schema.json`
  - `VALID Draft 2020-12: contracts/v1/universal-profile-pack.v1.schema.json`
  - `VALID Draft 2020-12: contracts/v1/autodiscovery-policy.v1.schema.json`
  - `VALID Draft 2020-12: contracts/v1/alert-event.v1.schema.json`
  - `VALID Draft 2020-12: contracts/v1/open-box-correlation-policy.v1.schema.json`
- **Legacy storage profile compatibility check:**
  - `storage-profile.v1 top-level props: 16, unmapped: []`
  - `OK: 100% storage-profile.v1 top-level property coverage`

## Deviations from Plan

None - all 11 planned artifacts plus `48-07-SUMMARY.md` created as specified. Zero runtime files modified; no `git commit` run per orchestrator instructions.

## Self-Check: PASSED
