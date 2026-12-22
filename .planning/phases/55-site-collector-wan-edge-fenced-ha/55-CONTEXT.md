# Phase 55: Shared Agentless Runtime, Site Collector WAN Buffering, Edge Reduction & Fenced HA - Context

**Gathered:** 2026-12-18 (updated 2026-12-22)  
**Status:** Ready for planning  
**Baseline Commit:** `8e18c2c` (+ uncommitted Phase 54 stabilization closeout; historical Phase 55 context baseline: `ad2a0f7`)

<domain>
## Phase Boundary

Deliver Workstream D (`49-13`..`49-18`) from [07-HUMMINGBIRD-PHASE-49-IMPLEMENTATION-AND-TCO.md](file:///c:/Users/abhim/code_playground/Zenvora/ai-workspace/prompts/specs/07-HUMMINGBIRD-PHASE-49-IMPLEMENTATION-AND-TCO.md):
- Consolidate shared agentless runtime interfaces (bounded concurrency, per-target budgets, jitter, circuit breaking, non-logging Vault `secret_ref` retrieval, per-job/per-target health) across `collectors/internal/{snmp,winrm,ssh,k8s,cloud,restapi}` without merging protocol adapters (`49-13`).
- Package `collectors/cmd/collectors/main.go` as a single deployable Go Site Collector binary with `/healthz` + `/readyz` HTTP endpoints, OS/arch build matrix, systemd (`deploy/storage-collector/zenvora-site-collector.service`) + Windows service lifecycle scripts, checksums, and CycloneDX SBOM integration (`deploy/airgap/generate-sbom.py`), leaving the Rust universal host agent (`agent/`) untouched (`49-14` -> `docs/implementation/phase-49/site-collector-design-and-operations.md`).
- Extend `collectors/internal/sitebuf/buffer.go` (`64 MiB` `.rec` FIFO) with per-tenant/source quotas, outbound batch compression using Go stdlib `compress/gzip` / gRPC gzip, jittered retry/backoff, backpressure, explicit loss/eviction audit metrics, and `queue_depth`/`oldest_record_age`/`bytes_buffered`/`replay_rate`/`dropped_records` telemetry (`49-15` -> `docs/implementation/phase-49/wan-buffering-and-recovery.md`).
- Extend `collectors/internal/netflow/flowagg.go` with configurable raw-flow preservation/forwarding policies, sampling/late-record accounting, pre/post reduction ratio & bytes-saved counters, and source-vs-aggregated reconciliation (`49-16`).
- Extend `collectors/internal/snmptrap/listener.go` with configurable trap deduplication & occurrence-aggregation windows (`occurrence_count`, `first_seen`, `last_seen`, transport-duplicate vs repeated-occurrence separation) while **never** suppressing clear/recovery state transitions (`49-17` -> `docs/implementation/phase-49/edge-aggregation-validation.md`).
- Implement lease-backed ownership, monotonic epoch fencing tokens, graceful rebalance, abrupt lease-expiry takeover, and partition self-fencing on top of `collectors/internal/shard/consistent.go` (`shard/lease.go`) covering stateful `flowagg` and `snmptrap` windows (`49-18`).

</domain>

<decisions>
## Implementation Decisions

### Carried Forward (2026-12-18)
- **D-55-01 (Zero New Dependencies in `collectors/go.mod`):** `collectors/go.mod:10-21` does **not** include `klauspost/compress` (only `gateway/go.mod:38` does). Use Go stdlib `compress/gzip` and/or gRPC's built-in `google.golang.org/grpc/encoding/gzip` for `sitebuf` outbound WAN batch compression so `collectors/go.mod` adds zero external dependencies.
- **D-55-02 (Preserve Rust Universal Host Agent):** Keep `agent/` exclusively as the Rust universal host agent (`2.75 MiB` release binary, `7.36 MiB` idle RSS); never rewrite the host agent in Go.
- **D-55-03 (Reuse `sitebuf`, `netflow`, `snmptrap`, `shard/consistent.go`, and `deploy/storage-collector/`):** Extend existing packages in place rather than creating duplicate collector/buffer/sharding packages.
- **D-55-04 (Lease + Fencing Beyond Consistent Hashing):** `ADR-004` covered consistent hashing (`collectors/internal/shard/consistent.go:25-60`), which alone is not HA (`49-18`). Add `shard/lease.go` with explicit lease TTL, monotonic epoch fencing tokens, and partition self-fencing, and document the ADR extension note.
- **D-55-05 (Loss-Aware Edge Reduction):** Neither `sitebuf` overflow nor `flowagg`/`snmptrap` edge reduction may silently discard data; every eviction/drop/aggregation emits explicit counters and audit metadata, and SNMP clear/recovery traps bypass suppression.

### Phase 54 Sequencing & Baseline (2026-12-22)
- **D-55-06 (Commit Phase 54 Before Editing Phase 55):** Gate Phase 55 execution on the approved Phase 54 closeout commits so Phase 55 starts from a clean baseline (specifically resolving overlap on `gateway/cmd/gateway/main.go`, modified in `54-06` and targeted by `55-02`). Update baseline reference to `8e18c2c` (+ uncommitted Phase 54 closeout; keep `ad2a0f7` as historical reference). Retain existing plans `55-01..05` and apply targeted refreshes only where decisions changed.

### `sitebuf` Quota, Backpressure & Compression (2026-12-22)
- **D-55-07 (Per-Tenant Oldest-First Eviction + Hysteresis Backpressure + Fallback Framing):** When a tenant/source hits its disk quota in `collectors/internal/sitebuf/buffer.go` (`64 MiB` global default cap), evict the oldest record from that same tenant/source (never another tenant's) and emit explicit audit counters; reject new writes only when the global cap is full and no victim remains. Signal `Backpressured=true` at `0.80` high-water ratio and clear at `0.65` hysteresis. Outbound stdlib `compress/gzip` batch framing preserves an uncompressed fallback header + gzip flag for rolling-upgrade compatibility with older receivers.

### Fenced HA Lease Store & Self-Fencing (2026-12-22)
- **D-55-08 (`InMemoryLeaseStore` Only + Fail-Closed Self-Fencing + Opt-In Flag):** Ship the `LeaseStore` interface and `InMemoryLeaseStore` only in Phase 55 (honoring `D-55-01` — `collectors/go.mod` carries no Postgres or Valkey clients); defer concrete Valkey/Postgres lease adapters to real-server validation. Enforce fail-closed partition self-fencing: when lease renewal fails past TTL minus `1/3` safety margin, immediately stop flushing stateful `flowagg`/`snmptrap` windows and drop ownership until re-acquired with a higher monotonic epoch. Keep existing default shard modes (`modulo` / `consistent_hash`) unchanged; opt in to fenced leases via `SHARD_LEASE_ENABLED=true`.

### Edge Reduction & Gateway gzip (2026-12-22)
- **D-55-09 (`RawMode="none"` Default, Two-Class Trap Dedup, Gateway gzip Init):** Default `collectors/internal/netflow/flowagg.go` `RawMode` to `"none"` (aggregate-only), supporting configurable `"sampled"`, `"all"`, and `"on_overflow"`. In `collectors/internal/snmptrap/listener.go`, separate transport duplicates (exact bytes/request ID within a short window) from repeated occurrences (normalized varbinds excluding volatile uptime/timestamps over the aggregation window), while **always** bypassing suppression for clear/recovery OIDs and severity transitions. Register `_ "google.golang.org/grpc/encoding/gzip"` in `gateway/cmd/gateway/main.go` (minimal 1-line diff matching `55-02-PLAN.md`, applied after Phase 54 commits land).

### Agent Discretion
- Exact tuning constants inside `InMemoryLeaseStore` and unit test timing margins.
- Internal helper decomposition inside `collectors/internal/runtime/runner.go` and `collectors/internal/sitebuf/buffer.go`.

</decisions>

<canonical_refs>
## Canonical References

**Downstream agents MUST read these before planning or implementing.**

### Project & Phase Governance
- `AGENTS.md` — Bounded resources, `SEC-15`, `[HUMAN REVIEW]` SSRF & `cel-go` sandbox rules.
- `ai-workspace/prompts/specs/07-HUMMINGBIRD-PHASE-49-IMPLEMENTATION-AND-TCO.md` — Work packages `49-13`..`49-18`.
- `docs/validation/stabilization-closeout-report.md` — Phase 54 5-bucket commit split and pending closeout items gating Phase 55 execution (`D-55-06`).
- `docs/adr/ADR-004-collection-strategies-profile-packs-autodiscovery.md` — Consistent-hash strategy ADR to extend with lease + fencing note (`D-55-04`).

### Collector & Gateway Source
- `collectors/go.mod` — Direct dependency inventory (zero new external deps permitted per `D-55-01`).
- `collectors/cmd/collectors/main.go` — Site Collector entrypoint (`TargetSpec`, `ConsistentHashRing`, `sitebuf`, `ratelimit`).
- `collectors/internal/sitebuf/buffer.go` — Existing `64 MiB` `.rec` FIFO disk buffer (`8,162` bytes).
- `collectors/internal/netflow/flowagg.go` — Existing `100,000`-flow windowed aggregator (`4,493` bytes).
- `collectors/internal/snmptrap/listener.go` — Existing bounded UDP trap listener (`65535` bytes, `1024` queue, `8,032` bytes).
- `collectors/internal/shard/consistent.go` — Existing FNV-1a virtual-node ring.
- `gateway/cmd/gateway/main.go` — Gateway entrypoint receiving `_ "google.golang.org/grpc/encoding/gzip"` after Phase 54 commits land (`D-55-09`).
- `deploy/storage-collector/zenvora-site-collector.service` — Existing systemd unit.

</canonical_refs>

<code_context>
## Existing Code Insights

### Reusable Assets
- `collectors/internal/ratelimit/` already provides `TargetLimiter` (`collectors/cmd/collectors/main.go:117`).
- `collectors/internal/vault/` already provides `SecretRef` retrieval for collectors.
- `collectors/internal/restapi/ssrf.go` already enforces connect-time SSRF pinning.

### Established Patterns
- `collectors/go.mod:10-21` has zero compression (`klauspost/compress`) and zero DB/Valkey client dependencies; stdlib `compress/gzip` and `google.golang.org/grpc/encoding/gzip` are available without adding dependencies.
- `gateway/cmd/gateway/main.go` currently has uncommitted Phase 54 Q1 changes (`mountFlowsHandler` + removed unspooled Lite `/v1/flows`) and does not yet import `google.golang.org/grpc/encoding/gzip`.

### Integration Points
- `collectors/internal/runtime/runner.go` (planned in `55-01`) wraps `ratelimit.TargetLimiter` and `vault.CredentialProvider`.
- `collectors/cmd/collectors/main.go` (planned in `55-05`) wires `/healthz` + `/readyz`, shared runner, and opt-in `SHARD_LEASE_ENABLED=true`.

</code_context>

<specifics>
## Specific Ideas

- Ensure `snmptrap` deduplication keys normalize varbinds excluding volatile timestamps/uptime while preserving `clear`/`recovery` OIDs and severity transitions.
- Apply `D-55-07`, `D-55-08`, and `D-55-09` explicitly to `55-02-PLAN.md`, `55-03-PLAN.md`, `55-04-PLAN.md`, and `55-05-PLAN.md` if refreshing plans before execution.

</specifics>

<deferred>
## Deferred Ideas

- Concrete Postgres/Valkey `LeaseStore` adapters → real-server validation / follow-up phase (keeps `collectors/go.mod` dependency-free per `D-55-01` & `D-55-08`).
- ClickHouse storage benchmarks, archive restore, query budgets, security suite, and ops runbooks → **Phase 56**.
- End-to-end WAN reduction vs raw forwarding benchmarks on identical datasets → **Phase 57** (`49-30`).

</deferred>

---

*Phase: 55-Shared Agentless Runtime, Site Collector WAN Buffering, Edge Reduction & Fenced HA*
*Context gathered: 2026-12-18 (updated 2026-12-22)*
