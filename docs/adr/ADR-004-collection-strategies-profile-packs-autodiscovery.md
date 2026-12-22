# ADR-004: Collection Strategies, Universal Profile Packs & Site-Collector HA (`48-05`)

- **Status:** Accepted (architecture contract locked; runtime rollout queued in Phases 50–51)
- **Date:** 2026-12-16
- **Requirements:** `48-05`, `D-01`, `D-02`, `D-04`, `D-05`
- **Baseline:** `ad2a0f7` + Wave 1 audit (`docs/architecture/phase-48/current-architecture.md`, `gap-matrix.md`)

## Context

Enterprise estates span Linux/Windows hosts, Kubernetes clusters, cloud APIs, SNMP network gear, storage arrays, and air-gapped remote sites. Without strict boundaries between collection runtimes, teams tend to build duplicate host agents, vendor-specific collector daemons, or unguarded polling loops that violate `SEC-11` (agent isolation) and explode operational TCO.

Audit findings verified on disk:
- **Host Agent:** `agent/crates/` contains 5 Rust crates (`agent-buffer`, `agent-core`, `agent-logs`, `agent-metrics`, `agent-transport`) — zero unsafe code, Ed25519 signed execution (`SEC-15`), mTLS-only to gateway (`:9443`).
- **Agentless & Site Collectors:** `collectors/internal/` contains 14 Go packages (`cloud`, `k8s`, `ratelimit`, `restapi`, `shard`, `sitebuf`, `snmp`, `ssh`, `storageengine`, `storagepacks`, `storageprofile`, `storagerules`, `vault`, `winrm`).
- **Reusable Disk Buffer:** `collectors/internal/sitebuf/buffer.go:15-23` implements a `64 MiB` total / `4 MiB` item atomic `.rec` FIFO disk buffer.
- **Storage Profile Pack Foundation:** `storage/profiles/schema/storage-profile.v1.schema.json` + `collectors/internal/storagepacks/` implement Ed25519-signed declarative storage packs (`zenvora/storage-profile/v1`).
- **Sharding Gap (verified):** `collectors/internal/shard/ring.go:17` computes modulo FNV-1a (`h.Sum64() % uint64(shardCount)`), which reshuffles most targets when collector replica count changes.
- **Missing Listeners & Flows (verified negative greps):** `0` hits for `GetBulk|snmptrap|TrapListener|ListenSyslog` in `collectors/`, `gateway/`, `proto/`, and `0` hits for `FlowRecord|NetFlow|IPFIX|sFlow` across `collectors/`, `gateway/`, `proto/`, `agent/`, `storage/`.

## Decision

1. **Lock exactly three collection strategies — never build a second host agent:**
   - **Strategy 1 — Universal Rust Host Agent (`agent/`):** Single lightweight static Rust binary (`agent/crates/`) for managed Linux/Windows hosts. Handles OS metrics, logs, heartbeats, signed exec/WASM checks (`SEC-15`), and opt-in loopback `local-json`. Talks **exclusively** to `gateway/` over mTLS (`:9443`, `SEC-11`).
   - **Strategy 2 — Agentless Runtime (`collectors/internal/`):** Go packages polling remote APIs and hosts without installing an agent (`snmp`, `winrm`, `ssh`, `k8s`, `cloud`, `restapi`, `storageengine`). Uses connect-time DNS-pinning SSRF guard and Vault KVv2 `secret_ref` resolution (`collectors/internal/vault/`).
   - **Strategy 3 — Single-Binary Go Site Collector (`collectors/`):** Deployable per datacenter/VPC/air-gap site, bundling the Agentless Runtime plus:
     - Existing bounded FIFO disk buffer (`collectors/internal/sitebuf/buffer.go:15-23`, `64 MiB` / `4 MiB` per item).
     - Existing storage packs (`collectors/internal/storagepacks/`) generalized into **Universal Signed Profile Packs (`universal-profile-pack.v1`)** with 100% backwards compatibility for `zenvora/storage-profile/v1` via adapter (`D-01`).
     - **Unsolicited network listeners (`D-02`):** SNMP Trap (`:162`), Syslog (`:514` UDP/TCP, `:6514` TLS), NetFlow v9 / IPFIX (`:2055`), and sFlow (`:6343`).
     - **Sub-minute SNMP `GetBulk` table polling (`D-02`):** `ifXTable`, BGP/OSPF, and Entity-MIB with counter-wrap/delta semantics.
     - **Optional edge 1-minute pre-aggregation (`D-05`):** Aggregates raw flows and repetitive traps into 1-minute summaries at the site edge before upstream mTLS upload, reducing WAN egress and ClickHouse write load.
     - **Auto-Discovery & Topology Discovery (`D-04`):** Bounded, SSRF-guarded allowlisted CIDR/seed scans, `sysObjectID`/API fingerprinting to auto-match Universal Profile Packs, L2/L3/SAN edge discovery (`LLDP`, `CDP`, `ARP`/`BGP`, `WWPN`/`IQN`), and explicit `discovered_staged` vs. `auto-enroll` onboarding policy.
2. **Upgrade HA sharding to consistent hashing (`D-05`):**
   - Replace modulo FNV-1a at `collectors/internal/shard/ring.go:17` with a **consistent-hash ring with virtual nodes** (implemented in Phase 50) so adding or failing over a Site Collector replica reassigns only ~`1/N` targets instead of reshuffling the entire site.
