# Collection Strategies, Universal Profile Packs & Site-Collector HA (`48-05`)

**Date:** 2026-12-16  
**ADR Reference:** [ADR-004](../../adr/ADR-004-collection-strategies-profile-packs-autodiscovery.md)  
**Requirements:** `48-05`, `D-01`, `D-02`, `D-04`, `D-05`  
**Status:** Design contract locked (runtime rollout in Phases 50–51)

---

## 1. Three Collection Strategies — Responsibility Matrix

| Responsibility | Strategy 1: Universal Rust Host Agent (`agent/crates/`) | Strategy 2: Agentless Runtime (`collectors/internal/`) | Strategy 3: Go Site Collector (Single Binary) |
|---|---|---|---|
| **Primary Targets** | Managed Linux/Windows hosts | Cloud APIs, K8s, REST/Redfish, SSH, WinRM, SNMP devices, Storage arrays | Private/air-gapped DCs, VPCs, branch sites hosting network/storage/unsolicited feeds |
| **Deployment Unit** | Static Rust binary (`5` crates) on each host | Reusable Go package set inside collector runtime | Single Go binary (1+ replicas per site) |
| **Outbound Protocol to Platform** | mTLS gRPC `:9443` ONLY (`SEC-11`) | Emits `Envelope` via gateway ingest | mTLS gRPC `:9443` / HTTPS ingest via gateway |
| **Local Durability Buffer** | `agent-buffer` (SQLite bounded buffer) | Delegated to hosting Site Collector | `collectors/internal/sitebuf/buffer.go:15-23` (`64 MiB` total / `4 MiB` item FIFO `.rec`) |
| **Declarative Packs / Checks** | Signed exec/WASM checks (`SEC-15`), opt-in `local-json` | `storagepacks` + `mapper/` (`cel-go` cost `<= 10,000`) | Universal Signed Profile Packs (`universal-profile-pack.v1`, backwards-compatible with `storage-profile.v1`) |
| **Unsolicited Listeners** | None | None | SNMP Trap `:162`, Syslog `:514`/`6514` TLS, NetFlow v9/IPFIX `:2055`, sFlow `:6343` (planned Phase 50–51) |
| **Edge 1m Pre-Aggregation** | N/A | N/A | Optional 1m aggregation for high-volume flows & repetitive traps (`D-05`, planned Phase 51) |
| **Auto-Discovery & Fingerprinting** | Host self-registration heartbeat | Protocol-level probes | Allowlisted CIDR/seed scan, `sysObjectID`/API fingerprinting, L2/L3/SAN edges (`discovered_staged` vs. `auto-enroll`) |
| **HA / Sharding** | N/A (1 agent per host) | Uses `shard.ShardForTarget` | Consistent-hash ring with virtual nodes (upgrading `collectors/internal/shard/ring.go:17` in Phase 50) |
| **Secrets Handling** | mTLS cert + no DB creds (`SEC-11`) | Vault KVv2 `secret_ref` (`collectors/internal/vault/`) | Site-local or central Vault KVv2 `secret_ref` |

---

## 2. OS & Protocol Support Matrix

Classification values: `verified` (present & confirmed in repo on disk), `planned` (locked in Phase 48 contracts, runtime in Phases 50–51), `unsupported` (explicitly out of scope).

