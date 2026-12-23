# Phase 55: Shared Agentless Runtime, Site Collector WAN Buffering, Edge Reduction & Fenced HA

*   **Author:** Abhimanyu Kumar
*   **Status:** Implemented (`576ba11`, EGM Goldfish review resolved; `B-6` / `Q-55-03` closed as option `a`; human/real-server reviews deferred). See `docs/designs/2026-12-24_DRIFT_REPORT.md` for minor post-execution deltas (`zsb1FlagControl`, unwired `sitebuf`/`netflow`/`snmptrap` tuning fields, and `syslog` `EnqueueErrors` fixed on `2026-12-24`).
*   **Date:** 2026-12-22
*   **Baseline Commit:** `576ba11` (historical planning baseline: `8e18c2c` / `ad2a0f7`)
*   **Source Plans:** `.planning/phases/55-site-collector-wan-edge-fenced-ha/55-01-PLAN.md` through `55-05-PLAN.md` and `55-CONTEXT.md` (`D-55-01`..`D-55-09`)

--------------------------------------------------------------------------------

## Reference Glossary

| Token | Meaning |
|---|---|
| `Workstream D` / `49-13..49-18` | Phase 49 site-collector workstream requirements consolidated into Phase 55 (`P55-01..P55-06`). |
| `P55-01..P55-06` | Phase 55 deliverables: `01` bounded agentless runtime, `02` single-binary Site Collector packaging & SBOM, `03` `sitebuf` quotas/gzip/backpressure, `04` NetFlow edge aggregation, `05` SNMP trap dedup & clear bypass, `06` lease-backed fenced HA. |
| `D-55-01..D-55-09` | Locked context decisions recorded in `.planning/phases/55-site-collector-wan-edge-fenced-ha/55-CONTEXT.md`. |
| `T-55-01..T-55-SC` | Security threat IDs tracked for Phase 55 (`SC` = supply chain / dependency guard). |
| `[HUMAN REVIEW]` | Gate requiring human security/architecture sign-off before merge; never self-approved by automation (`docs/validation/real-server-validation-register.md`). |
| `google.golang.org/grpc/encoding/gzip` | Standard gzip codec bundled inside existing `google.golang.org/grpc v1.85.0` (`collectors/go.mod:19` and `gateway/go.mod`); registering it adds zero new Go modules. |

--------------------------------------------------------------------------------

## Overview

Phase 55 consolidates Workstream D (`49-13`..`49-18` / `P55-01`..`P55-06`) into the existing Go Site Collector binary (`collectors/cmd/collectors/main.go`) without modifying the Rust universal host agent (`agent/`) and without adding any external dependencies to `collectors/go.mod`. It covers six areas:

1. Shared bounded agentless runtime (`collectors/internal/runtime/runner.go`), jittered backoff with bounded limiter map (`ratelimit/limiter.go`), and non-logging `secret_ref` error redaction (`vault/provider.go`).
2. `sitebuf` v1 binary segment framing, per-tenant/source disk quotas with reserved control headroom, stdlib `compress/gzip` compression, `0.80`/`0.65` hysteresis backpressure, background replay draining, jittered retry, and explicit loss-audit metrics (`collectors/internal/sitebuf/buffer.go` + gRPC gzip registration on `gateway/cmd/gateway/main.go`).
3. Loss-aware NetFlow edge aggregation (`collectors/internal/netflow/{types,flowagg,listener}.go`) with configurable `RawMode` (`"none"` default), sampling/late-record accounting, and packet/byte reconciliation.
4. Two-class SNMP trap deduplication (`collectors/internal/snmptrap/listener.go`) separating transport duplicates from repeated occurrences while checking clear/recovery traps before rate limiting and bypassing suppression on clears and severity transitions.
5. Lease-backed ownership, monotonic epoch fencing, graceful rebalance, and fail-closed partition self-fencing (`collectors/internal/shard/lease.go`) layered on top of `collectors/internal/shard/consistent.go`, plus an `ADR-004` extension note.
6. End-to-end wiring into `collectors/cmd/collectors/main.go` (`--config` JSON, extending existing `buildCollectorHealthMux` on `ZENVORA_COLLECTORS_HEALTH_LISTEN`, `flowBatchToEnvelope` fixing the `main.go:258-270` JSON-in-proto mismatch, opt-in `SHARD_LEASE_ENABLED=true` gated by `SHARD_LEASE_ALLOW_LOCAL_ONLY=true`), cross-platform build/checksum scripts, Windows service script, `zenvora-site-collector.service` update, and CycloneDX 1.5 SBOM inclusion (`deploy/airgap/generate-sbom.py`).

## The Problem

Inspecting the current codebase exposes six concrete defects and operational gaps:

1. **Unbounded poll fan-out:** `collectors/cmd/collectors/main.go:331-369` spawns one goroutine per owned target without a bounded worker pool, per-target timeout budget, circuit breaker, or per-target health state across `{snmp, winrm, ssh, k8s, cloud, restapi}`.
2. **Secret-path exposure risk in collector errors:** `collectors/internal/vault/provider.go:99,101,104,171` interpolates full Vault `path` (`tenants/<id>/<ref>`) into returned errors and lacks a shared `RedactSecretError` wrapper before error text enters logs.
3. **Noisy-neighbor `sitebuf` eviction & uncompressed WAN egress:** `collectors/internal/sitebuf/buffer.go:52-56` tracks only `{id, seq, size}` from flat `00000001.rec` files. One noisy tenant/source can evict every other tenant's buffered records during a WAN outage, payloads ship uncompressed, and `gateway/cmd/gateway/main.go` does not register `google.golang.org/grpc/encoding/gzip`.
4. **JSON-in-proto bug on `flowagg` flush:** `collectors/cmd/collectors/main.go:258-270` calls `json.Marshal(flows)` and passes raw JSON into `diskBuf.Enqueue(payload)`, whereas the `sitebuf.Flush` callback in `collectors/cmd/collectors/main.go:319-329` calls `proto.Unmarshal(payload, &env)` (note: `sitebuf.Flush` itself at `buffer.go:257-283` is payload-agnostic).
5. **Incomplete edge reduction accounting:** `collectors/internal/netflow/flowagg.go:22-56` lacks raw-flow forwarding modes, sampling-rate handling, late-record accounting, and reduction-ratio counters; `collectors/internal/snmptrap/listener.go` lacks transport-duplicate vs repeated-occurrence separation, and `main.go:193-198` passes no `Mappings` (so `l.clears` is empty in the daemon binary).
6. **Consistent hashing without fencing is not HA:** `collectors/internal/shard/consistent.go:25-100` partitions targets across peers via FNV-1a virtual nodes (`DefaultVirtualNodes = 150`; `main.go:83` currently passes `64`), with no lease TTL, monotonic epoch fencing token, or partition self-fencing to stop split-brain flushes after a network partition or crash.

