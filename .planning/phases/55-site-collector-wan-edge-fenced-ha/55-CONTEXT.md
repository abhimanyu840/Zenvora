# Phase 55: Shared Agentless Runtime, Site Collector WAN Buffering, Edge Reduction & Fenced HA - Context

**Gathered:** 2026-12-18  
**Status:** Ready for planning  
**Baseline Commit:** `ad2a0f7`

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

- **D-55-01 (Zero New Dependencies in `collectors/go.mod`):** `collectors/go.mod:10-21` does **not** include `klauspost/compress` (only `gateway/go.mod:38` does). Use Go stdlib `compress/gzip` and/or gRPC's built-in `google.golang.org/grpc/encoding/gzip` for `sitebuf` outbound WAN batch compression so `collectors/go.mod` adds zero external dependencies.
- **D-55-02 (Preserve Rust Universal Host Agent):** Keep `agent/` exclusively as the Rust universal host agent (`2.75 MiB` release binary, `7.36 MiB` idle RSS); never rewrite the host agent in Go.
- **D-55-03 (Reuse `sitebuf`, `netflow`, `snmptrap`, `shard/consistent.go`, and `deploy/storage-collector/`):** Extend existing packages in place rather than creating duplicate collector/buffer/sharding packages.
- **D-55-04 (Lease + Fencing Beyond Consistent Hashing):** `ADR-004` covered consistent hashing (`collectors/internal/shard/consistent.go:25-60`), which alone is not HA (`49-18`). Add `shard/lease.go` with explicit lease TTL, monotonic epoch fencing tokens, and partition self-fencing, and document the ADR extension note.
- **D-55-05 (Loss-Aware Edge Reduction):** Neither `sitebuf` overflow nor `flowagg`/`snmptrap` edge reduction may silently discard data; every eviction/drop/aggregation emits explicit counters and audit metadata, and SNMP clear/recovery traps bypass suppression.

### Agent Discretion
- Exact lease backend interface (in-memory/Valkey/Postgres-backed `LeaseStore` interface) so unit tests run offline without external services while production supports Valkey/Postgres.

</decisions>

<canonical_refs>
## Canonical References

- `AGENTS.md` — Bounded resources, `SEC-15`, `[HUMAN REVIEW]` SSRF & `cel-go` sandbox rules.
- `ai-workspace/prompts/specs/07-HUMMINGBIRD-PHASE-49-IMPLEMENTATION-AND-TCO.md` — Work packages `49-13`..`49-18`.
- `collectors/cmd/collectors/main.go` — Site Collector entrypoint (`TargetSpec`, `ConsistentHashRing`, `sitebuf`, `ratelimit`).
- `collectors/internal/sitebuf/buffer.go` — Existing `64 MiB` `.rec` FIFO disk buffer.
- `collectors/internal/netflow/flowagg.go` — Existing `100,000`-flow windowed aggregator.
- `collectors/internal/snmptrap/listener.go` — Existing bounded UDP trap listener (`65535` bytes, `1024` queue).
- `collectors/internal/shard/consistent.go` — Existing FNV-1a virtual-node ring.
- `deploy/storage-collector/zenvora-site-collector.service` — Existing systemd unit.

</canonical_refs>

<code_context>
## Existing Code Insights

- `collectors/internal/ratelimit/` already provides `TargetLimiter` (`collectors/cmd/collectors/main.go:115`).
- `collectors/internal/vault/` already provides `SecretRef` retrieval for collectors.
- `collectors/internal/restapi/ssrf.go` already enforces connect-time SSRF pinning.

</code_context>

<specifics>
## Specific Ideas

- Ensure `snmptrap` deduplication keys normalize varbinds excluding volatile timestamps/uptime while preserving `clear`/`recovery` OIDs and severity transitions.

</specifics>

<deferred>
## Deferred Ideas

- ClickHouse storage benchmarks, archive restore, query budgets, security suite, and ops runbooks → **Phase 56**.
- End-to-end WAN reduction vs raw forwarding benchmarks on identical datasets → **Phase 57** (`49-30`).

</deferred>