| Domain / Protocol | Strategy | Port / Transport | Status | Evidence / Notes |
|---|---|---|---|---|
| **Linux host metrics/logs** | Host Agent | `/proc`, mTLS `:9443` | `verified` | `agent/crates/` (`agent-metrics`, `agent-logs`, `agent-transport`) |
| **Windows host metrics/logs** | Host Agent | Win32 APIs, mTLS `:9443` | `verified` | `agent/crates/` (`AGENTS.md`) |
| **Loopback `local-json` pull** | Host Agent | `127.0.0.1` (`<= 1 MiB`) | `verified` | `AGENTS.md` (opt-in puller) |
| **Storage REST/Redfish packs** | Site Collector | HTTPS (allowlisted `POST`/`GET`) | `verified` | `collectors/internal/storageengine/`, `storagepacks/hitachicm/` (simulator-verified; live array pending) |
| **SNMP v2c/v3 scalar polling** | Agentless / Site | UDP `:161` | `verified` | `collectors/internal/snmp/` (basic package exists; unverified on live gear) |
| **SNMP `GetBulk` sub-minute tables** | Site Collector | UDP `:161` | `planned` | `0` hits for `GetBulk` on disk; Phase 50 (`D-02`) |
| **SNMP Traps** | Site Collector | UDP `:162` | `planned` | `0` hits for `snmptrap|TrapListener`; Phase 50 (`D-02`) |
| **Syslog / TLS Syslog** | Site Collector | UDP/TCP `:514`, TLS `:6514` | `planned` | `0` hits for `ListenSyslog`; Phase 50 (`D-02`) |
| **NetFlow v9 / IPFIX** | Site Collector | UDP/TCP `:2055` | `planned` | `0` hits for `FlowRecord|NetFlow|IPFIX`; Phase 51 (`D-02`) |
| **sFlow** | Site Collector | UDP `:6343` | `planned` | `0` hits for `sFlow`; Phase 51 (`D-02`) |
| **SSH / WinRM / K8s / Cloud** | Agentless / Site | `:22` / `:5985-5986` / HTTPS | `verified` | `collectors/internal/{ssh,winrm,k8s,cloud}/` (packages present; live integration tests pending) |
| **Direct DB sink in release agent** | Host Agent | DB drivers | `unsupported` | Forbidden by `SEC-11` (`AGENTS.md`) |
| **Unsigned exec/profile packs** | Agent / Site | Any | `unsupported` | Rejected by Ed25519 verification (`SEC-15`, `D-01`) |
| **Unbounded internet/CIDR scans** | Site Collector | Any | `unsupported` | Blocked by SSRF policy + explicit allowlist (`D-04`) |

---

## 3. Sequence Diagrams

### 3.1 Auto-Discovery & Universal Profile Pack Auto-Match (`D-01`, `D-04`)

```mermaid
sequenceDiagram
    participant CP as Control Plane (api/)
    participant SC as Go Site Collector
    participant Net as Target Device / Array
    participant GW as Gateway (:9443)

    CP->>SC: Sync signed universal-profile-pack.v1 + CIDR allowlist
    SC->>SC: Verify Ed25519 pack signature (reject unsigned)
    SC->>Net: Bounded SSRF-guarded probe (SNMP sysObjectID / Redfish / API)
    Net-->>SC: Fingerprint + L2/L3/SAN neighbors (LLDP/CDP/ARP/BGP/WWPN)
    SC->>SC: Match fingerprint -> Universal Profile Pack
    alt Policy = discovered_staged
        SC->>GW: Emit EntityBatch (state=discovered_staged)
        GW-->>CP: Queue for operator approval in UI
    else Policy = auto-enroll
        SC->>GW: Emit EntityBatch (state=active) + begin polling
    end
```

### 3.2 Site-Collector Unsolicited Listener, Edge 1m Pre-Aggregation & HA Failover (`D-02`, `D-05`)

```mermaid
sequenceDiagram
    participant Dev as Switch / Router / Server
    participant SC1 as Site Collector A (Ring Owner)
    participant SC2 as Site Collector B (HA Peer)
    participant Buf as sitebuf FIFO (64 MiB .rec)
    participant GW as Gateway (:9443)

    Dev->>SC1: SNMP Trap (:162) / Syslog (:514/:6514) / Flow (:2055/:6343)
    SC1->>SC1: Optional edge 1m pre-aggregation (top-talkers + trap dedup)
    SC1->>Buf: Append atomic .rec segment
    alt Gateway reachable
        Buf->>GW: Batch upload via mTLS (Envelope + idempotency_key)
        GW-->>Buf: Ack -> unlink .rec segment
    else WAN outage
        Buf->>Buf: Retain FIFO up to 64 MiB cap
    end
    Note over SC1,SC2: On SC1 failure, consistent-hash ring<br/>reassigns only ~1/N polling targets to SC2<br/>(replaces modulo FNV-1a at shard/ring.go:17)
```

---

## 4. Universal Profile Pack Backwards Compatibility (`D-01`)

- Existing storage profile packs declare `apiVersion: "zenvora/storage-profile/v1"` (`storage/profiles/schema/storage-profile.v1.schema.json:22`).
- `universal-profile-pack.v1` (authored in Wave 4, `48-07`) generalizes the manifest to support `snmp_getbulk`, `rest_redfish`, `ssh`, `winrm`, and `local_json` collectors plus CEL health rules.
- An adapter maps existing `storage-profile.v1` manifests losslessly into `universal-profile-pack.v1` so zero existing storage packs (`hitachi-configuration-manager`, `dell-powerstore`) break during the Phase 50 transition.
- Mapper safety limits remain enforced uniformly (`mapper/profile.go:10-14`: `16` labels, `128` bytes/value, `128` rules, `10,000` items, CEL cost `10,000`).
