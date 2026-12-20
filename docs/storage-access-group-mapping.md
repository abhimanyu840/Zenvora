# Cross-Vendor `AccessGroup` & Entity Mapping (`ST-05`)

- **Status:** Draft (Phase 43 / S0 contract)
- **Date:** 2026-12-13
- **Requirements:** `ST-05`, `D2`, `D3`
- **Sources:** [04-storage-module.md](../../ai-workspace/prompts/specs/04-storage-module.md) §7 & §10, [storage-module-research.md](../../ai-workspace/storage-module-research.md)

## Evidence Labels

Consistent with `04-storage-module.md`, every mapping carries an honest verification label:
- **`[verified]`** — Confirmed against vendor/standard documentation or existing repo code.
- **`[from OneView code]`** — Derived from InsightOps OneView overview/logic; must be validated against a real array or faithful fixture before marking the pack `supported`.
- **`[unverified]`** — Hypothesis / inferred from titles or conventions; must be checked against vendor API reference or lab hardware before S2/S5 implementation.

## 1. Zenvora Neutral Entities

| Neutral Entity | Purpose |
|---|---|
| `Pool` | Physical/virtual storage pool or aggregate holding capacity and thin-provisioning metrics. |
| `Port` | Front-end array port (FC, iSCSI, NVMe-oF, Ethernet) with WWPN/IQN, speed, and operational state. |
| `AccessGroup` | Logical grouping that grants hosts/initiators access to volumes (unifies host groups, igroups, storage groups/masking views, hosts). Vendor terminology is preserved in `raw_attrs.vendor_entity_type`. |
| `Initiator` | Host-side WWPN/IQN/NQN registered inside an `AccessGroup`, with per-port login state. |
| `Volume` | Provisioned block/logical unit (LUN, LDEV, volume). |
| `Mapping` | Association linking an `AccessGroup`, a `Volume`, a LUN ID, and one or more `Port`s. |
| `Path` *(derived)* | Computed access path between `AccessGroup`, `Port`, and `Initiator` (`configured` vs. `active`), evaluated by CEL health rules — not collected raw. |

## 2. Cross-Vendor Mapping Matrix

| Vendor Pack | Level & Auth | `Pool` | `Port` | `AccessGroup` | `Initiator` | `Volume` | `Mapping` | `Path` (derived) |
|---|---|---|---|---|---|---|---|---|
| **Hitachi Configuration Manager** (`hitachi-configuration-manager`) | Array (or manager); `session_login` `POST .../sessions`, `Authorization: Session <token>` `[from OneView code]`. Discovery `GET /ConfigurationManager/v1/objects/storages` on `:23451` `[verified]`. | `pools` (`usedCapacityRate`, `virtualVolumeCapacityRate == -1` = unlimited, `totalLocatedCapacity`) `[from OneView code]` | `ports` / `ports/{port_id}` `[from OneView code]` | `host-group` (`host-groups`) `[from OneView code]` | `host-wwn` (`host-wwns`) `[from OneView code]` | `ldev` (`ldevs/{ldev_id}`) `[from OneView code]` | `lun` (`luns`) linking host group, port, and LDEV `[from OneView code]` | Distinct configured ports vs. ports with `>= 1` logged-in WWN `[from OneView code]` |
| **Hitachi VSP 360** (`hitachi-vsp360`) | **Manager**; `oauth2_client_credentials` (`/platform/public/auth/token`, Bearer on calls) `[verified]` *(exact token/query JSON shape `[unverified]`)*. | Manager-aggregated pools `[unverified]` | Managed array ports `[unverified]` | Managed host groups `[unverified]` | Managed host initiators `[unverified]` | Managed volumes/LDEVs `[unverified]` | Managed LUN mappings `[unverified]` | Derived from collected manager inventory `[unverified]` |
| **NetApp ONTAP** (`netapp-ontap`) | Cluster/array; `basic`, `client_cert`, or OAuth 2.0 Bearer (9.14.1+) `[verified]`. Paginates via `_links.next.href`, default `max_records=10000` `[verified]`. | `aggregate` `[unverified]` (endpoint/field details pending ONTAP version doc check) | FC/iSCSI network interfaces (LIFs) `[unverified]` | `igroup` `[unverified]` | Initiator entries/logins in `igroup` `[unverified]` | `volume` / `lun` `[unverified]` | LUN map (`igroup` ↔ `lun`) `[unverified]` | Derived from FC/iSCSI interfaces & initiator logins `[unverified]` |
| **Dell PowerStore** (`dell-powerstore`) | Array; `session_login` via **`GET /api/rest/login_session`** (Basic Auth) → session cookie + **`DELL-EMC-TOKEN`** header `[verified]`. Metrics via allowlisted `POST /api/rest/metrics/generate` `[verified]`. | Array/cluster storage capacity (single pool-like model) `[unverified]` | FE FC/iSCSI/NVMe ports `[unverified]` | `host` / `host_group` `[unverified]` | Host initiators (WWPN/IQN/NQN) `[unverified]` | `volume` `[unverified]` | Host/host-group volume mapping `[unverified]` | Derived from port & initiator login states `[unverified]` |
| **Dell PowerMax Unisphere** (`dell-powermax-unisphere`) | Manager/array; `basic` on `/univmax/restapi` `[verified]` *(API version matrix `[unverified]`)*. | SRP / storage resource pool `[unverified]` | Front-end director ports `[unverified]` | `storage_group` / `masking_view` `[unverified]` | Initiator group members `[unverified]` | Storage group volumes `[unverified]` | `masking_view` binding storage group, port group, and initiator group `[unverified]` | Derived from port group & initiator group bindings `[unverified]` |
| **Dell Unity** (`dell-unity`) | Array; Basic + `X-EMC-REST-CLIENT` header + cookie session; CSRF token for mutating methods (`GET` read-only CSRF behavior across firmware `[unverified]`) `[verified]`. | Storage pool `[unverified]` | FC/iSCSI ports `[unverified]` | `host` `[unverified]` | Host initiators `[unverified]` | LUN / volume `[unverified]` | Host LUN access mapping `[unverified]` | Derived from host initiator logins `[unverified]` |
| **Redfish / Swordfish** (`redfish-swordfish`) | Generic; `basic` / session / token `[verified]`. Hierarchy: `StoragePool` → `Volume` → `VolumeMetrics` `[verified]`. | `StoragePool` `[verified]` | Network/StorageController ports `[unverified]` | *No universal 1:1 Swordfish entity* (host/zone/mapping optional per vendor) `[unverified]` | Endpoint/initiator URIs where exposed `[unverified]` | `Volume` `[verified]` | Connections / StorageGroup where exposed `[unverified]` | Derived only when endpoint login state is exposed `[unverified]` |

