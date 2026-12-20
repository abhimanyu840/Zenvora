# Phase 55: Shared Agentless Runtime, Site Collector WAN Buffering, Edge Reduction & Fenced HA - Research

**Researched:** 2026-12-18
**Domain:** Go Site Collector (`collectors/`), WAN buffering (`sitebuf`), edge reduction (`netflow`, `snmptrap`), fenced HA (`shard`), and single-binary packaging (`deploy/`)
**Confidence:** HIGH (all primary codebases, `go.mod`, tests, and deploy scripts inspected on disk)
**Baseline Commit:** `ad2a0f7`

## Summary

Phase 55 delivers Workstream D (`49-13`..`49-18`) from [07-HUMMINGBIRD-PHASE-49-IMPLEMENTATION-AND-TCO.md](file:///c:/Users/abhim/code_playground/Zenvora/ai-workspace/prompts/specs/07-HUMMINGBIRD-PHASE-49-IMPLEMENTATION-AND-TCO.md) by hardening and extending the existing Go `collectors/` module in place without touching the Rust host agent (`agent/`) and without adding any external dependencies to `collectors/go.mod`. All 20 internal Go packages under `collectors/internal/` already compile and pass `go test ./...` on Go `1.26.1` (`windows/amd64`), while `collectors/cmd/collectors` currently has `[no test files]`.

Code inspection surfaced two concrete integration gaps that planning must address directly:
1. **gRPC gzip server registration (`gateway/`):** `collectors/go.mod:19` uses `google.golang.org/grpc v1.85.0`, which includes `google.golang.org/grpc/encoding/gzip` in stdlib/existing deps, but `gateway/cmd/gateway/main.go:169` (`grpc.NewServer(...)`) does not yet import `_ "google.golang.org/grpc/encoding/gzip"`. Enabling gRPC gzip compression on `collectors` without registering the decompressor on `gateway` will fail RPCs at runtime.
2. **`sitebuf` payload format mismatch (`collectors/cmd/collectors/main.go`):** `main.go:236-243` marshals `[]netflow.AggregatedFlow` as JSON into `diskBuf.Enqueue(payload)`, whereas `runPoll` at `main.go:293-303` unconditionally calls `proto.Unmarshal(payload, &env)` when flushing `diskBuf` to `ingestClient.IngestBatch`. Extending `sitebuf` with typed/versioned records or routing `flowagg` flushes into `ingestv1.Envelope` fixes this silent flush failure.

**Primary recommendation:** Extend `collectors/internal/{runtime,sitebuf,netflow,snmptrap,shard}` in place using Go stdlib (`compress/gzip`, `net/http`, `sync/atomic`) and existing `google.golang.org/grpc` + `ratelimit` + `vault` primitives, wire `/healthz` + `/readyz` and lease-fenced state into `collectors/cmd/collectors/main.go`, register `collectors/go.mod` in `deploy/airgap/generate-sbom.py`, and validate every package with offline `go test ./...` using PowerShell `;` command chaining.

<user_constraints>
## User Constraints (from CONTEXT.md)

### Locked Decisions
- **D-55-01 (Zero New Dependencies in `collectors/go.mod`):** `collectors/go.mod:10-21` does **not** include `klauspost/compress` (only `gateway/go.mod:38` does). Use Go stdlib `compress/gzip` and/or gRPC's built-in `google.golang.org/grpc/encoding/gzip` for `sitebuf` outbound WAN batch compression so `collectors/go.mod` adds zero external dependencies.
- **D-55-02 (Preserve Rust Universal Host Agent):** Keep `agent/` exclusively as the Rust universal host agent (`2.75 MiB` release binary, `7.36 MiB` idle RSS); never rewrite the host agent in Go.
- **D-55-03 (Reuse `sitebuf`, `netflow`, `snmptrap`, `shard/consistent.go`, and `deploy/storage-collector/`):** Extend existing packages in place rather than creating duplicate collector/buffer/sharding packages.
- **D-55-04 (Lease + Fencing Beyond Consistent Hashing):** `ADR-004` covered consistent hashing (`collectors/internal/shard/consistent.go:25-60`), which alone is not HA (`49-18`). Add `shard/lease.go` with explicit lease TTL, monotonic epoch fencing tokens, and partition self-fencing, and document the ADR extension note.
- **D-55-05 (Loss-Aware Edge Reduction):** Neither `sitebuf` overflow nor `flowagg`/`snmptrap` edge reduction may silently discard data; every eviction/drop/aggregation emits explicit counters and audit metadata, and SNMP clear/recovery traps bypass suppression.

### Agent Discretion
- Exact lease backend interface (in-memory/Valkey/Postgres-backed `LeaseStore` interface) so unit tests run offline without external services while production supports Valkey/Postgres.

### Deferred Ideas (OUT OF SCOPE)
- ClickHouse storage benchmarks, archive restore, query budgets, security suite, and ops runbooks → **Phase 56**.
- End-to-end WAN reduction vs raw forwarding benchmarks on identical datasets → **Phase 57** (`49-30`).
</user_constraints>

<phase_requirements>
## Phase Requirements

| ID | Description | Research Support |
|----|-------------|------------------|
| P55-01 (`49-13`) | Shared per-target concurrency/timeout budgets, circuit breaking, Vault `secret_ref` non-logging retrieval, per-job/per-target health across `{snmp,winrm,ssh,k8s,cloud,restapi}` without merging adapters | `collectors/internal/ratelimit/limiter.go`, `collectors/internal/vault/provider.go`, `collectors/cmd/collectors/main.go:305-341` |
| P55-02 (`49-14`) | Single-binary Go Site Collector with `/healthz` + `/readyz`, OS/arch matrix, systemd + Windows service scripts, checksums, CycloneDX SBOM integration, `agent/` untouched, `site-collector-design-and-operations.md` | `collectors/cmd/collectors/main.go`, `deploy/storage-collector/zenvora-site-collector.service`, `deploy/airgap/generate-sbom.py:145-152` |
| P55-03 (`49-15`) | `sitebuf/buffer.go` per-tenant/source quotas, stdlib `compress/gzip` + gRPC gzip (zero new deps), jittered retry/backoff, backpressure, loss/eviction audit metrics, telemetry (`queue_depth`, `oldest_record_age`, `bytes_buffered`, `replay_rate`, `dropped_records`), `wan-buffering-and-recovery.md` | `collectors/internal/sitebuf/buffer.go:15-301`, `gateway/cmd/gateway/main.go:169` |
| P55-04 (`49-16`) | `netflow/flowagg.go` configurable raw-flow preservation/forwarding, sampling/late-record accounting, pre/post reduction ratio & bytes-saved counters, source-vs-aggregated reconciliation | `collectors/internal/netflow/flowagg.go:9-190`, `collectors/internal/netflow/listener.go:229-285`, `collectors/cmd/collectors/main.go:222-257` |
| P55-05 (`49-17`) | `snmptrap/listener.go` configurable trap dedup & occurrence-aggregation windows (`occurrence_count`, `first_seen`, `last_seen`, transport-duplicate vs repeated-occurrence separation), never suppressing clear/recovery, `edge-aggregation-validation.md` | `collectors/internal/snmptrap/listener.go:47-311`, `collectors/internal/universalpack/spec.go:191-197` |
| P55-06 (`49-18`) | Lease-backed ownership, monotonic epoch fencing tokens, graceful rebalance, abrupt lease-expiry takeover, partition self-fencing in `shard/lease.go` covering stateful `flowagg` and `snmptrap` windows | `collectors/internal/shard/consistent.go:25-100`, `collectors/internal/shard/ring.go:5-27` |
</phase_requirements>

## Project Constraints (from AGENTS.md)

- **Multi-tenancy everywhere:** Every table, Kafka topic, query, Valkey key, and API endpoint enforces `tenant_id` (`AGENTS.md`).
- **Bounded resources:** All buffers, queues, retries, JSON bodies (`<= 16 MiB` gateway, `<= 1 MiB` `local-json`), `cel-go` cost (`10,000`), and label budgets (`<= 16` labels, `<= 128` bytes/value) are hard-capped (`AGENTS.md`).
- **Security human-review gate:** Vault `secret_ref`, collector connect-time SSRF (`collectors/internal/restapi/ssrf.go`), and `cel-go` sandbox rules require human review before merge (`AGENTS.md`).
- **Honest reporting:** Never claim scale, accuracy, HA, or test results that were not run end to end; always report failures and skipped checks (`AGENTS.md`).
- **Shell & OS:** Windows 11, PowerShell 5.1 only — chain commands with `;`, never `&&` or `||`.

## Architectural Responsibility Map

| Capability | Primary Tier | Secondary Tier | Rationale |
|---|---|---|---|
| Shared agentless polling runtime (concurrency, budgets, circuit breaker, health) | Site Collector (`collectors/internal/runtime` + `cmd/collectors`) | Protocol adapters (`snmp`, `winrm`, `ssh`, `k8s`, `cloud`, `restapi`) | Keeps scheduling/isolation central while preserving independently testable protocol adapters |
| Credential retrieval (`secret_ref`) | Site Collector (`collectors/internal/vault`) | HashiCorp Vault KVv2 | Secrets are resolved per-poll without logging or persisting plaintext credentials |
| Durable WAN spool & gzip batching | Site Collector (`collectors/internal/sitebuf`) | Gateway (`gateway/cmd/gateway/main.go` gRPC gzip) | Survives central outages on local disk with bounded quotas and backpressure |
| Edge flow & trap reduction | Site Collector (`netflow/flowagg`, `snmptrap`) | Gateway (`ingest.Server`) | Reduces WAN bandwidth at the site boundary with explicit loss/ratio accounting |
| Fenced HA ownership & split-brain prevention | Site Collector (`collectors/internal/shard/lease.go`) | `LeaseStore` backend (Valkey/Postgres in prod, in-memory in tests) | Consistent hashing alone (`consistent.go`) cannot prevent dual ownership during partitions |

## Key Findings by Requirement (P55-01..P55-06)

### P55-01 (`49-13`) — Shared Agentless Runtime

- **Current adapter isolation (`[VERIFIED]`):** All six protocol collectors share the same `vault.CredentialProvider` dependency (`collectors/internal/vault/provider.go:22-24`) and return `*ingestv1.Envelope` (or `[]*ingestv1.Envelope` for `restapi`), while keeping protocol transport behind narrow interfaces:
  - `snmp.Collector`: `SNMPClient` interface (`collectors/internal/snmp/collector.go:17-22`), `Collect(ctx, Target) (*ingestv1.Envelope, error)` (`collector.go:126`).
  - `winrm.Collector`: `WinRMRunner` interface (`collectors/internal/winrm/collector.go:20-22`), `Collect(ctx, Target) (*ingestv1.Envelope, error)` (`collector.go:79`).
  - `ssh.Collector`: `SSHRunner` interface (`collectors/internal/ssh/collector.go:22-24`), `Collect(ctx, Target) (*ingestv1.Envelope, error)` (`collector.go:91`).
  - `k8s.Collector`: `*http.Client` injection (`collectors/internal/k8s/collector.go:50-61`), `Collect(ctx, Target) (*ingestv1.Envelope, error)` (`collector.go:65`).
  - `cloud.Collector`: `CloudAdapter` interface (`collectors/internal/cloud/collector.go:33-35`), `Collect(ctx, Target) (*ingestv1.Envelope, error)` (`collector.go:97`).
  - `restapi.Collector`: `NewSSRFClient` (`collectors/internal/restapi/ssrf.go:121`), `Collect(ctx, Target) ([]*ingestv1.Envelope, error)` (`collector.go:95`).
- **Current orchestration gaps in `collectors/cmd/collectors/main.go`:**
  - `runPoll` (`main.go:305-341`) spawns an unbounded goroutine per `owned` target (`go func()` at `main.go:308`) with no worker semaphore/concurrency cap, no per-target timeout budget on `collectOne` (`main.go:314`, only `10s` on `sendCtx` at `main.go:319`), no jitter, and no circuit breaker.
  - `ratelimit.TargetLimiter` (`collectors/internal/ratelimit/limiter.go:13-83`) provides per-key token bucket (`Wait`, `Allow`) and deterministic `Backoff(attempt)` (`limiter.go:68-83`) without jitter.
  - `vault.VaultKV2Provider.String()` and `StaticDevProvider.String()` redact secrets (`collectors/internal/vault/provider.go:86-88,141-143`), and `BuildTenantSecretPath` (`provider.go:28-46`) blocks path traversal, but there is no shared non-logging error wrapper or per-job/per-target health registry (`last_attempt`, `last_success`, `consecutive_failures`, `circuit_state`, `error_class`).
- **Design guidance:** Introduce `collectors/internal/runtime/` (e.g. `runner.go`, `circuit.go`, `health.go`) with:
  1. Bounded worker pool (`MaxConcurrentJobs`, default e.g. `32`) + per-target `context.WithTimeout` budget.
  2. Jittered scheduling/backoff helper (`ratelimit` or `runtime`) using `math/rand/v2` (Go 1.26 stdlib).
  3. Per-target circuit breaker (`closed` → `open` after `N` consecutive failures → `half-open` probe after cooldown) so one failing target cannot exhaust workers or Vault/target sockets.
  4. `TargetHealth` registry tracking `last_attempt`, `last_success`, `consecutive_failures`, `error_class` (`auth`, `timeout`, `network`, `ssrf`, `parse`, `rate_limit`), and `circuit_state`, exposed to `/readyz` and `/healthz` without logging secret values.

### P55-02 (`49-14`) — Single-Binary Go Site Collector Packaging

- **Entrypoint (`[VERIFIED]`):** `collectors/cmd/collectors/main.go` currently runs only the gRPC client + UDP/TCP listeners (`snmptrap`, `syslog`, `netflow`) + `autodiscovery` and has **no HTTP server** for `/healthz` or `/readyz`.
- **Systemd unit (`[VERIFIED]`):** `deploy/storage-collector/zenvora-site-collector.service:11` invokes `/usr/local/bin/zenvora-site-collector --config /etc/zenvora/site-collector.yaml` with `ReadWritePaths=/var/lib/zenvora/site-buffer` (`line 23`) and full systemd sandboxing (`NoNewPrivileges=true`, `ProtectSystem=strict`, `CapabilityBoundingSet=` at `lines 26-42`). Note `main.go` currently reads env vars only and does not parse `--config` flags yet.
- **SBOM gap (`[VERIFIED]`):** `deploy/airgap/generate-sbom.py:145-152` calls `parse_go_mod(repo_root / "gateway" / "go.mod")` at `line 151`, but omits `collectors/go.mod` and `mapper/go.mod`. Adding `collectors/go.mod` (and `mapper/go.mod`) to `build_sbom()` integrates the Site Collector into the CycloneDX 1.5 SBOM with zero new Python deps.
- **Deliverables needed:**
  - Add `--config` / HTTP health server (`HEALTH_LISTEN_ADDR`, `/healthz` liveness + `/readyz` readiness checking `diskBuf`, `grpcConn` state, and `lease` state) in `collectors/cmd/collectors/`.
  - Add cross-platform build/checksum script (`scripts/build-site-collector.ps1` / `.sh`) for supported matrix (`linux/amd64`, `linux/arm64`, `windows/amd64`) emitting SHA-256 checksums.
  - Add Windows service lifecycle script (e.g., `deploy/storage-collector/install-windows-service.ps1`) alongside `zenvora-site-collector.service`.
  - Write `docs/implementation/phase-49/site-collector-design-and-operations.md` covering install, upgrade, rollback, config validation, and confirming `agent/` (Rust) remains untouched.

### P55-03 (`49-15`) — Durable Site Collector Buffering & WAN Recovery

- **Existing `sitebuf` (`[VERIFIED]`):** `collectors/internal/sitebuf/buffer.go:15-368` implements a mutex-protected FIFO `.rec` segment buffer (`DefaultMaxBytes = 64 MiB`, `DefaultMaxItemBytes = 4 MiB` at `lines 17-19`) with atomic temp-file + `Sync()` + `Rename()` (`lines 338-368`) and `BufferStats{Depth, TotalBytes, EvictedCount}` (`lines 46-50`).
- **Missing capabilities in `sitebuf`:**
  1. **Per-tenant / per-source quotas:** `DiskBuffer` tracks only global `totalBytes` (`line 67`) and `Enqueue(payload []byte)` (`line 152`) has no `tenantID`/`sourceID` metadata, so one noisy tenant or source can evict another tenant's records.
  2. **Compression:** No `compress/gzip` compression on buffered/outbound batches yet. Per **D-55-01**, use Go stdlib `compress/gzip` (zero new `collectors/go.mod` deps) and `google.golang.org/grpc/encoding/gzip` (`grpc.UseCompressor("gzip")`). **Critical:** `gateway/cmd/gateway/main.go:169` must also import `_ "google.golang.org/grpc/encoding/gzip"` so the gateway gRPC server accepts gzip-compressed `IngestBatch` calls.
  3. **Telemetry & loss audit:** `BufferStats` (`lines 46-50`) lacks `oldest_record_age`, `replay_rate`, `dropped_records` (distinct from `evicted`), and per-tenant/source breakdown. Evictions (`lines 165-177`) increment `b.evicted++` silently without emitting an explicit loss/audit event or metric.
  4. **Jittered retry/backoff & backpressure:** `Flush` (`lines 257-283`) replays one item at a time and stops on first error; `main.go:292-304` ignores `Flush` return values (`_, _ = diskBuf.Flush(...)`) and has no jittered retry/backoff or backpressure signal to pause/throttle pollers when `sitebuf` utilization crosses high-water mark.
- **Documentation deliverable:** `docs/implementation/phase-49/wan-buffering-and-recovery.md`.

### P55-04 (`49-16`) — Safe NetFlow/IPFIX Edge Pre-Aggregation

- **Existing `flowagg` (`[VERIFIED]`):** `collectors/internal/netflow/flowagg.go:9-190` implements a bounded `100,000`-flow (`DefaultMaxActiveFlows`) 13-tuple `FlowKey` (`types.go:32-46`) aggregator with `10s` flush interval (`DefaultFlushInterval`), ephemeral port collapse at 80% occupancy (`flowagg.go:86-99`), and `__overflow__` sentinel bucket (`flowagg.go:115-149`).
- **Gaps vs P55-04:**
  1. **Raw-flow preservation/forwarding policy:** `AggregatorConfig` (`flowagg.go:22-26`) has no `RawMode` (`none` | `sampled` | `all` | `on_overflow`) or callback/channel to forward raw `FlowRecord`s when policy requires raw evidence.
  2. **Sampling & late-record accounting:** `FlowRecord.SamplingRate` (`types.go:25`) is decoded but not accounted for in `AggregatedFlow` (`types.go:49-58`) or `AggregatorStats` (`flowagg.go:29-34`); late/out-of-order records (timestamp older than current window watermark) are not counted separately.
  3. **Reduction & bytes-saved counters:** `AggregatorStats` (`flowagg.go:29-34`) tracks `RecordsIn`, `Overflowed`, `CollapsedPorts`, `Flushes`, but lacks `RecordsOut`, `RawBytesIn`, `AggregatedBytesOut` (or estimated bytes saved), `LateRecords`, `SampledRecords`, and reduction ratio.
  4. **Main loop integration bug (`[VERIFIED]`):** `collectors/cmd/collectors/main.go:232-244` marshals `[]netflow.AggregatedFlow` to JSON and enqueues it into `diskBuf`, while `main.go:294-296` only unmarshals `ingestv1.Envelope` protobufs from `diskBuf`. Flow flushes should be wrapped in an `ingestv1.Envelope` (e.g., `MetricBatch` / `EventBatch` or typed envelope) or tagged in `sitebuf` so `Flush` never fails `proto.Unmarshal`.

### P55-05 (`49-17`) — SNMP Trap Deduplication & Safe Aggregation

- **Existing `snmptrap` (`[VERIFIED]`):** `collectors/internal/snmptrap/listener.go:47-329` implements a bounded UDP listener (`MaxPacketBytes = 65535`, `PerSourceRPS = 50`, `PerSourceBurst = 100`, `QueueDepth = 1024`) that maps `trapOID` against `l.clears` (`lines 253-255`, setting `severity = "cleared"`) and `l.mappings` (`lines 256-261`), then enqueues one `EventRecord` per trap into `sitebuf.DiskBuffer` (`lines 297-303`).
- **Gaps vs P55-05:**
  1. **Deduplication & occurrence-aggregation window:** Every incoming trap currently emits a fresh `EventRecord` (`trap-<unix_nano>` at `line 275`) with no deduplication window.
  2. **Transport-duplicate vs repeated-occurrence separation:** Needs a configurable dedup window (`DedupWindow`, `MaxDedupEntries`) that separates:
     - **Transport duplicates** (same source, `trapOID`, normalized varbinds, and identical/matching request/uptime/agent-timestamp within a short transport-retry window → suppressed delivery count).
     - **Repeated occurrences** (same normalized key across distinct occurrences within the aggregation window → grouped into summary event with `occurrence_count`, `first_seen`, `last_seen`, `raw_evidence_ref`).
  3. **Clear/recovery bypass (`[VERIFIED]`):** `l.clears[trapOID]` (`listener.go:253-255`) already identifies clear OIDs. Any trap matching `l.clears` or changing severity/state **must** flush/bypass suppression immediately so recovery transitions are never delayed or dropped.
  4. **Varbind normalization:** Dedup fingerprint must normalize varbinds while excluding volatile uptime/timestamp OIDs (e.g., `1.3.6.1.2.1.1.3.0` `sysUpTime`, `1.3.6.1.6.3.1.1.4.1.0` handled separately as `trapOID`).
- **Documentation deliverable:** `docs/implementation/phase-49/edge-aggregation-validation.md`.

### P55-06 (`49-18`) — Fenced HA & Lease-Backed Ownership

- **Existing sharding (`[VERIFIED]`):** `collectors/internal/shard/consistent.go:25-100` provides an immutable FNV-1a + SplitMix64 virtual-node `ConsistentHashRing` (`DefaultVirtualNodes = 150`) and `OwnsTargetByMode` (`lines 87-100`). `collectors/internal/shard/ring.go:7-27` provides legacy modulo sharding. Neither tracks live peer liveness, leases, epochs, or stateful `flowagg`/`snmptrap` windows.
- **Required `shard/lease.go` design:**
  - Define a `LeaseStore` interface (supporting an in-memory implementation for offline unit tests and Valkey/Postgres implementations for production) with `Acquire`, `Renew`, `Release`, and `Inspect` operations returning `(Lease{OwnerID, Epoch, ExpiresAt}, error)`.
  - **Monotonic epoch fencing tokens:** Every lease acquisition/takeover increments a monotonic `Epoch uint64` so stale collectors cannot flush or commit `flowagg`/`snmptrap` state after losing ownership.
  - **Graceful rebalance & abrupt lease-expiry takeover:** On graceful shutdown, release leases and flush owned `flowagg`/`snmptrap` windows before exit; on abrupt failure, a peer acquires the expired lease with `epoch + 1`.
  - **Partition self-fencing:** A background renewal loop checks `time.Until(lease.ExpiresAt)` / renewal failures; if renewal fails or clock/lease expires, the collector immediately self-fences (stops polling/flushing owned targets and marks `/readyz` degraded) even if it can still reach targets or the central gateway.

## Common Pitfalls

1. **Forgetting gRPC gzip registration on `gateway`:** Enabling `grpc.UseCompressor("gzip")` in `collectors` without `_ "google.golang.org/grpc/encoding/gzip"` in `gateway/cmd/gateway/main.go` causes `Unimplemented: compressor not registered "gzip"` errors at runtime.
2. **Adding external deps to `collectors/go.mod`:** `klauspost/compress` is in `gateway/go.mod:38`, **not** `collectors/go.mod`. Adding it violates **D-55-01**. Use Go stdlib `compress/gzip` + `google.golang.org/grpc/encoding/gzip`.
3. **JSON-in-protobuf mismatch in `main.go`:** `main.go:236-243` enqueues JSON `[]netflow.AggregatedFlow` into `diskBuf`, while `main.go:295` calls `proto.Unmarshal(payload, &env)`. Any `sitebuf` replay test covering `flowagg` will fail unless `flowagg` flushes emit `ingestv1.Envelope` or `sitebuf` tags record types.
4. **Suppressing SNMP clear/recovery traps:** Normalizing trap keys without checking `l.clears` (`snmptrap/listener.go:253`) or severity transitions would suppress recovery events, violating **D-55-05**.
5. **Consistent hashing treated as HA:** Using `ConsistentHashRing` without lease TTL + monotonic epoch fencing causes split-brain duplicate polling and duplicate `flowagg`/`snmptrap` windows during network partitions.

## Environment Availability

| Dependency | Required By | Available | Version | Fallback |
|---|---|---|---|---|
| Go toolchain (`go`) | Building & testing `collectors/` and `gateway/` | ✓ | `go1.26.1 windows/amd64` | — |
| Python (`python`) | `deploy/airgap/generate-sbom.py` | ✓ | Python 3.x (repo `.venv` / system) | — |
| `collectors` unit tests | Baseline verification | ✓ | `go test ./...` passes across all 20 internal packages | — |

## Validation Architecture

### Test Framework
| Property | Value |
|---|---|
| Framework | Go `testing` stdlib (`go test`) |
| Config file | `collectors/go.mod` (`go 1.26.0`) |
| Quick run command | `cd collectors; go test ./internal/sitebuf/... ./internal/netflow/... ./internal/snmptrap/... ./internal/shard/...` |
| Full suite command | `cd collectors; go test ./...; go vet ./...` |

### Phase Requirements → Test Map
| Req ID | Behavior | Test Type | Automated Command | File Exists? |
|---|---|---|---|---|
| P55-01 | Bounded concurrency, per-target timeout, circuit breaker, non-logging Vault `secret_ref`, target health | unit | `cd collectors; go test -v ./internal/runtime/... ./internal/ratelimit/... ./internal/vault/...` | ❌ Wave 0 (`internal/runtime`) |
| P55-02 | `/healthz` + `/readyz` HTTP probes, config validation, SBOM includes `collectors/go.mod` | unit + script | `cd collectors; go test -v ./cmd/collectors/...; cd ..; python deploy/airgap/generate-sbom.py --dry-run` | ❌ Wave 0 (`cmd/collectors/*_test.go`) |
| P55-03 | Per-tenant/source quotas, `compress/gzip` round-trip, jittered backoff, backpressure, eviction audit & stats | unit | `cd collectors; go test -v ./internal/sitebuf/...` | ✅ (`buffer_test.go` — extend) |
| P55-04 | Raw-flow policy, sampling/late-record accounting, reduction ratio, source-vs-aggregated reconciliation | unit | `cd collectors; go test -v ./internal/netflow/...` | ✅ (`netflow_test.go` — extend) |
| P55-05 | Trap dedup vs repeated occurrence, varbind normalization, clear/recovery bypass | unit | `cd collectors; go test -v ./internal/snmptrap/...` | ✅ (`listener_test.go` — extend) |
| P55-06 | Lease acquire/renew/release, epoch fencing, abrupt expiry takeover, partition self-fencing | unit | `cd collectors; go test -v ./internal/shard/...` | ✅ (`consistent_test.go` — add `lease_test.go`) |

### Sampling Rate
- **Per task commit:** `cd collectors; go test ./internal/<pkg>/...`
- **Per wave merge:** `cd collectors; go test ./...; go vet ./...`
- **Phase gate:** Full suite green + `python deploy/airgap/generate-sbom.py --dry-run` + `git diff collectors/go.mod` empty (zero new deps) before `/gsd:verify-work`.

### Wave 0 Gaps
- [ ] `collectors/internal/runtime/` — shared runner, circuit breaker, and health tests (P55-01)
- [ ] `collectors/cmd/collectors/main_test.go` — `/healthz`, `/readyz`, and `sitebuf` flush integration tests (P55-02)
- [ ] `collectors/internal/shard/lease_test.go` — lease, epoch fencing, rebalance, and partition self-fencing tests (P55-06)

## Security Domain

### Applicable ASVS Categories
| ASVS Category | Applies | Standard Control |
|---|---|---|
| V2 Authentication | yes | mTLS SPIFFE SAN (`collectors/cmd/collectors/main.go:460-479`), Vault KVv2 token (`vault/provider.go:49-90`) |
| V3 Session Management | no | Stateless mTLS / per-target token polling |
| V4 Access Control | yes | Strict `tenant_id` scoping in `vault.BuildTenantSecretPath` (`provider.go:28-46`), `sitebuf` quotas, and `snmptrap`/`netflow` config (`Config.TenantID`) |
| V5 Input Validation | yes | Bounded UDP packets (`65535` B), bounded `sitebuf` items (`4 MiB`), connect-time SSRF pinning (`restapi/ssrf.go:121-192`) |
| V6 Cryptography | yes | TLS 1.2+ mTLS (`main.go:476`), SHA-256 release checksums |

### Known Threat Patterns for Go Site Collector
| Pattern | STRIDE | Standard Mitigation |
|---|---|---|
| Credential leakage in logs/health endpoints | Information Disclosure | Redact `String()` on providers (`vault/provider.go:86,141`); never include `secret_ref` payloads in `TargetHealth` errors |
| Noisy-neighbor / DoS exhausting `sitebuf` | Denial of Service | Per-tenant/source disk quotas + backpressure + explicit `dropped_records` audit counters |
| Split-brain duplicate polling / window corruption | Tampering / Repudiation | Monotonic epoch fencing tokens + partition self-fencing in `shard/lease.go` |
| SSRF via `restapi` target or pagination `next_link` | Elevation / Tampering | Existing `restapi/ssrf.go` connect-time DNS pinning + origin check (`collector.go:280-291`) |

## Sources

### Primary (HIGH confidence — inspected on disk)
- `collectors/go.mod`, `collectors/cmd/collectors/main.go`
- `collectors/internal/{snmp,winrm,ssh,k8s,cloud,restapi,ratelimit,vault,sitebuf,netflow,snmptrap,shard,universalpack}/*`
- `gateway/cmd/gateway/main.go`, `gateway/internal/ingest/server.go`
- `deploy/storage-collector/zenvora-site-collector.service`, `deploy/airgap/generate-sbom.py`
- `.planning/phases/55-site-collector-wan-edge-fenced-ha/55-CONTEXT.md`, `.planning/REQUIREMENTS.md`, `AGENTS.md`

## Metadata

**Confidence breakdown:**
- Standard stack & zero-dep constraint: HIGH — verified `collectors/go.mod:10-21` and `go test ./...`
- Architecture & integration gaps: HIGH — verified `gateway/cmd/gateway/main.go:169` and `collectors/cmd/collectors/main.go:236-303`
- Pitfalls & validation: HIGH — verified all existing test files and PowerShell 5.1 constraints

**Research date:** 2026-12-18
**Valid until:** 2027-01-17 (30 days; stable Go stdlib + existing internal packages)
