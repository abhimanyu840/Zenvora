# ADR-015: Universal Signed Profile Packs & Allowlisted Auto-Discovery (`48-09b`)

- **Status:** Accepted (architecture contract locked; runtime rollout queued for Phase 50)
- **Date:** 2026-12-16
- **Requirements:** `48-09b`, `D-01`, `D-04`
- **Baseline:** `ad2a0f7`
- **Contracts:** [universal-profile-pack.v1.schema.json](../../contracts/v1/universal-profile-pack.v1.schema.json), [autodiscovery-policy.v1.schema.json](../../contracts/v1/autodiscovery-policy.v1.schema.json)
- **Design Doc:** [universal-profile-packs-and-discovery.md](../architecture/phase-48/universal-profile-packs-and-discovery.md)
- **Related:** [ADR-004](ADR-004-collection-strategies-profile-packs-autodiscovery.md), [ADR-006](ADR-006-canonical-entity-and-relationship-contracts.md), [ADR-009](ADR-009-provenance-and-attribute-authority.md)

## Context

Phase 43–47 delivered a clean, read-only, Ed25519-signed declarative profile foundation for storage arrays:
- `storage/profiles/schema/storage-profile.v1.schema.json` (`apiVersion: zenvora/storage-profile/v1`)
- `scripts/validate-storage-profile.py:64-70` enforcing `BUDGET_LIMITS`: `max_calls <= 5000`, `max_seconds <= 300`, `max_fanout <= 128`, `max_pages <= 100`, `max_bytes <= 16_777_216`.
- Live sample profiles: `storage/profiles/samples/hitachi-configuration-manager.yaml` (per-array session auth, `foreach`, `join`, `derive`) and `storage/profiles/samples/dell-powerstore.yaml` (`GET` login session, cookie jar, `DELL-EMC-TOKEN` CSRF echo, allowlisted metrics `POST`).

However, that schema is scoped solely to storage `array`/`manager` REST APIs. Replacing ScienceLogic SL1, LogicMonitor, and IBM SevOne requires one unified signed pack contract covering SNMP `GetBulk`/scalar/trap, REST pipelines, Redfish/Swordfish, SSH commands, WinRM queries, and `local_json` — paired with bounded, SSRF-guarded Site-Collector Auto-Discovery (`D-04`).

## Decision

1. **Generalize `zenvora/storage-profile/v1` into `zenvora/universal-profile-pack/v1`:**
   - Supports 8 collection protocols: `snmp_scalar`, `snmp_table`, `snmp_trap`, `rest_pipeline`, `redfish`, `ssh_command`, `winrm_query`, and `local_json`.
   - Preserves **100% lossless backwards compatibility** with `storage/profiles/schema/storage-profile.v1.schema.json` via explicit `legacy_compat` (`source_api_version: "zenvora/storage-profile/v1"`, `adapter: "storage-profile-v1-to-universal-v1"`, `lossless: true`).
   - Preserves every existing budget ceiling from `scripts/validate-storage-profile.py:64-70` and `AGENTS.md`:
     - `max_calls <= 5000`, `max_seconds <= 300`, `max_fanout <= 128`, `max_pages <= 100`, `max_bytes <= 16_777_216` (`16 MiB`; `local_json` further capped at `<= 1_048_576` / `1 MiB` on loopback only).
     - `cel_cost_limit <= 10_000`, `max_labels <= 16`, `max_label_value_bytes <= 128`.
   - Requires explicit **`SEC-15` Ed25519 detached signature metadata** (`signature.algorithm = "ed25519"`, `key_id`, `content_sha256`, `signature_base64`, `signed_at`). Unsigned packs never execute.
   - Requires explicit `reads: true` allowlist entries for mutating-looking transport actions (e.g., Dell PowerStore `POST /api/rest/metrics/generate`) and SHA-256 command hashes for read-only SSH/WinRM templates.
   - Adds `match_rules` (`snmp_sys_object_id_prefix`, `snmp_sys_descr_regex`, `http_banner_regex`, `redfish_odata_type`, `api_version_probe`, `ssh_uname_regex`, `winrm_os_regex`) and `trap_mappings` (OID-to-Event with optional `clear_oid`).

2. **Define bounded, SSRF-guarded Site-Collector Auto-Discovery (`autodiscovery-policy.v1`):**
   - Runs strictly on the scoped **Site Collector** (`site_id`, `source_instance_id`) — the central control plane never scans private customer CIDRs directly.
   - Enforces explicit `allowlisted_cidrs`, `denied_cidrs`, bounded `seed_targets`, and `max_expansion_hops` (`0..3`).
   - Locks mandatory SSRF guards (`dns_pinning: true`, `block_loopback: true`, `block_link_local: true`, `block_multicast: true`, `allow_redirects: false`) matching `collectors/internal/restapi/ssrf.go`.
   - Enforces `require_signed_pack: true` for pack auto-matching and supports L2/L3/SAN observed edge discovery (`lldp`, `cdp`, `arp`, `bgp`, `ospf`, `san_wwpn`, `iscsi_iqn`) with `provenance_kind: "observed"`.
   - Defaults newly discovered entities to **`discovered_staged`** (per `ADR-006`). Switching `default_state` to `"active"` requires explicit `auto_enroll_enabled: true` plus optional `auto_enroll_entity_families` and `auto_enroll_max_per_run`.
   - Hard-caps discovery blast radius (`max_targets_per_run <= 4096`, `max_concurrency <= 64`, `max_requests_per_second <= 200`, `max_run_seconds <= 3600`).

## Rejected Alternatives

| Alternative | Why Rejected |
|---|---|
| **Maintain separate schemas per domain (`storage-profile`, `network-profile`, `os-profile`)** | Duplicates signing, budget caps, auth lifecycle, allowlist enforcement, and validator code across domains. |
| **Break `zenvora/storage-profile/v1` directly** | Invalidates existing storage sample profiles (`hitachi-configuration-manager.yaml`, `dell-powerstore.yaml`) and `scripts/validate-storage-profile.py` checks before Phase 50 runtime adapter exists. |
| **Allow unsigned YAML packs or arbitrary SSH/WinRM commands** | Violates `SEC-15` signed execution and introduces remote code execution risk on collector hosts. |
| **Auto-enroll all discovered devices directly into `active`** | Pollutes production topology, alert routing, and dashboards with transient lab gear or unapproved endpoints. |

## Consequences

- **Positive:** One signed declarative pack format covers storage, network, compute, Redfish, SSH, WinRM, traps, and `local_json`.
- **Positive:** Existing `storage-profile.v1` packs migrate losslessly via a deterministic field-level adapter in Phase 50.
- **Positive:** Auto-Discovery produces observed L2/L3/SAN topology safely inside customer sites with zero SSRF or scan-storm exposure.
- **Trade-off:** Authoring tenant-custom packs requires access to an Ed25519 signing key trusted by the Site Collector trust store.
