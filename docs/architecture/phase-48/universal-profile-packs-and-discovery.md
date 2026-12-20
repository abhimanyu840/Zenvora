# Universal Signed Profile Packs & Allowlisted Auto-Discovery (`48-09b`)

**Date:** 2026-12-16  
**Plan:** `48-07-PLAN.md` (Wave 4, Requirement `48-09b`)  
**ADR:** [ADR-015](../../adr/ADR-015-universal-profile-packs-and-autodiscovery.md)  
**Schemas:** [universal-profile-pack.v1.schema.json](../../../contracts/v1/universal-profile-pack.v1.schema.json), [autodiscovery-policy.v1.schema.json](../../../contracts/v1/autodiscovery-policy.v1.schema.json)

---

## 1. Universal Signed Profile Pack Overview

`universal-profile-pack.v1` generalizes `storage/profiles/schema/storage-profile.v1.schema.json` (`zenvora/storage-profile/v1`) across **8 protocols** without sacrificing read-only safety, bounded resources, or Ed25519 signature verification (`SEC-15`).

| Protocol | Pipeline Step Type | Primary Target Domain | Safety Guard |
|---|---|---|---|
| `snmp_scalar` | `snmp_scalar` | Network, PDU, UPS, server chassis | Read-only OID prefix allowlist |
| `snmp_table` | `snmp_table` | `ifXTable`, BGP/OSPF, Entity-MIB | `max_repetitions <= 50`, counter32/64 delta |
| `snmp_trap` | `trap_mappings[]` | Unsolicited device faults | OID-to-Event map + optional `clear_oid` |
| `rest_pipeline` | `request` / `foreach` / `async_job` | Storage arrays, NMS managers, APIs | Explicit `reads: true` allowlist |
| `redfish` | `request` / `paginate` | BMC / Swordfish storage & servers | `@odata.nextLink` pagination + `reads: true` |
| `ssh_command` | `ssh_command` | Network CLI / legacy Linux appliances | Exact `command_sha256` template hash |
| `winrm_query` | `winrm_query` | Windows servers without agent | Exact `command_sha256` template hash |
| `local_json` | `local_json` | Local exporter via Rust host agent | Loopback-only regex + `max_body_bytes <= 1 MiB` |

---

## 2. 100% Compatibility Mapping: `storage-profile.v1` -> `universal-profile-pack.v1`

Every field in `storage/profiles/schema/storage-profile.v1.schema.json` maps losslessly into `universal-profile-pack.v1` via adapter `storage-profile-v1-to-universal-v1`.

| `storage-profile.v1` Field | `universal-profile-pack.v1` Target | Mapping Rule |
|---|---|---|
| `apiVersion: "zenvora/storage-profile/v1"` | `apiVersion` + `legacy_compat.source_api_version` | Sets `apiVersion = "zenvora/universal-profile-pack/v1"`, records original in `legacy_compat` |
| `id` | `pack_id` + `legacy_compat.original_id` | 1:1 copy (same slug regex `^[a-z0-9][a-z0-9-]*$`) |
| `vendor`, `product`, `description` | `vendor`, `product`, `description` | 1:1 copy |
| `source_level` (`array` \| `manager`) | `source_level` | 1:1 copy; `domain = "storage"`, `protocols = ["rest_pipeline"]` |
| `status`, `min_version`, `max_version` | `status`, `min_version`, `max_version` | 1:1 copy |
| `headers` | `headers` | 1:1 copy |
| `auth` (`none`, `basic`, `bearer_static`, `session_login`, `oauth2_client_credentials`, `client_cert`) | `auth` | 1:1 superset (supports `GET` login & CSRF echo as in `dell-powerstore.yaml:12-28`, and per-array session logout as in `hitachi-configuration-manager.yaml:12-30`) |
| `allowlist[]` (`method`, `path`, `reads: true`, `rationale`) | `allowlist[]` | Adds `protocol: "rest_pipeline"`, preserves `method`, `path`, `reads: true`, `rationale` |
| `budgets` (`max_calls`, `max_seconds`, `max_fanout`, `max_pages`, `max_bytes`) | `budgets` | 1:1 copy + defaults `cel_cost_limit: 10000`, `max_labels: 16`, `max_label_value_bytes: 128` |
| `pagination` | `pagination` | 1:1 copy (superset adds `snmp_getbulk`) |
| `pipeline[]` (`request`, `paginate`, `foreach`, `async_job`, `join`, `map`, `derive`, `emit`) | `pipeline[]` | 1:1 copy (all 8 step types and 10 emit kinds preserved identically) |
| `health_rules` (string path) | `health_rules[0]` | Wraps string path as `{rule_id: "default", path: <value>, engine: "yaml_rules", cost_limit: 10000}` |
| *(external signature manifest in `storagepacks`)* | `signature` | Embeds detached Ed25519 signature (`algorithm`, `key_id`, `content_sha256`, `signature_base64`, `signed_at`) |

