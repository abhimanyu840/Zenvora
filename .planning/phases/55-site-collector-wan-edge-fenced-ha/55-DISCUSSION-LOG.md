# Phase 55: Shared Agentless Runtime, Site Collector WAN Buffering, Edge Reduction & Fenced HA - Discussion Log

> **Audit trail only.** Do not use as input to planning, research, or execution agents.
> Decisions are captured in CONTEXT.md — this log preserves the alternatives considered.

**Date:** 2026-12-22
**Phase:** 55-site-collector-wan-edge-fenced-ha
**Areas discussed:** Dirty-tree sequencing with Phase 54, `sitebuf` quota & eviction policy, Fenced HA lease store scope, Edge reduction defaults & raw NetFlow policy

---

## Dirty-tree sequencing with Phase 54

### Sequencing relative to uncommitted Phase 54 closeout
| Option | Description | Selected |
|--------|-------------|----------|
| Gate Phase 55 execution on Phase 54 commits | Commit the approved Phase 54 split first so Phase 55 starts on a clean baseline (especially `gateway/cmd/gateway/main.go`) | ✓ |
| Proceed on the dirty tree | Allow Phase 55 edits on top of uncommitted Phase 54 changes and untangle commits later | |
| Run collectors-only waves first | Start `collectors/`-only plans (`55-01`, `55-03`, `55-04`) now, defer `gateway/cmd/gateway/main.go` | |

### Baseline commit reference
| Option | Description | Selected |
|--------|-------------|----------|
| Update `55-CONTEXT.md` baseline to `8e18c2c` | Note uncommitted Phase 54 closeout; keep `ad2a0f7` as historical reference | ✓ |
| Keep `ad2a0f7` | Wait until Phase 54 commits land before updating baseline | |

### Handling existing `55-01..05` plans
| Option | Description | Selected |
|--------|-------------|----------|
| Keep existing `55-01..05` plans | Only refresh/replan where decisions changed | ✓ |
| Force full replan | Regenerate all 5 Phase 55 plans from scratch | |

**User's choice:** Gate execution on Phase 54 commits, baseline `8e18c2c` (+ historical `ad2a0f7`), targeted refresh of `55-01..05`.
**Notes:** Resolves overlap on `gateway/cmd/gateway/main.go` between Phase 54 (`54-06`) and Phase 55 (`55-02`).

---

## `sitebuf` quota & eviction policy

### Quota/eviction behavior
| Option | Description | Selected |
|--------|-------------|----------|
| Per-tenant/source oldest-first eviction + global backpressure | Evict oldest record from offending tenant/source (never cross-tenant) with audit counters; reject new writes only when global cap is full and no victim remains | ✓ |
| Strict reject-new | Never evict already-buffered records; return `ErrQuotaExceeded` / `ErrBackpressured` | |
| Configurable policy enum | `evict_oldest_self \| reject_new` defaulting to `evict_oldest_self` | |

### `Backpressured` signal threshold
| Option | Description | Selected |
|--------|-------------|----------|
| `0.80` high-water / `0.65` clear hysteresis | Signals `Backpressured=true` before hitting 100% cap | ✓ |
| `0.85` high-water, no hysteresis | Simple threshold | |
| Disable hysteresis | Callers poll `Stats().TotalBytes` directly | |

### Outbound WAN batch compression framing
| Option | Description | Selected |
|--------|-------------|----------|
| Uncompressed fallback header + gzip flag | Backward compatible with older receivers during rolling upgrades | ✓ |
| Require gzip unconditionally | Once enabled, emit gzip only | |

**User's choice:** Per-tenant oldest-first eviction + global backpressure, `0.80`/`0.65` hysteresis, uncompressed fallback header + gzip flag.
**Notes:** Reinforces `D-55-01` (stdlib `compress/gzip` only) and `D-55-05` (explicit loss audit counters).

---

## Fenced HA lease store scope

### `LeaseStore` backend scope
| Option | Description | Selected |
|--------|-------------|----------|
| `LeaseStore` interface + `InMemoryLeaseStore` only | Honors `D-55-01` (zero new deps in `collectors/go.mod`); defer Valkey/Postgres adapter | ✓ |
| Stdlib HTTP-backed `LeaseStore` client | Zero new deps, adds control-plane coupling | |
| Relax `D-55-01` and add Postgres/Valkey dep | Add client library to `collectors/go.mod` now | |

### Partition self-fencing behavior
| Option | Description | Selected |
|--------|-------------|----------|
| Fail-closed partition self-fencing | Stop flushing stateful `flowagg`/`snmptrap` windows past TTL minus `1/3` safety margin | ✓ |
| Grace-period hold | Keep serving for one extra TTL after renewal failure | |

### Opt-in activation flag
| Option | Description | Selected |
|--------|-------------|----------|
| Opt-in via `SHARD_LEASE_ENABLED=true` | Keep default `modulo` / `consistent_hash` behavior unchanged | ✓ |
| Automatic with `SHARD_MODE=consistent_hash` | Enable lease fencing automatically | |

**User's choice:** `InMemoryLeaseStore` only, fail-closed self-fencing at TTL minus `1/3`, opt-in via `SHARD_LEASE_ENABLED=true`.
**Notes:** Verified `collectors/go.mod` has no Postgres/Valkey clients.

---

## Edge reduction defaults & raw NetFlow policy

### Default `RawMode` in `netflow/flowagg.go`
| Option | Description | Selected |
|--------|-------------|----------|
| `"none"` (aggregate-only) | Supports configurable `"sampled"`, `"all"`, and `"on_overflow"` | ✓ |
| `"sampled"` (e.g., 1:100) | Continuous troubleshooting visibility | |
| `"on_overflow"` | Emit raw only when 100k table saturates | |

### SNMP trap dedup classification
| Option | Description | Selected |
|--------|-------------|----------|
| Separate transport duplicates from repeated occurrences | Exclude volatile uptime/timestamps; always bypass suppression for clear/recovery OIDs and severity transitions | ✓ |
| Collapse all matching traps into one counter | Still bypasses clear/recovery OIDs | |

### Gateway gRPC gzip registration location
| Option | Description | Selected |
|--------|-------------|----------|
| `gateway/cmd/gateway/main.go` | Minimal 1-line diff matching `55-02-PLAN.md` (after Phase 54 commits land) | ✓ |
| `gateway/internal/ingest/` shared init | Automatic for binary and unit tests | |

**User's choice:** `RawMode="none"` default, two-class SNMP trap dedup, gzip registration in `gateway/cmd/gateway/main.go`.
**Notes:** Aligns directly with existing `55-02-PLAN.md` and `55-03-PLAN.md`.

---

## Agent's Discretion
- Exact tuning constants inside `InMemoryLeaseStore` and unit test timing margins.
- Internal helper decomposition inside `collectors/internal/runtime/runner.go` and `collectors/internal/sitebuf/buffer.go`.

## Deferred Ideas
- Concrete Postgres/Valkey `LeaseStore` adapters → real-server validation / follow-up phase.
- ClickHouse storage benchmarks, archive restore, query budgets, security suite, and ops runbooks → Phase 56.
- End-to-end WAN reduction vs raw forwarding benchmarks on identical datasets → Phase 57 (`49-30`).