## Goals

*   Enforce bounded worker concurrency, per-target timeout budgets, per-target circuit breaking (`closed` -> `open` -> `half_open`), jittered backoff, bounded limiter maps, and redacted error reporting across all 6 agentless collector adapters without merging them (`P55-01`).
*   Deliver a single-binary Go Site Collector with JSON `--config`, extended `/healthz`, `/readyz` (`503` when self-fenced or `sitebuf` unhealthy, no forbidden labels), and `/metrics` on `ZENVORA_COLLECTORS_HEALTH_LISTEN`, OS/arch build + SHA-256 checksum scripts (`linux/amd64`, `linux/arm64`, `windows/amd64`), Windows service lifecycle script, updated `zenvora-site-collector.service`, and CycloneDX 1.5 SBOM coverage (`P55-02`).
*   Extend `sitebuf` with v1 binary segment headers, per-tenant/source oldest-first eviction with reserved control headroom (preventing cross-tenant and bulk-over-clear starvation), `0.80`/`0.65` hysteresis backpressure, stdlib `compress/gzip` framing with legacy uncompressed `.rec` fallback, poison-pill quarantine, background replay draining, jittered retry, and explicit loss-audit counters (`P55-03`).
*   Achieve packet/byte reconciliation in `netflow/flowagg.go` across normal, collapsed-port, sampled, late-record, and overflow cases with `RawMode="none"` default (`P55-04`).
*   Separate SNMP transport duplicates from repeated occurrences in `snmptrap/listener.go`, wire `Mappings` in `main.go`, check clear OIDs before rate limiting, and never suppress or delay clear/recovery traps or severity transitions (`P55-05`).
*   Layer `LeaseStore` + `InMemoryLeaseStore`, monotonic `Epoch uint64` fencing, graceful rebalance drain, and fail-closed partition self-fencing (TTL minus `1/3` safety margin) on top of `consistent.go`, opt-in via `SHARD_LEASE_ENABLED=true` + `SHARD_LEASE_ALLOW_LOCAL_ONLY=true` (`P55-06`).
*   Keep `collectors/go.mod` completely unchanged (`D-55-01`) and leave `agent/` (Rust universal host agent) completely untouched (`D-55-02`).

## Non-Goals

*   Rewriting or replacing the Rust universal host agent (`agent/`).
*   Adding any new external dependency to `collectors/go.mod` (no `klauspost/compress`, no Postgres/Valkey client libraries, no promoted YAML library).
*   Shipping concrete Postgres or Valkey `LeaseStore` adapters or `gateway/` mTLS `LeaseStore` RPCs in Phase 55 (deferred to real-server validation per `D-55-08`).
*   Adding an additive `FlowBatch` field (reserved tag `14` in `proto/zenvora/ingest/v1/ingest.proto:21`) in Phase 55 — Phase 55 encodes aggregated flows into `ingestv1.Envelope.Events` (`EventBatch`).
*   Modifying Phase 54 closeout files or starting Phase 55 edits to `gateway/cmd/gateway/main.go` before the Phase 54 5-bucket commit split lands (`D-55-06`).
*   ClickHouse storage benchmarks, archive restore, query budgets, security test suite, and ops runbooks (Phase 56).
*   End-to-end WAN reduction vs raw forwarding benchmarks on identical datasets (Phase 57 / `49-30`).
*   Self-approving any `[HUMAN REVIEW]` gate or claiming Linux `-race`, `systemd`, or multi-node cluster HA tests ran on Windows.

## Resolved Design Decisions & Remaining Open Questions

*   **`Q-55-01` (Resolved — `sitebuf` v1 segment header & legacy fallback):** Locked binary header format `[4B magic "ZSB1"][1B version=1][1B flags (bit0=gzip)][2B reserved][8B unix_nano][2B tenant_len][tenant_bytes][2B source_len][source_bytes][4B payload_crc32][payload]`. Headerless legacy `.rec` files fall back to `tenant_id="unknown"`, `source_id="legacy"`, `flags=0`. Corrupt/unmarshal poison pills quarantine/skip with `CorruptRecords` counter instead of stalling FIFO `Flush`.
*   **`Q-55-02` (Resolved — `--config` format):** Standardize on `.json` (`encoding/json`, zero `go.mod` changes per `D-55-01`). Update `deploy/storage-collector/zenvora-site-collector.service:11` to `--config /etc/zenvora/site-collector.json`. Precedence: `CLI flag > env var > config file > built-in defaults`.
*   **`Q-55-03` (Resolved — `B-6` option `a` — Stale-epoch mid-flush behavior):** Eager pre-fence flush on `GracefulRelease`; if already fenced (`IsFenced() == true`), drop the in-flight window with an explicit `StaleEpochDropped` audit counter (aligns with `D-55-08` fail-closed fencing without adding epoch-reconciliation replay logic to `gateway/`).
*   **`Q-55-04` (Resolved — Honest `49-18` HA scope):** `InMemoryLeaseStore` is single-process only. Require explicit `SHARD_LEASE_ALLOW_LOCAL_ONLY=true` alongside `SHARD_LEASE_ENABLED=true` (refuse startup otherwise), report `"ha_scope": "local_only"` in `/readyz`, and separate "local fencing contract verified offline" from "multi-node split-brain HA validated on real nodes".
*   **`Q-55-05` (Resolved — Baseline & line citations):** Updated to baseline `8e18c2c` (+ uncommitted Phase 54 closeout), `collectors/cmd/collectors/main.go:258-270` (`flowagg` `OnFlush`), and `collectors/go.mod:3` (`go 1.26.0`).