Verified against live samples:
- `storage/profiles/samples/hitachi-configuration-manager.yaml` (`apiVersion: zenvora/storage-profile/v1`, `budgets.max_calls: 2000`, `max_fanout: 64`, `max_bytes: 8388608`, `pipeline` using `request`, `emit`, `foreach`, `join`, `derive`).
- `storage/profiles/samples/dell-powerstore.yaml` (`GET /api/rest/login_session`, cookie jar + `DELL-EMC-TOKEN`, allowlisted `POST /api/rest/metrics/generate` with `reads: true`, `budgets.max_calls: 1500`, `max_bytes: 16777216`).

---

## 3. Hard Budget & Security Limits

Matches `scripts/validate-storage-profile.py:64-70` and `AGENTS.md`:

| Limit | Cap | Source |
|---|---|---|
| `max_calls` | `1..5000` | `scripts/validate-storage-profile.py:65` |
| `max_seconds` | `1..300` | `scripts/validate-storage-profile.py:66` |
| `max_fanout` | `1..128` | `scripts/validate-storage-profile.py:67` |
| `max_pages` | `1..100` | `scripts/validate-storage-profile.py:68` |
| `max_bytes` | `1..16,777,216` (`16 MiB`) | `scripts/validate-storage-profile.py:69`, `AGENTS.md` |
| `local_json.max_body_bytes` | `1..1,048,576` (`1 MiB`) | `AGENTS.md` |
| `cel_cost_limit` | `1..10,000` | `AGENTS.md` |
| `max_labels` | `0..16` | `AGENTS.md` |
| `max_label_value_bytes` | `1..128` | `AGENTS.md` |
| `signature.algorithm` | `"ed25519"` (required) | `SEC-15` |

---

## 4. Site-Collector Auto-Discovery Flow (`autodiscovery-policy.v1`)

```text
  Allowlisted CIDRs / Seeds  (denied_cidrs excluded, SSRF DNS-pinned)
            │
            ▼
   Bounded Probes (icmp/snmp/https/redfish/ssh/winrm)
            │  (max_targets <= 4096, concurrency <= 64, rps <= 200)
            ▼
   Pack Fingerprinting (match_rules[], require_signed_pack = true)
            │
            ├──► Edge Discovery (LLDP, CDP, ARP, BGP, OSPF, WWPN, IQN)
            │        └─► Relationship (provenance_kind = "observed")
            │
            ▼
   Onboarding Policy
      ├── default: lifecycle_state = "discovered_staged"
      └── explicit opt-in (auto_enroll_enabled = true):
               lifecycle_state = "active" (scoped by entity_family & max_per_run)
```

SSRF invariants locked in schema (`const` values):
- `dns_pinning: true`
- `block_loopback: true`
- `block_link_local: true` (blocks cloud metadata `169.254.169.254`)
- `block_multicast: true`
- `allow_redirects: false`