## 3. Product Pack Disambiguation (Hitachi)

Per research finding 4 ([storage-module-research.md](../../ai-workspace/storage-module-research.md)), **three distinct Hitachi packs** exist and must not be conflated:

1. **`hitachi-configuration-manager`** — Array/manager session login (`/ConfigurationManager/v1/objects/storages/{storage_device_id}/sessions`, `Authorization: Session <token>`). OneView parity target (`ST-16`).
2. **`hitachi-vsp360`** — Manager-level OAuth 2.0 client credentials (`/platform/public/auth/token`, Bearer token). Discovers multiple registered devices (`ST-40`).
3. **`hitachi-ops-center-analyzer`** — Existing v2.2 built-in preset in `api/app/telemetry_presets.py:94-103` using `/Baseurl/security/v1/sessions` with `Bearer` token and offset pagination (`count`/`start`). Retained for performance metrics.

## 4. Redfish / Swordfish Pagination Discrepancy

- **Existing preset:** `api/app/telemetry_presets.py:72` currently sets:
  ```python
  pagination_config=PaginationConfig(
      type="next_link", next_path="@odata.nextLink", max_pages=50
  )
  ```
- **Standard requirement (DSP0266):** DMTF Redfish and SNIA Swordfish collection pagination uses **`Members@odata.nextLink`** (opaque URI, commonly containing `$skiptoken`), not bare `@odata.nextLink` `[verified]`.
- **Action:** The new `redfish-swordfish` storage profile pack (and Phase S1 preset migration) must use `Members@odata.nextLink` as the default `next_path`. `telemetry_presets.py` is **not** modified during Phase 43 S0.

## 5. OneView Reference Semantics for `AccessGroup` Path Health

These semantics define the baseline contract for `ST-07` CEL health rules (`04-storage-module.md` §8.1):

- **`configured_paths`:** Count of distinct `Port`s configured for the `AccessGroup` `[from OneView code]`.
- **`active_paths`:** Count of configured `Port`s with at least one `Initiator` logged in `[from OneView code]`.
- **Flags:**
  - `path.single`: `active_paths == 1 && configured_paths > 1` (warning)
  - `path.reduced`: `0 < active_paths < configured_paths` (warning)
  - `path.down`: `active_paths == 0 && has_initiators` (critical)
  - `access.masked`: `AccessGroup` has no mapped `Volume`s (info/warning)
  - `access.no_initiator`: `AccessGroup` has no registered `Initiator`s (info)
- **Exclusion rule:** Hitachi auto-created empty default host group `0` (when it has no WWNs) is excluded inside the pack's rule exclusion config to prevent false `access.masked` alerts `[from OneView code]`.