## Critical User Journeys (CUJs)

### CUJ 1: Noisy Tenant Outage Without Cross-Tenant or Clear-Trap Starvation
*   **Given**: A Site Collector with `sitebuf` configured (`MaxBytes = 64 MiB`, `MaxTenantBytes`, `MaxSourceBytes`, `ControlReserveRatio = 0.10`, `HighWaterRatio = 0.80`, clear hysteresis `0.65`) loses connectivity to the gateway.
*   **When**: Tenant A floods the buffer past its per-tenant quota with bulk metrics while Tenant B writes normal telemetry and SNMP clear traps arrive.
*   **Then**: `sitebuf` evicts Tenant A's oldest bulk segments only, protects control/event headroom so bulk writes never evict clear traps, emits `LossEvent` + increments `DroppedRecords`/`EvictedCount` (or `GlobalFullNoVictim` if global cap has no eligible victim), sets `Backpressured = true` above `0.80` (clearing at `0.65`), and replays Tenant B's records intact via background drainer once connectivity returns.

### CUJ 2: Failing Target Fault Isolation & Non-Leaking Health
*   **Given**: A Site Collector runs 6 protocol adapters through `runtime.Runner` with `MaxConcurrentJobs`, `TargetTimeout`, and `CircuitBreaker`.
*   **When**: One target times out or returns a Vault credential error containing `tenants/<id>/<ref>` and a secret value.
*   **Then**: That target's circuit transitions `closed` -> `open` after `FailureThreshold` failures without exhausting goroutines; `SecretRefSafeError` (`Unwrap() == nil`) redacts known `secret_ref`/path and secret values in logs and `TargetHealth.LastError`; `/readyz` on `ZENVORA_COLLECTORS_HEALTH_LISTEN` returns bounded status fields only (zero forbidden labels checked by `metrics_test.go:76-87`).

### CUJ 3: NetFlow Edge Reduction & SNMP Clear Bypass
*   **Given**: `netflow/flowagg.go` runs with `RawMode = "none"` and `snmptrap/listener.go` runs with `DedupWindow = 60s`, `TransportDupWindow = 2s`, and `Mappings` loaded from config.
*   **When**: High-volume flow records (including collapsed ephemeral ports, sampled records, late records, and overflow) and repeated traps (same key with varying `sysUpTime`, plus a matching clear/recovery trap) arrive.
*   **Then**: Sum of input flow packets and bytes (accounting for `SamplingRate`) equals sum of flushed `AggregatedFlow` packets and bytes; transport duplicates do not inflate `occurrence_count`; the clear/recovery trap bypasses rate limiting, immediately flushes the pending entry, and emits without delay or suppression.

### CUJ 4: Partition Self-Fencing & Abrupt Lease Takeover
*   **Given**: `SHARD_LEASE_ENABLED=true` and `SHARD_LEASE_ALLOW_LOCAL_ONLY=true` with `LeaseManager` holding lease epoch `1` for shard key `K`.
*   **When**: Node A loses connectivity to `LeaseStore` past TTL minus `1/3` safety margin, and Node B acquires `K` with epoch `2`.
*   **Then**: Node A immediately sets `IsFenced() == true`, degrades `/readyz` to `503` (`"ha_scope": "local_only"`), halts `runPoll` and background `sitebuf` replay, and any late flush/renew with epoch `1` is rejected with `ErrStaleEpoch`. *(In-flight window disposition on mid-flush expiry remains open under `Q-55-03` / `B-6`.)*

## Technical Plan (Architecture)

```text
  Active Polling Path (gated by shard.LeaseManager when SHARD_LEASE_ENABLED=true)
  [Agentless Targets: snmp / winrm / ssh / k8s / cloud / restapi]
                               |
                               v
            +-------------------------------------+
            |  runtime.Runner (bounded pool,      | <--- ratelimit.TargetLimiter
            |  per-target timeout, CircuitBreaker,|      (BackoffWithJitter + bounded map)
            |  TargetHealth, ClassifyError)       | <--- vault.RedactSecretError
            +-------------------------------------+
                               |
                               +--- (on RPC success) --> gRPC IngestBatch (mTLS :9443, gzip)
                               |
                               +--- (on RPC error) ----> sitebuf.EnqueueWithMeta (priority=bulk)

  Passive Listener Path (independent goroutines)
  [netflow.Listener -> flowagg -> flowBatchToEnvelope (EventBatch, <=2 MiB)] --+
  [snmptrap.Listener -> clear-first -> dedup + clear bypass (priority=control)]+--> sitebuf.DiskBuffer
  [syslog.Listener -> EnqueueWithMeta (priority=bulk)] ------------------------+

            +-------------------------------------+
            |  sitebuf.DiskBuffer (64 MiB FIFO,   |
            |  v1 ZSB1 header, legacy raw read,   |
            |  per-tenant/source quotas + 10%     |
            |  control headroom, 0.80/0.65 BP,    |
            |  stdlib gzip, poison-pill skip)     |
            +-------------------------------------+
                               |
                               |  Background drainer goroutine (gated by LeaseManager)
                               |  gRPC IngestBatch (mTLS :9443, gzip; no double compress)
                               v
            [gateway/cmd/gateway/main.go: _ "google.golang.org/grpc/encoding/gzip"]

  Observability Path
  [buildCollectorHealthMux on ZENVORA_COLLECTORS_HEALTH_LISTEN: /healthz, /readyz, /metrics]
```