3. **Enforce uniform security and resource caps across all three strategies:**
   - Mapper hard caps (`mapper/profile.go:10-14`): `DefaultMaxLabels = 16`, `DefaultMaxValueBytes = 128`, `MaxRulesPerProfile = 128`, `MaxItemsPerPayload = 10_000`, `cel-go` cost limit `10,000`.
   - Ed25519 signature verification required for both agent exec/WASM checks (`SEC-15`) and Universal Profile Packs (`D-01`).
   - Credentials live exclusively in Vault referenced by `secret_ref`.

## Rejected Alternatives

| Alternative | Why Rejected |
|---|---|
| **Build a second Go or Python host agent** | Fragments deployment, doubles CVE/audit surface, and gives up the Rust agent's `2.75 MiB` binary / `7.36 MiB` idle RSS footprint (`AGENTS.md`). |
| **Per-vendor collector microservices** | Duplicates auth lifecycle, SSRF protection, buffering, sharding, and Helm templates; rejected in `ADR-002` D2 and reinforced here for all non-storage domains. |
| **Keep modulo FNV-1a (`shard/ring.go:17`) for multi-collector HA** | Any replica failure or scale-out reshuffles up to `(N-1)/N` targets simultaneously, causing polling gaps and connection storms on switches/arrays. |
| **Unbounded CIDR auto-discovery or direct central-API probing** | Creates lateral-movement/SSRF risk and fails in private/air-gapped datacenter networks; discovery must run on the Site Collector against explicit allowlisted CIDRs/seeds. |
| **Ship raw unaggregated flow/trap storms over WAN by default** | Inflates WAN bandwidth and ClickHouse ingest costs; optional edge 1m pre-aggregation preserves top-talker and incident fidelity at a fraction of the TCO. |

## Consequences

- **Positive:** Clear ownership boundaries eliminate duplicate collection code and protect `SEC-11` / `SEC-15` invariants.
- **Positive:** Reusing `sitebuf`, `storagepacks`, `restapi`, `vault`, and `mapper` lets Phase 50–51 focus on `GetBulk`, listeners, flow parsing, consistent-hash ring, and auto-discovery rather than rewriting transport plumbing.
- **Trade-off:** Site Collector requires elevated/capabilities binding (or non-privileged port remapping via DaemonSet/Service) for UDP `:162` and `:514`.
- **Trade-off:** Consistent-hash HA ring upgrade remains deferred to Phase 50 runtime implementation; single-replica-per-site deployments continue to use `shard/ring.go:17` safely until then.

## ADR-004 Extension (Phase 55 / 49-18): Lease-Backed Ownership & Monotonic Epoch Fencing

- **Date:** 2026-12-22
- **Requirements:** `P55-06`, `49-18`, `D-55-04`, `D-55-08`
- **Decision (`B-6 / Q-55-03`):** Option `a` — eager pre-fence flush on `GracefulRelease`; drop in-flight window and increment `StaleEpochDropped` when already fenced (`IsFenced() == true`) or when epoch validation fails. Do not spool old-epoch records locally.

### Why Consistent Hashing Alone Is Not HA

`ConsistentHashRing` (`collectors/internal/shard/consistent.go`) minimizes target movement during scale-out/scale-in, but it does **not** prevent split-brain polling or stale stateful-window flushes (`flowagg`, `snmptrap`) when two collector replicas temporarily disagree on membership or when a partitioned collector can still reach devices and central gateway.

### Lease & Fencing Contract (`collectors/internal/shard/lease.go`)

1. **Lease-backed ownership (`LeaseStore`):** Every shard/target group lease carries `(Key, OwnerID, Epoch, AcquiredAt, ExpiresAt)`. `Acquire` grants ownership only when absent or expired (`ExpiresAt <= now`), returning `ErrLeaseHeld` if another live owner holds it.
2. **Monotonic fencing tokens (`Epoch uint64`):** `Epoch` strictly increases per key and never regresses across `Release` or expiry. `Renew`, `Release`, `ValidateFencingEpoch`, and `FencingGuard` reject mismatched owners or older epochs with `ErrStaleEpoch`.
3. **Graceful rebalance vs. abrupt takeover:**
   - **Graceful rebalance:** `GracefulRelease(ctx, onDrain)` drains stateful `flowagg`/`snmptrap` windows while still holding the lease, then releases it so the next peer acquires `Epoch + 1` with zero overlap.
   - **Abrupt takeover:** After a crashed/frozen owner misses renewal past `LeaseTTL`, a healthy peer acquires `Epoch + 1`. Any delayed flush or renewal from the old owner is rejected with `ErrStaleEpoch`.
4. **Fail-closed partition self-fencing (`TTL - TTL/3`):** `LeaseManager` enforces a safety deadline at `ExpiresAt - LeaseTTL/3`. If a renewal fails or the clock reaches the safety margin, the node immediately drops local ownership, sets `IsFenced() == true`, and invokes `OnFenced`.
5. **Mid-flush stale-epoch disposition (`B-6 / Q-55-03` Option `a`):** Once fenced or failing `ValidateFencingEpoch`, `FlushWithFencing` and `GracefulRelease` drop the in-flight window without flushing and increment `StaleEpochDropped()` for metrics and `/readyz` audit visibility.

### Scope Boundary (`local_only` — `D-55-08`)

Phase 55 ships **`InMemoryLeaseStore` ONLY** (`local_only`) with **zero new external dependencies** in `collectors/go.mod` (`D-55-01`). It deterministically verifies single-process ownership, monotonic epoch fencing, graceful rebalance, abrupt takeover, and self-fencing contracts offline. Multi-node split-brain HA requires a real distributed `LeaseStore` adapter (e.g., Valkey/Postgres) and `[HUMAN REVIEW]` security sign-off during real-server validation (`docs/validation/real-server-validation-register.md`).