### Key Architectural Choices

1. **Zero new dependencies in `collectors/go.mod` (`D-55-01`):** Stdlib `sync`, `context`, `time`, `math/rand/v2`, `compress/gzip`, `encoding/binary`, `hash/crc32`, `net/http`, `flag`, `encoding/json`, plus already-present `google.golang.org/grpc/encoding/gzip` (`collectors/go.mod:19`).
2. **Protocol adapters stay separate (`P55-01`):** `runtime.Runner` wraps execution around `{snmp, winrm, ssh, k8s, cloud, restapi}` without merging protocol-specific logic.
3. **Phase 54 commit gate (`D-55-06`):** `gateway/cmd/gateway/main.go` carries uncommitted Phase 54 Q1 changes (`mountFlowsHandler`). Phase 55 execution waits until Phase 54 commits land cleanly.
4. **Opt-in fenced HA with honest local scope (`D-55-08`):** Existing `modulo` and `consistent_hash` shard modes remain default; `SHARD_LEASE_ENABLED=true` requires `SHARD_LEASE_ALLOW_LOCAL_ONLY=true` when backed by `InMemoryLeaseStore`. Self-fencing trips fail-closed at `TTL - TTL/3`.
5. **Loss-aware reduction & non-stalling recovery (`D-55-05`, `D-55-07`, `D-55-09`):** Every eviction, drop, `GlobalFullNoVictim`, `CorruptRecords`, transport duplicate, repeated occurrence, late record, sampled record, and clear bypass increments an explicit counter. Avoid double compression between disk and gRPC wire.
6. **Extend existing health mux (`B-1`):** Reuse `buildCollectorHealthMux` (`collectors/cmd/collectors/metrics.go:101-142`) on `ZENVORA_COLLECTORS_HEALTH_LISTEN`; never emit forbidden labels tested by `metrics_test.go:76-87`.

## Alternatives Considered

### Alternative A: Add `klauspost/compress` and Postgres/Valkey clients to `collectors/go.mod`
*   **Pros**: Concrete distributed `LeaseStore` backends available immediately; alternative gzip implementation.
*   **Cons**: Expands supply-chain surface, binary size, and CycloneDX SBOM review scope; breaks `D-55-01` (`collectors/go.mod` has none of these today).
*   **Reason for Rejection**: Rejected by author (`D-55-01`, `D-55-08`): use Go stdlib `compress/gzip` / gRPC `encoding/gzip` and ship `LeaseStore` + `InMemoryLeaseStore` only in Phase 55; defer distributed adapters to real-server validation.

### Alternative B: Rewrite the Rust host agent in Go or merge both into one binary
*   **Pros**: Single language across host agent and site collector.
*   **Cons**: Discards the verified `2.75 MiB` release binary / `7.36 MiB` idle RSS Rust footprint and violates `D-55-02`.
*   **Reason for Rejection**: Rejected by author (`D-55-02`): keep `agent/` untouched as the Rust universal host agent.

### Alternative C: Strict reject-new quota policy in `sitebuf` (no eviction)
*   **Pros**: Zero eviction of already-buffered records.
*   **Cons**: A stalled WAN link with a full tenant quota permanently blocks fresh telemetry even for critical recovery events.
*   **Reason for Rejection**: Rejected by author (`D-55-07`): evict oldest record from the offending tenant/source first (protecting `priority=control` headroom); reject new writes with `GlobalFullNoVictim` only when the global `64 MiB` cap is full and no eligible victim remains.

### Alternative D: Grace-period hold on lease renewal failure
*   **Pros**: Higher short-term availability across brief blips.
*   **Cons**: Risks dual-write / split-brain flushes if another collector acquires the lease after TTL expiry.
*   **Reason for Rejection**: Rejected by author (`D-55-08`): fail-closed partition self-fencing at TTL minus `1/3` safety margin.

### Alternative E: Default `netflow/flowagg.go` `RawMode` to `"sampled"` or `"on_overflow"`
*   **Pros**: Retains raw flow samples by default for troubleshooting.
*   **Cons**: Increases default WAN egress bytes above the aggregate-only baseline.
*   **Reason for Rejection**: Rejected by author (`D-55-09`): default `RawMode` to `"none"` with `"sampled"`, `"all"`, and `"on_overflow"` opt-in.

### Alternative F: Proceed with Phase 55 edits on top of the dirty Phase 54 closeout tree
*   **Pros**: Starts coding immediately without waiting for Phase 54 commit approval.
*   **Cons**: Overlaps Phase 54 (`54-06`) and Phase 55 (`55-02`) on `gateway/cmd/gateway/main.go`, tangling commit/revert boundaries.
*   **Reason for Rejection**: Rejected by author (`D-55-06`): commit the Phase 54 5-bucket split first.

### Alternative G: Add `LeaseStore` RPCs on `gateway/` mTLS gRPC channel (`main.go:108-116`)
*   **Pros**: Enables true multi-node `LeaseStore` sharing without adding DB client dependencies to `collectors/go.mod`.
*   **Cons**: Expands Phase 55 scope into `proto/` and `gateway/` RPC handlers + persistence before Phase 54 commits land.
*   **Reason for Rejection**: Deferred to real-server multi-node HA phase; Phase 55 keeps `gateway/` changes limited to the 1-line gzip blank import (`D-55-09`).

--------------------------------------------------------------------------------

## Non-Functional Requirements

*   **Security & Privacy (`[HUMAN REVIEW]`):**
    *   `T-55-01` (`vault/provider.go`, `runtime/runner.go`): `RedactSecretError` strips `secret_ref`, Vault `path`, and known secret values; `SecretRefSafeError.Unwrap()` returns `nil`.
    *   `T-55-02` (`sitebuf/buffer.go`): `io.LimitReader(gz, maxItemBytes+1)` caps decompressed bytes per record at `maxItemBytes+1`.
    *   `T-55-03` (`shard/lease.go`): Monotonic `Epoch uint64` rejects stale flushes (`ErrStaleEpoch`); fail-closed self-fencing halts polling/flushing.
    *   `T-55-06` (`snmptrap/listener.go`, `netflow/flowagg.go`, `ratelimit/limiter.go`): Bounded `MaxDedupEntries`, `MaxActiveFlows`, and `TargetLimiter.limiters`; `TenantID` derived strictly from `Config.TenantID`.
    *   `T-55-09` / `T-55-10` (`collectors/cmd/collectors/main.go`, `metrics.go`): Extend `buildCollectorHealthMux` on `ZENVORA_COLLECTORS_HEALTH_LISTEN` (loopback `127.0.0.1:8082` default or explicit opt-in `:8082` for container scrapes); emit bounded status fields only (zero forbidden labels checked by `metrics_test.go:76-87`).
    *   `T-55-SC` (`collectors/go.mod`): Zero new external dependencies; `collectors/go.mod` and `mapper/go.mod` (shared `gjson`/`cel-go` mapper transitive deps) tracked in CycloneDX 1.5 SBOM.
*   **Performance & Bounded Resources:** `MaxConcurrentJobs` default `32`, `TargetTimeout` default `15s`, `FailureThreshold` default `5`, `Cooldown` default `60s`, `sitebuf` default `64 MiB` (`4 MiB` max item, `ControlReserveRatio = 0.10`), `HighWaterRatio` `0.80` / clear `0.65`, `MaxActiveFlows` `100,000`, `MaxDedupEntries` `10,000`, `LateTolerance` `30s`, `RawSampleRate` `100` (when `RawMode="sampled"`), `OnOverflow` cap `1,000`/window.
*   **Rollout & Rollback:** `SHARD_LEASE_ENABLED` defaults `false`; `sitebuf` reads legacy headerless `.rec` files as uncompressed (`tenant_id="unknown"`, `source_id="legacy"`); **rollback drain gate:** drain `sitebuf` before downgrading onto a binary that cannot read `ZSB1` headers; `RawMode` defaults `"none"`; `gateway` gzip decompressor registration is strictly additive.
*   **Human/Platform Verification Boundaries:** On this Windows workstation, Linux `systemd`, `go test -race`, `linux/arm64` runtime execution, multi-node HA failover, and live WAN soak cannot run and remain `NOT RUN` / `DEFERRED_TO_REAL_SERVER_VALIDATION` (`docs/validation/real-server-validation-register.md`).

--------------------------------------------------------------------------------

## Additional Resources

*   [AGENTS.md](file:///c:/Users/abhim/code_playground/Zenvora/AGENTS.md)
*   `ai-workspace/prompts/specs/07-HUMMINGBIRD-PHASE-49-IMPLEMENTATION-AND-TCO.md` (`49-13`..`49-18`)
*   [55-CONTEXT.md](file:///c:/Users/abhim/code_playground/Zenvora/.planning/phases/55-site-collector-wan-edge-fenced-ha/55-CONTEXT.md) (`D-55-01`..`D-55-09`)
*   [stabilization-closeout-report.md](file:///c:/Users/abhim/code_playground/Zenvora/docs/validation/stabilization-closeout-report.md)
*   [ADR-004-collection-strategies-profile-packs-autodiscovery.md](file:///c:/Users/abhim/code_playground/Zenvora/docs/adr/ADR-004-collection-strategies-profile-packs-autodiscovery.md)

## Future Improvements

*   Concrete Postgres and Valkey `LeaseStore` backends or `gateway/` mTLS `LeaseStore` RPCs for multi-node Site Collector HA.
*   Additive `FlowBatch` field (reserved tag `14` in `proto/zenvora/ingest/v1/ingest.proto:21`) once cross-repo proto migration is scheduled.
*   Full YAML parser support if `zenvora-site-collector.service` later requires nested YAML beyond JSON.
*   End-to-end WAN reduction vs raw forwarding benchmarks (Phase 57 / `49-30`).

--------------------------------------------------------------------------------

## Detailed Implementation Plan

Executed across 3 dependency-ordered waves (mirroring `55-01-PLAN.md`..`55-05-PLAN.md`), **gated on Phase 54 closeout commits (`D-55-06`)**:

### Wave 1 (Independent)

#### 1. `collectors/internal/runtime/runner.go` & `runner_test.go` (Create — `55-01`, `P55-01`)
*   **Type / Scope**: Single focused Go file with zero third-party deps (imports stdlib + internal `vault` and `ratelimit`).
*   **Proposed Changes**: Define minimal exported surface (`RunnerConfig` with `MaxConcurrentJobs=32`, `TargetTimeout=15s`, `FailureThreshold=5`, `Cooldown=60s`; `ErrorClass` (`auth`, `timeout`, `network`, `ssrf`, `parse`, `rate_limit`, `unknown`); `CircuitState` (`closed`, `open`, `half_open`); `TargetKey`; `TargetHealth`; `HealthSummary`; `JobFunc`; `Runner` (`ExecuteTarget`, `ExecuteBatch`, `HealthSnapshot`, `Summary`); `ClassifyError`). Wrap errors via `vault.RedactSecretError`; gate calls with `ratelimit.TargetLimiter` when configured. Unit tests cover concurrency cap, timeout cancellation, `closed -> open -> half_open -> closed` cycle, error classification, and redaction of known `secret_ref`/values.

#### 2. `collectors/internal/ratelimit/limiter.go` & `limiter_test.go` (Modify — `55-01`, `P55-01`, `[HUMAN REVIEW]`)
*   **Type / Scope**: Existing Go rate limiter package.
*   **Proposed Changes**: Add `TargetLimiter.BackoffWithJitter(attempt int) time.Duration` reusing existing `l.Backoff(attempt)` (`limiter.go:68-83`, returning `baseBackoff` when `attempt <= 0`) with Go `math/rand/v2` equal jitter (`d/2 + rand(0, d/2)`) capped at `maxBackoff`. Add bounded map size / idle-TTL eviction to `TargetLimiter.limiters` (`limiter.go:15,46-55`) so spoofed UDP source IPs cannot grow memory unboundedly. Add unit tests verifying jitter bounds, `attempt <= 0`, and eviction.

#### 3. `collectors/internal/vault/provider.go` & `provider_test.go` (Modify — `55-01`, `P55-01`, `[HUMAN REVIEW]`)
*   **Type / Scope**: Existing Go credential provider package.
*   **Proposed Changes**: Add `SecretRefSafeError` (with `Unwrap() error` returning `nil` and `Is(target error) bool` preserving sentinel checks like `ErrSecretNotFound`) and `RedactSecretError(err error, secretRef string, secretValues ...string) error` replacing any occurrence of `secretRef`, `path`, or non-empty secret values with `"[REDACTED]"`. Wrap `path`-interpolated errors in `GetSecret` (`provider.go:99,101,104,171`). Add unit tests verifying `errors.Unwrap` and formatted errors do not leak known secrets/paths.

#### 4. `collectors/internal/sitebuf/buffer.go` & `buffer_test.go` (Modify — `55-02`, `P55-03`)
*   **Type / Scope**: Existing Go bounded `64 MiB` `.rec` FIFO disk buffer.
*   **Proposed Changes**:
    *   Implement v1 binary segment header `ZSB1` (`[4B magic "ZSB1"][1B version=1][1B flags (bit0=gzip)][2B reserved][8B unix_nano][2B tenant_len][tenant_bytes][2B source_len][source_bytes][4B payload_crc32][payload]`). Legacy headerless `.rec` files fall back to `tenant_id="unknown"`, `source_id="legacy"`, `flags=0`.
    *   Extend `Config` with `MaxTenantBytes`, `MaxSourceBytes`, `ControlReserveRatio` (`0.10`), `HighWaterRatio` (`0.80`), clear hysteresis (`0.65` per `D-55-07`), `EnableGzip`, and `OnLossAudit func(LossEvent)`. Warn/validate if `sum(MaxTenantBytes) > MaxBytes`.
    *   Add `Priority` (`bulk` / `control`) on `RecordMeta` so bulk writes never evict control/clear events. Add `EnqueueWithMeta`, `IsBackpressured`, `CompressGzip` / `DecompressGzip` (`io.LimitReader(gz, maxItemBytes+1)`), `FlushWithRetry`, and extended `BufferStats` (`Depth`, `TotalBytes`, `OldestRecordAge`, `ReplayRate`, `DroppedRecords`, `EvictedCount`, `GlobalFullNoVictim`, `CorruptRecords`, `Backpressured`, `TenantBytes`, `SourceBytes`).
    *   Quarantine/skip corrupt header/CRC or unmarshal poison pills in `Flush` with `CorruptRecords++` instead of stalling FIFO replay. Avoid double compression (decompress before `proto.Unmarshal` when using gRPC gzip wire compression). Note parent-dir `fsync` in `writeFileAtomic` and tighten mutex scope around `tmp.Sync()` where straightforward.
    *   Identify and migrate all callers (`main.go:267` flowagg, `main.go:361` poll fallback, `snmptrap`, `syslog`) to `EnqueueWithMeta`.
    *   Unit tests cover tenant/source quota isolation, control headroom protection, `GlobalFullNoVictim`, `CorruptRecords` skip, gzip round-trip, legacy `.rec` replay, `0.80`/`0.65` hysteresis, `OnLossAudit`, and jittered retry recovery.

#### 5. `gateway/cmd/gateway/main.go` (Modify — `55-02`, `P55-03`, `D-55-06`, `D-55-09`)
*   **Type / Scope**: Go gateway entrypoint (applied only after Phase 54 closeout commits land).
*   **Proposed Changes**: Add single blank import `_ "google.golang.org/grpc/encoding/gzip"` so gRPC accepts gzip-compressed `IngestBatch` RPCs from the Site Collector.

#### 6. `docs/implementation/phase-49/wan-buffering-and-recovery.md` (Create — `55-02`, `P55-03`)
*   **Type / Scope**: Design/ops documentation.
*   **Proposed Changes**: Document `ZSB1` segment format, legacy fallback, rollback drain gate, quota/headroom eviction model, stdlib/gRPC gzip framing (`D-55-01`), hysteresis backpressure, poison-pill quarantine, loss audit, and outage recovery behavior.

### Wave 2 (Depends on Wave 1)

#### 7. `collectors/internal/netflow/{types,flowagg,listener,netflow_test}.go` (Modify — `55-03`, `P55-04`)
*   **Type / Scope**: Existing Go NetFlow/IPFIX/sFlow aggregator package.
*   **Proposed Changes**: Add `RawFlowMode` (`"none"` default per `D-55-09`, `"sampled"`, `"all"`, `"on_overflow"`), `RawSampleRate` (`1-in-N`, default `100` when `"sampled"`), `MaxOverflowRawPerWindow` (default `1000`), `LateTolerance` (default `30s`), `OnRawFlow func(FlowRecord)` (invoked strictly outside `a.mu`), `AggregatedFlow.{SamplingRate,Late}`, `AggregatorStats.{RecordsOut,LateRecords,SampledRecords,RawForwarded,RawBytesIn,AggregatedBytesOut}`, and `ReductionRatio()` (`RawBytesIn / max(1, AggregatedBytesOut)`, or `0` if no input) / `BytesSaved()` (`max(0, RawBytesIn - AggregatedBytesOut)`). Account for `rec.SamplingRate` consistently in packet/byte reconciliation. Wire through `netflow/listener.go`. Add reconciliation tests covering normal, collapsed-port, sampled, late-record, and overflow cases.

#### 8. `collectors/internal/snmptrap/{listener,listener_test}.go` (Modify — `55-03`, `P55-05`, `[HUMAN REVIEW]`)
*   **Type / Scope**: Existing Go UDP trap listener.
*   **Proposed Changes**: Add `DedupWindow` (`60s`), `TransportDupWindow` (`2s`), `DedupFlushInterval` (`5s` periodic ticker), `MaxDedupEntries` (`10,000`), and stats `TransportDuplicatesSuppressed`, `RepeatedOccurrencesAggregated`, `ClearBypassed`, `DedupFlushed`, `EnqueueErrors`. Compute transport-dup fingerprint from normalized packet fields (`srcIP`, `version`, `requestID` / canonical varbind hash — `*gosnmp.SnmpPacket` carries no raw UDP bytes). Normalize varbinds excluding volatile `sysUpTime` (`1.3.6.1.2.1.1.3.0`) and `trapOID` (`1.3.6.1.6.3.1.1.4.1.0`), sorted by OID. Check `l.clears[trapOID]` **before** rate limiting; immediately flush pending entry and bypass suppression on clear or severity transition. Log and increment `EnqueueErrors` on `diskBuf.EnqueueWithMeta(..., priority=control)` failures (fixing silent drop at `listener.go:297-303`). Replace raw `UnixNano()` `EventId` with deterministic hash or atomic-counter suffix. Add unit tests for all invariants.

#### 9. `docs/implementation/phase-49/edge-aggregation-validation.md` (Create — `55-03`, `P55-04`, `P55-05`)
*   **Type / Scope**: Validation report.
*   **Proposed Changes**: Document `flowagg` reconciliation and `snmptrap` dedup/clear-bypass results.

#### 10. `collectors/internal/shard/lease.go` & `lease_test.go` (Create — `55-04`, `P55-06`, `[HUMAN REVIEW]`)
*   **Type / Scope**: Go stdlib-only HA fencing extension alongside `consistent.go` (`D-55-04`, `D-55-08`).
*   **Proposed Changes**: Define `ErrLeaseHeld`, `ErrStaleEpoch`, `ErrLeaseExpired`, `ErrFenced`, `Lease`, `LeaseStore` (`Acquire`, `Renew`, `Release`, `Inspect`), `InMemoryLeaseStore` (injectable clock, monotonic per-key epoch tracking), `LeaseManager` (background renewal, fail-closed self-fencing at TTL minus `1/3` safety margin, `OnFenced`, `IsFenced()`, `GracefulRelease(ctx, onDrain)`, `CurrentEpoch`, `ValidateEpoch`). *(Stale-epoch mid-flush disposition pending `B-6` / `Q-55-03`.)* Unit tests cover acquire/renew/release, abrupt lease-expiry takeover, graceful rebalance drain, stale-epoch rejection, and partition self-fencing.

#### 11. `docs/adr/ADR-004-collection-strategies-profile-packs-autodiscovery.md` (Modify — `55-04`, `P55-06`)
*   **Type / Scope**: Architecture Decision Record.
*   **Proposed Changes**: Append `ADR-004 Extension (Phase 55 / 49-18): Lease-Backed Ownership & Monotonic Epoch Fencing` noting why consistent hashing alone is not HA and documenting the `InMemoryLeaseStore` scope boundary (`local_only`).

### Wave 3 (Depends on Waves 1–2)

#### 12. `collectors/cmd/collectors/main.go`, `metrics.go`, `main_test.go` & `deploy/storage-collector/zenvora-site-collector.service` (Modify / Create — `55-05`, `P55-01..P55-06`, `[HUMAN REVIEW]`)
*   **Type / Scope**: Go Site Collector binary entrypoint, existing health mux, and systemd unit.
*   **Proposed Changes**:
    *   Register `_ "google.golang.org/grpc/encoding/gzip"` and pass `grpc.UseCompressor("gzip")` when enabled (`SITEBUF_ENABLE_GZIP` / gRPC gzip env).
    *   Add JSON `--config` flag parsing (`encoding/json`; precedence `flag > env > file > defaults`) and update `deploy/storage-collector/zenvora-site-collector.service:11` to `--config /etc/zenvora/site-collector.json`.
    *   Extend existing `buildCollectorHealthMux` (`metrics.go:101-142`) on `ZENVORA_COLLECTORS_HEALTH_LISTEN` (loopback `127.0.0.1:8082` default or documented `:8082` for container scrapes) so `/readyz` returns `503` when fenced or `sitebuf` unhealthy and exposes bounded fields only (`status`, `owned_targets`, `fenced`, `sitebuf_healthy`, `ha_scope`) with zero forbidden substrings checked by `metrics_test.go:76-87`.
    *   Extract `sitebuf` replay out of `runPoll` (`main.go:317-330`) into a dedicated background drainer goroutine using `FlushWithRetry`, gated by `LeaseManager.IsFenced()`.
    *   Wire `runtime.NewRunner` for `runPoll`; add `flowBatchToEnvelope(tenantID, siteID, flows, maxChunkBytes)` encoding aggregated flows into `ingestv1.Envelope.Events` (`EventBatch`, `collection_method="netflow"`) chunked `<= MaxItemBytes / 2` (`2 MiB`) before `diskBuf.EnqueueWithMeta` (fixing `main.go:258-270`).
    *   Load SNMP trap `Mappings`/clear OIDs from config into `snmptrap.NewListener` (`main.go:193-198`) and wire dedup env vars (`SNMP_TRAP_DEDUP_WINDOW`, `FLOW_RAW_MODE`, `SITEBUF_ENABLE_GZIP`).
    *   Wire opt-in `SHARD_LEASE_ENABLED=true` requiring `SHARD_LEASE_ALLOW_LOCAL_ONLY=true` with `InMemoryLeaseStore` (otherwise refuse startup); report `"ha_scope": "local_only"` in `/readyz`.
    *   Add `main_test.go` testing `/healthz`, `/readyz` (`200`/`503`, forbidden-label check), JSON `--config` precedence, `SHARD_LEASE_ALLOW_LOCAL_ONLY` guard, and `flowBatchToEnvelope -> sitebuf -> proto.Unmarshal`.

#### 13. `scripts/build-site-collector.ps1`, `scripts/build-site-collector.sh`, `deploy/storage-collector/install-windows-service.ps1` (Create — `55-05`, `P55-02`)
*   **Type / Scope**: Cross-platform build/checksum & service lifecycle scripts.
*   **Proposed Changes**: Cross-compile `./cmd/collectors` for `linux/amd64`, `linux/arm64`, `windows/amd64` (`CGO_ENABLED=0`, `-trimpath`, `-ldflags "-s -w"`) into `dist/site-collector/zenvora-site-collector-<os>-<arch>[.exe]` with `SHA256SUMS`; Windows service script managing `ZenvoraSiteCollector` via `sc.exe` supporting `-Action install|start|stop|uninstall`.

#### 14. `deploy/airgap/generate-sbom.py` (Modify — `55-05`, `P55-02`)
*   **Type / Scope**: Air-gap CycloneDX 1.5 SBOM generator.
*   **Proposed Changes**: Call `parse_go_mod(repo_root / "collectors" / "go.mod")` and `parse_go_mod(repo_root / "mapper" / "go.mod")` inside `build_sbom()` (including `mapper/go.mod` captures shared `gjson`/`cel-go` transitive dependencies).

#### 15. `docs/implementation/phase-49/site-collector-design-and-operations.md` (Create — `55-05`, `P55-02`)
*   **Type / Scope**: Operations & design documentation.
*   **Proposed Changes**: Document single-binary architecture, OS/arch matrix, systemd + Windows `ZenvoraSiteCollector` service lifecycle, `/healthz` + `/readyz` + `/metrics` probes on `ZENVORA_COLLECTORS_HEALTH_LISTEN`, rollback drain gate, and Rust agent separation (`D-55-02`).

### Verification Plan

*   **Unit & Package Tests (Windows PowerShell 5.1):**
    `Push-Location collectors; go test -count=1 ./...; go vet ./...; go build ./cmd/collectors/...; Pop-Location`
*   **Gateway Compile & Test Check (after Phase 54 commits land):**
    `Push-Location gateway; go test -count=1 ./...; go build ./cmd/gateway/...; Pop-Location`
*   **Cross-Platform Build Smoke Check:**
    `powershell -ExecutionPolicy Bypass -File scripts\build-site-collector.ps1`
*   **SBOM Dry-Run:**
    `python deploy\airgap\generate-sbom.py --dry-run`
*   **Dependency Guard (`D-55-01`):**
    `git diff HEAD -- collectors/go.mod` must be empty.
*   **Host Agent Guard (`D-55-02`):**
    `git status --porcelain agent/` must be empty.
*   **Explicitly `NOT RUN` on Windows:** `go test -race`, `systemd` unit execution, `linux/arm64` runtime execution, multi-node HA failover, and live WAN soak.

--------------------------------------------------------------------------------

## EGM Review Changelog

*   **2026-12-22 (`/egm-resolve` — Auto Accept):**
    *   **Accepted & Applied (`PROPOSE FIX`):** `B-1` (extend existing `buildCollectorHealthMux` on `ZENVORA_COLLECTORS_HEALTH_LISTEN`, honor `metrics_test.go:76-87` forbidden labels), `B-2` (`flowBatchToEnvelope` targets `EventBatch`, chunked `<= 2 MiB`), `B-3` (`ZSB1` v1 segment header, legacy fallback, poison-pill `CorruptRecords` skip, no double compression, rollback drain gate), `B-4` (`ControlReserveRatio = 0.10`, `priority=control/bulk`, `GlobalFullNoVictim`), `B-5` (JSON `--config`, update `zenvora-site-collector.service:11`, precedence `flag > env > file > defaults`), `B-7` (`SHARD_LEASE_ALLOW_LOCAL_ONLY=true` guard + `"ha_scope": "local_only"`), `M-1..M-14` (`snmptrap` `Mappings` + clear-before-ratelimit + `EnqueueErrors` + deterministic `EventId`, migrate `EnqueueWithMeta` callers, bounded `TargetLimiter.limiters` + reuse `Backoff`, `SecretRefSafeError.Unwrap() == nil`, `flowagg` `SamplingRate`/defaults/formulas/`OnRawFlow` outside lock, background `sitebuf` drainer, env var/artifact/Windows service specs, corrected ASCII diagram, `5-bucket` + `##` headings, calibrated phrasing, Reference Glossary, `sitebuf.Flush` callback attribution, Resolved Decisions section, Alternative G), and `Nit-Batch`.
    *   **Resolved after Gate (`B-6` / `Q-55-03`):** User selected option **(a)** — eager pre-fence flush on `GracefulRelease`; drop in-flight window with `StaleEpochDropped` audit counter if already fenced.
    *   **Next Handoff:** Sync `.planning/phases/55-site-collector-wan-edge-fenced-ha/55-01..05-PLAN.md` to match this resolved spec (and wait for Phase 54 closeout commits before executing Phase 55 per `D-55-06`).

--------------------------------------------------------------------------------

*Drafted & EGM-resolved*
