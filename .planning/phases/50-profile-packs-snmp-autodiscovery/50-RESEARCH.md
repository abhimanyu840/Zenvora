# Phase 50: Universal Profile Pack Runtime, SNMP `GetBulk`/Traps/Syslog, Consistent-Hash Site Collector HA & Auto-Discovery Engine — Research

**Researched:** 2026-12-16
**Baseline Commit:** `ad2a0f7` (with uncommitted Phases 42–49 work on disk; do not mix commits)
**Domain:** Go Site Collector runtime, Ed25519-signed universal profile packs, SNMP `GetBulk`/Trap `:162`/Syslog `:514`/`:6514`, consistent-hash sharding, SSRF-guarded auto-discovery, FastAPI control plane & Postgres RLS migration `00022`
**Confidence:** HIGH (all existing runtime code, schemas, migrations, and fixtures inspected directly on disk this session)

---

## Summary

Phase 50 implements the Phase 48 architecture contracts locked in `ADR-004` (`docs/adr/ADR-004-collection-strategies-profile-packs-autodiscovery.md`) and `ADR-015` (`docs/adr/ADR-015-universal-profile-packs-and-autodiscovery.md`) across `collectors/`, `mapper/`, `api/`, and `storage/postgres/migrations/` (`00022_*`). The goal is to turn Zenvora's existing storage-only declarative profile foundation into a unified **Universal Signed Profile Pack Runtime** (`zenvora/universal-profile-pack/v1`), add **SNMP `GetBulk` table polling**, **SNMP Trap (`:162`) and Syslog (`:514` UDP/TCP, `:6514` TLS) listeners**, replace modulo FNV-1a sharding with a **consistent-hash virtual-node ring** (`SHARD_MODE=consistent_hash`), and add a bounded, SSRF-guarded **Site-Collector Auto-Discovery Engine** (`autodiscovery-policy.v1`) defaulting to `discovered_staged`.

The codebase is exceptionally well-prepared for reuse. `collectors/` already contains **37 `.go` files across 14 `internal/` packages**, including Ed25519 detached signature verification (`collectors/internal/storageprofile/loader.go:27-73`), a `64 MiB` / `4 MiB` atomic `.rec` FIFO disk buffer (`collectors/internal/sitebuf/buffer.go:15-23`), connect-time DNS-pinning SSRF HTTP client (`collectors/internal/restapi/ssrf.go:121-192`), tenant-scoped Vault KVv2 credentials (`collectors/internal/vault/provider.go:28-46`), per-target token-bucket rate limiting (`collectors/internal/ratelimit/limiter.go:13-83`), and `gosnmp v1.47.0` (`collectors/go.mod:13`). **Zero new external Go or Python dependencies are required.**

A negative grep across all `.go` and `.proto` files in `collectors/`, `gateway/`, and `proto/` confirms **`0` hits** for `GetBulk|snmptrap|TrapListener|ListenSyslog|syslog|AutoDiscover|ConsistentHash`. All four net-new runtime capabilities are clean greenfield additions wired into the existing single-binary Go Site Collector (`collectors/cmd/collectors/main.go`).

**Primary recommendation:** Build Phase 50 in 5 tightly scoped, feature-flagged waves — (1) Universal pack loader + lossless `storage-profile.v1` adapter, (2) Consistent-hash ring (`SHARD_MODE`) + SNMP `GetBulk` with counter32/64 wrap delta, (3) Bounded SNMP Trap (`:162`) & Syslog (`:514`/`:6514` TLS) listeners wired to `sitebuf`, (4) SSRF-guarded Auto-Discovery engine + `match_rules` + L2/L3/SAN observed edge emission, and (5) Additive Postgres migration `00022` (`FORCE ROW LEVEL SECURITY`) + FastAPI routers & conformance tests — keeping every `[HUMAN REVIEW]` gate explicit.

---

## Architectural Responsibility Map

| Capability | Primary Tier | Secondary Tier | Rationale |
|---|---|---|---|
| Universal pack schema validation, signing & catalog storage | API / Backend (`api/`) | Database (`storage/postgres/`) | Control plane owns tenant pack registry, RBAC, audit logging, and RLS persistence (`00022`). |
| Ed25519 pack verification & execution (`SEC-15`) | Site Collector (`collectors/`) | — | Verifies detached signature bytes **before** JSON decoding (`storageprofile/loader.go:48-56`); unsigned packs never execute. |
| SNMP `GetBulk` polling & counter-wrap delta | Site Collector (`collectors/internal/snmp/`) | `mapper/` | Runs inside customer sites/air-gap networks; emits canonical `Envelope` over mTLS `:9443`. |
| Unsolicited SNMP Trap (`:162`) & Syslog (`:514`/`:6514`) listeners | Site Collector (`collectors/`) | `sitebuf/` | Ingests site-local UDP/TCP/TLS streams, bounds packet/line size & RPS, buffers atomically in `sitebuf` FIFO. |
| Consistent-hash HA sharding (`SHARD_MODE`) | Site Collector (`collectors/internal/shard/`) | — | Reassigns only ~`1/N` targets on replica failure/scale-out, replacing modulo FNV-1a (`ring.go:17`). |
| Allowlisted CIDR/seed Auto-Discovery & edge discovery | Site Collector (`collectors/`) | API / Backend (`api/`) | Central API never scans private customer CIDRs (`ADR-015:33`); Site Collector emits `discovered_staged` entities & `observed` edges. |
| Operator triage (`discovered_staged` → `active`) | API / Backend (`api/`) | Frontend (`ui/`) | RBAC-gated approval transitions prevent transient/unapproved gear from polluting active topology. |

---

## Environment Availability (Windows Host)

| Dependency | Required By | Available | Path / Notes | Fallback |
|---|---|---|---|---|
| `go` | `collectors/`, `mapper/`, `gateway/` unit tests | ✓ | `C:\Program Files\Go\bin\go.exe` | — |
| `python` | `api/` tests, `tests/contracts/test_phase48_conformance.py`, profile validator | ✓ | `C:\Users\abhim\AppData\Local\Programs\Python\Python311\python.exe` | Use `python`, never `python3` |
| `cargo` | Rust agent compatibility checks | ✓ | `C:\Users\abhim\.cargo\bin\cargo.exe` | — |
| `gcc` | cgo (if ever needed) | ✓ | `C:\MinGW\bin\gcc.exe` | — |
| `buf` | Protobuf regeneration | ✗ | MISSING | Avoid editing `.proto` unless regenerated in Linux/CI; Phase 50 needs **no** proto edits |
| `helm` | Helm chart template validation | ✗ | MISSING | Skip `helm template` on Windows; document Linux/CI gate |
| `go test -race` | Go race detector | ⚠️ | Requires Linux/CI or cgo setup; historically skipped on Windows (`threat-and-failure-review.md:42`) | Must run in Linux CI before merge |

---

## Existing Code & Reuse Inventory (Verified on Disk)

**Counts measured this session:**
- `collectors/`: **37 `.go` files** across `cmd/collectors/main.go` and 14 `internal/` packages (`cloud`, `k8s`, `ratelimit`, `restapi`, `shard`, `sitebuf`, `snmp`, `ssh`, `storageengine`, `storagepacks`, `storageprofile`, `storagerules`, `vault`, `winrm`).
- `mapper/`: **4 `.go` files** (`engine.go`, `engine_test.go`, `flatten.go`, `profile.go`).
- `storage/postgres/migrations/`: **21 `.sql` files** (`00001_init_core.sql` .. `00021_canonical_source_instances_provenance.sql`). Next additive migration: **`00022_*`**.
- `collectors/`, `gateway/`, `proto/` negative grep for `GetBulk|snmptrap|TrapListener|ListenSyslog|syslog|AutoDiscover|ConsistentHash`: **`0` hits**.
- `tests/contracts/`: already contains `test_phase48_conformance.py` and Phase 50-relevant fixtures (`universal-profile-pack.v1__hitachi_storage_compat.json`, `universal-profile-pack.v1__snmp_if_getbulk.json`, `universal-profile-pack.v1__unsigned_missing_sig.json`, `universal-profile-pack.v1__cel_cost_exceeded.json`, `autodiscovery-policy.v1__cidr_staged.json`, `autodiscovery-policy.v1__ssrf_guard_disabled.json`, `event.v1__snmp_trap_linkdown.json`, `log.v1__syslog_rfc5424.json`, `metric.v1__snmp_getbulk_counter64_wrap.json`, `relationship.v1__lldp_l2_edge.json`, `relationship.v1__san_zoned_edge.json`).

| Existing Component | File:Line | Verified Behavior | Phase 50 Reuse Plan |
|---|---|---|---|
| Signed pack loader | `collectors/internal/storageprofile/loader.go:27-73` | `verifyPackSignature` checks `crypto/ed25519` over raw bytes **before** JSON decode (`DisallowUnknownFields()`, trailing token check). `DevAllowUnsigned` defaults `false`. | Reuse pattern directly in new `collectors/internal/universalpack/` loader; add `key_id` lookup + `content_sha256` verification from `signature` block. |
| Storage profile spec & allowlist | `collectors/internal/storageprofile/spec.go:10-20,465-525` | `APIVersion = "zenvora/storage-profile/v1"`, `MaxCallsCeiling = 5000`, `MaxSecondsCeiling = 300`, `MaxFanoutCeiling = 128`, `MaxPagesCeiling = 100`, `MaxBytesCeiling = 16777216`. `Permits()` + `isSafeAbsolutePath()` reject `..`, `%2e%2e`, `\x00`, `\`. | Reuse exact ceilings and `isSafeAbsolutePath()` in `universalpack`; wrap `ProfilePack` with `storage-profile-v1-to-universal-v1` adapter. |
| SNMP v2c/v3 client | `collectors/internal/snmp/collector.go:17-21,58-101,178-209` | `SNMPClient` has `Connect`, `Close`, `Get`. `DefaultClientFactory` configures `gosnmp.Version2c` or `Version3` (`AuthPriv`, `SHA256`, `AES`). `pduToSample` handles `Counter32`/`Counter64`/`TimeTicks`/`Integer`/`Gauge32`/`Uinteger32`. | Extend `SNMPClient` with `GetBulk(oids []string, nonRepeaters uint8, maxRepetitions uint32) (*gosnmp.SnmpPacket, error)`. Add stateful counter32/64 delta tracker. |
| Shard ring | `collectors/internal/shard/ring.go:7-27` | `ShardForTarget` uses modulo FNV-1a: `int(h.Sum64() % uint64(shardCount))`. `OwnsTarget` checks equality. | Keep `modulo` as fallback; add consistent-hash ring with virtual nodes gated by `SHARD_MODE=consistent_hash` (rollback via `SHARD_MODE=modulo`). |
| Site disk buffer | `collectors/internal/sitebuf/buffer.go:15-23,152-283` | `DefaultMaxBytes = 64 << 20` (64 MiB), `DefaultMaxItemBytes = 4 << 20` (4 MiB). Atomic temp-file write + rename (`.rec`), FIFO eviction, `Flush()` stops on first error. | Wire Trap/Syslog/Poll batches through `sitebuf.DiskBuffer` when gateway is unreachable or on flush retry. |
| SSRF guard | `collectors/internal/restapi/ssrf.go:16-39,98-192` | `SSRFPolicy` enforces HTTPS by default, DNS lookup, `checkIPAllowed` (blocks loopback, link-local, multicast, unspecified, optional private), connect-time DNS pinning, redirect re-validation (`MaxRedirects = 5`). | Reuse `checkIPAllowed` and `NewSSRFClient` (with `MaxRedirects = 0` / disabled redirects for discovery per `autodiscovery-policy.v1.schema.json:113`) inside Auto-Discovery. |
| Vault KVv2 credentials | `collectors/internal/vault/provider.go:22-46` | `BuildTenantSecretPath` enforces `tenants/<tenant_id>/<secret_ref>` and rejects traversal segments. `StaticDevProvider` for unit tests. | Reuse exclusively for SNMP, SSH, WinRM, Redfish, and discovery probe credentials. |
| Target rate limiter | `collectors/internal/ratelimit/limiter.go:13-83` | `TargetLimiter` wraps `golang.org/x/time/rate` with per-key token bucket and bounded exponential backoff. | Reuse for discovery RPS (`<= 200`), Trap/Syslog source rate caps, and `GetBulk` polling. |
| Mapper & CEL sandbox | `mapper/profile.go:9-18`, `mapper/engine.go:23-26,64,76-101` | `DefaultMaxLabels = 16`, `DefaultMaxValueBytes = 128`, `MaxRulesPerProfile = 128`, `MaxItemsPerPayload = 10_000`, `defaultCELCostLimit uint64 = 10_000`, `cel.ParserRecursionLimit(32)`. | Reuse `mapper.CompileProfile` / `Evaluate` for REST/Redfish/local_json transforms and enforce identical budgets for universal packs. |
| SSH & WinRM collectors | `collectors/internal/ssh/collector.go:19,160-200`, `collectors/internal/winrm/collector.go:17,62-157` | Both fetch credentials via `vault.CredentialProvider` and execute a single hardcoded command (`procQueryCmd` / `cimQuery`). | Extend with SHA-256 allowlist check (`command_sha256`) before running pack-supplied `ssh_command` / `winrm_query` templates. |
| Control-plane syncer | `collectors/internal/restapi/sync.go:37-118` | Polls `/api/v1/telemetry/profiles` and `/api/v1/telemetry/targets` with Bearer token and `8 MiB` read cap. | Reuse pattern to sync signed universal packs and enabled `autodiscovery-policy.v1` policies scoped by `site_id`. |
| Telemetry API router | `api/app/routers/telemetry_profiles.py:27-512` | CRUD + dry-run for `telemetry_mapping_profiles`, `telemetry_poll_targets`, `json_ingest_endpoints`; uses `validate_secret_ref` (`:44`) and `validate_webhook_url` (`:449`). | Follow identical RBAC (`require_permission`), `AuditLogger`, `psycopg` tenant `set_config('app.tenant_id', ...)`, and SSRF/secret validation conventions for new Phase 50 endpoints. |
| Storage & canonical migrations | `storage/postgres/migrations/00019_storage_module_s0.sql:33-49`, `00021_canonical_source_instances_provenance.sql:8-167` | `storage_profile_packs` exists (S0). `source_instances`, `freshness_states`, `sync_checkpoints` exist with `FORCE ROW LEVEL SECURITY` and `zenvora_app` grants. | Add `00022_*` additively: `universal_profile_packs`, `autodiscovery_policies`, `autodiscovery_runs`, `discovered_entities_staged` (or additive columns/tables) with `FORCE ROW LEVEL SECURITY`. |

### Note on Pre-Existing Untracked Proto Artifact (`events.pb.go:313`)
- `proto/gen/go/zenvora/ingest/v1/events.pb.go` is untracked on disk (`?? proto/gen/go/zenvora/`).
- Line `313` is `}.Build()` inside `file_zenvora_ingest_v1_events_proto_init()` (`events.pb.go:296-317`).
- A pre-existing panic at `events.pb.go:313` was noted from Phase 49 (likely caused by Go protobuf descriptor init mismatch across generated files). **Phase 50 must verify `go test ./...` in `collectors/` and `gateway/` before editing**, and must **not** modify `.proto` files unless `buf` is available in Linux/CI. Existing `EventBatch`, `LogBatch`, `MetricBatch`, and `Envelope` fields (`proto/zenvora/ingest/v1/ingest.proto:10-30`, `events.proto:7-19`) already cover SNMP traps (as `EventRecord`), Syslog (as `LogRecord`), and SNMP `GetBulk` metrics (as `MetricSample`).

---

## Standard Stack & Dependencies

**Go (`collectors/go.mod`, `mapper/go.mod`):**
- `github.com/gosnmp/gosnmp v1.47.0` (`collectors/go.mod:13`) — SNMP v2c/v3 client (`GetBulk` support in `gosnmp.GoSNMP`) and trap listener (`gosnmp.NewTrapListener` — `[ASSUMED]` exact signature; verify in local Go module cache during execution before writing code).
- `github.com/hashicorp/vault/api v1.23.0` (`collectors/go.mod:14`) — Vault KVv2 credentials.
- `github.com/masterzen/winrm` (`collectors/go.mod:15`) — WinRM execution.
- `github.com/tidwall/gjson v1.21.2` (`collectors/go.mod:16`) — bounded JSON extraction.
- `cel.dev/cel-go v0.33.4` (`mapper/go.mod:8`) — sandboxed CEL with `CostLimit(10_000)` and `ParserRecursionLimit(32)`.
- `golang.org/x/crypto v0.60.0` (`collectors/go.mod:17`) — SSH client.
- `golang.org/x/time v0.16.0` (`collectors/go.mod:18`) — token-bucket rate limiter.
- Go stdlib: `crypto/ed25519`, `crypto/sha256`, `crypto/tls`, `hash/fnv`, `net`, `net/netip`, `regexp`, `sync`.

**Python (`api/`):** FastAPI + Pydantic v2 + `psycopg` (existing; zero new dependencies).

**No new packages proposed.** Zero Package Legitimacy Gate issues.

---

## Exact Gap List (vs. Phase 48 Contracts)

| # | Contract Requirement | Current State (`path:line`) | Gap to Close in Phase 50 |
|---|---|---|---|
| G1 | `universal-profile-pack.v1` schema & loader (8 protocols, `match_rules`, `trap_mappings`, `health_rules`, embedded `signature`) | Only `storageprofile` exists for `zenvora/storage-profile/v1` (`collectors/internal/storageprofile/spec.go:12`, `loader.go:53`) | New `collectors/internal/universalpack/` with strict validator, `ed25519` trust store keyed by `key_id` + `content_sha256`, and lossless `storage-profile-v1-to-universal-v1` adapter. |
| G2 | Hard caps on `cel_cost_limit <= 10_000`, `max_labels <= 16`, `max_label_value_bytes <= 128`, `local_json.max_body_bytes <= 1 MiB` | Enforced in `mapper/profile.go:10-14` & `engine.go:24`, not yet in pack spec | Enforce in `universalpack.Validate()` and runtime (`command_sha256` exact match for `ssh_command`/`winrm_query`; loopback regex + `1 MiB` cap for `local_json`). |
| G3 | Consistent-hash ring with virtual nodes (`ADR-004:32-33`, `D-05`) | Modulo FNV-1a only (`collectors/internal/shard/ring.go:17`) | Add `ConsistentHashRing` (e.g. `150` vnodes/peer, FNV-1a 64-bit, sorted ring binary search) behind `SHARD_MODE=consistent_hash` (default `modulo` during rollout, or `consistent_hash` with instant env rollback). |
| G4 | SNMP `GetBulk` table polling (`ifXTable`, BGP/OSPF, Entity-MIB) + counter32/64 wrap delta (`ADR-004:29`, `D-02a`) | `SNMPClient` has `Get` only (`collectors/internal/snmp/collector.go:20`); `pduToSample` emits raw values (`:186-205`) | Add `GetBulk` (`max_repetitions <= 50`, bounded `max_pages <= 100`), OID prefix allowlist check, and per-`(tenant, site, target, oid)` counter32/64 wrap delta tracker. |
| G5 | SNMP Trap listener (`:162` UDP) (`ADR-004:28`, `D-02a`) | `0` hits on disk | New `collectors/internal/snmptrap/`: bounded packet size, per-source RPS cap, v1/v2c/v3 support, `trap_mappings` OID-to-`EventRecord` (incl. `clear_oid`), enqueue to `sitebuf`. |
| G6 | Syslog listener (`:514` UDP/TCP, `:6514` TLS) (`ADR-004:28`, `D-02a`) | `0` hits on disk | New `collectors/internal/syslog/`: RFC 3164 & RFC 5424 parser, bounded line/frame size (e.g. `64 KiB`), TLS 1.2+ on `:6514`, per-source RPS cap, max TCP connections, emit `LogRecord`, enqueue to `sitebuf`. |
| G7 | Auto-Discovery engine (`autodiscovery-policy.v1`, `ADR-015:32-38`, `D-04`) | `0` hits on disk | New `collectors/internal/autodiscovery/`: CIDR expansion capped at `max_targets_per_run <= 4096`, `denied_cidrs` + `ssrf_guard` (`dns_pinning`, block loopback/link-local/multicast, no redirects), bounded concurrency `<= 64` & RPS `<= 200`, `match_rules` pack fingerprinting (`require_signed_pack: true`), L2/L3/SAN observed edge hints (`lldp`, `cdp`, `arp`, `bgp`, `ospf`, `san_wwpn`, `iscsi_iqn`), default `discovered_staged` vs opt-in `auto-enroll`. |
| G8 | `collectors/cmd/collectors/main.go` wiring | Currently only polls `TargetSpec` directly with modulo `shard.OwnsTarget` (`main.go:119`) and sends directly to gRPC (`main.go:156`) | Wire feature flags (`SHARD_MODE`, `SNMP_TRAP_ENABLED`, `SYSLOG_ENABLED`, `AUTODISCOVERY_ENABLED`, `SITEBUF_DIR`), `sitebuf` fallback on send failure, and graceful listener shutdown. |
| G9 | Postgres migration `00022` & FastAPI control plane | Head is `00021` (`storage/postgres/migrations/00021_canonical_source_instances_provenance.sql`); no universal-pack or autodiscovery router | Add additive `00022_phase50_profile_packs_autodiscovery.sql` (`FORCE ROW LEVEL SECURITY` on all tables) + `api/app/routers/profile_packs.py` and `api/app/routers/autodiscovery.py` with `discovered_staged` → `active` approval endpoint. |

---

## Security & Human-Review Gates (`AGENTS.md`)

All items below require `[HUMAN REVIEW]` before merge:

1. **Ed25519 Signed Universal Profile Packs (`SEC-15`):** Verify signature over canonical JSON bytes **before** parsing; reject unsigned, expired/unknown `key_id`, or mismatched `content_sha256`. Document offline key rotation & revocation for air-gapped sites (`threat-and-failure-review.md:43`).
2. **Collector connect-time SSRF (`autodiscovery-policy.v1`):** Refuse policies with `dns_pinning != true`, `block_loopback != true`, `block_link_local != true`, `block_multicast != true`, or `allow_redirects != false`. Always intersect probe targets against `allowlisted_cidrs \ denied_cidrs` and block `169.254.0.0/16` metadata endpoints even if omitted from `denied_cidrs`.
3. **Vault `secret_ref` only:** Never accept inline SNMP communities, v3 passphrases, SSH keys, or passwords in packs or discovery policies. Use `vault.BuildTenantSecretPath` (`collectors/internal/vault/provider.go:28-46`) and Python `validate_secret_ref`.
4. **`cel-go` sandbox (`<= 10,000` cost):** Reuse `mapper/` env with `cel.CostLimit(10_000)` and `cel.ParserRecursionLimit(32)`; never enable I/O/network extensions.
5. **Command template hashing (`ssh_command` / `winrm_query`):** Enforce exact SHA-256 match between `command.command_template` and an `allowlist[]` entry with `reads: true` and matching `command_sha256`. Reject arbitrary commands.
6. **UDP/TCP/TLS listener bounds (`:162`, `:514`, `:6514`):** Hard-cap datagram/line sizes, max concurrent TCP/TLS connections, per-source RPS, and queue depth; drop excess with self-observability counters (never OOM). Derive `tenant_id` from collector site identity / mTLS cert, **never** from untrusted packet payload.
7. **RBAC / RLS tenancy (`00022`):** Every new Postgres table must have `tenant_id`, `ENABLE ROW LEVEL SECURITY`, `FORCE ROW LEVEL SECURITY`, `tenant_isolation` policy, and explicit `zenvora_app` grants (matching `00021_canonical_source_instances_provenance.sql:139-166`).
8. **Privileged port note (`:162`, `:514`):** Non-root containers require `NET_BIND_SERVICE` capability or non-privileged listen port remapping (e.g. `:10162`, `:10514`) via env/Helm Service (`ADR-004:53`). Make listen addresses fully configurable via env vars.

---

## Recommended Wave Decomposition

| Wave | Scope | Key Files (New / Edited) | Verification |
|---|---|---|---|
| **Wave 1** | Universal Profile Pack Runtime & `storage-profile.v1` Compatibility Adapter | `collectors/internal/universalpack/{spec.go,loader.go,compat.go,match.go,pack_test.go}` | `go test ./internal/universalpack/...` incl. Hitachi CM & Dell PowerStore compat, unsigned rejection, tampered bytes, unknown `key_id`, CEL cost > 10k, SSH/WinRM SHA-256 mismatch, `local_json` > 1 MiB. |
| **Wave 2** | Consistent-Hash Site Collector HA Ring & SNMP `GetBulk` + Counter Wrap | `collectors/internal/shard/{consistent.go,consistent_test.go}`, `collectors/internal/snmp/{collector.go,bulk.go,counter.go,bulk_test.go}` | `go test ./internal/shard/... ./internal/snmp/...`; verify adding 1 replica to 4-node ring moves ~20–25% of targets (vs ~75%+ modulo), verify Counter32/Counter64 wraparound math and `max_repetitions <= 50`. |
| **Wave 3** | Bounded SNMP Trap (`:162`) & Syslog (`:514`/`:6514` TLS) Listeners | `collectors/internal/snmptrap/{listener.go,listener_test.go}`, `collectors/internal/syslog/{listener.go,rfc5424.go,listener_test.go}` | `go test ./internal/snmptrap/... ./internal/syslog/...` using ephemeral loopback ports; test `clear_oid`, RFC 3164/5424 parsing, oversized frame drop, rate limiting, TLS `:6514`. |
| **Wave 4** | SSRF-Guarded Auto-Discovery Engine & Site Collector `main.go` Wiring | `collectors/internal/autodiscovery/{policy.go,engine.go,engine_test.go}`, `collectors/cmd/collectors/main.go` | `go test ./internal/autodiscovery/... ./cmd/...`; test `169.254.169.254` & loopback blocked, `max_targets_per_run` enforced, `sysObjectID` match, `discovered_staged` default vs opt-in `auto-enroll`, feature flags default safe. |
| **Wave 5** | Additive Postgres Migration `00022`, FastAPI Routers & Contract Verification | `storage/postgres/migrations/00022_phase50_profile_packs_autodiscovery.sql`, `api/app/routers/{profile_packs.py,autodiscovery.py}`, `api/tests/test_phase50_*.py` | `python -m pytest tests/contracts/test_phase48_conformance.py api/tests/test_phase50_*.py`; static RLS & `secret_ref` checks; document Linux CI `go test -race ./...` & `helm template` as skipped on Windows. |

---

## Risks & Mitigations

| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|
| Pre-existing untracked `proto/gen/go/zenvora/ingest/v1/events.pb.go:313` init panic | Medium | High | Run `go test ./...` in Wave 1 before coding; report exact output. Do not edit `.proto` on Windows (`buf` missing). |
| Dirty git tree (`464+` entries from Phases 42–49) | High | Medium | Never touch unrelated dirty files; never run `git commit`; keep edits strictly additive/scoped to Phase 50 files. |
| `gosnmp.NewTrapListener` API differences in `v1.47.0` | Low | Low | Inspect `gosnmp` source in Go module cache before implementing `snmptrap/listener.go`. |
| Trap/Syslog storm saturating Site Collector or WAN | Medium | High | Enforce per-source RPS limiter, max UDP/TCP frame size, max TCP conn cap, and `sitebuf` `64 MiB` FIFO eviction with drop counters. |
| Consistent-hash migration causing brief duplicate/gap polling | Medium | Medium | Gate behind `SHARD_MODE=consistent_hash` with instant rollback to `SHARD_MODE=modulo`; deploy all replicas in a site together with the same peer list. |
| Privileged port binding failures (`:162`, `:514`) in rootless Podman/K8s | High | Low | Make listen ports configurable via env vars; default docs show `NET_BIND_SERVICE` or high-port NAT mapping. |

---

## Rollback Strategy

All Phase 50 runtime features are independently gated and strictly additive (per `docs/architecture/phase-48/migration-adoption-plan.md:42-60`):
- **Sharding:** Set `SHARD_MODE=modulo` to revert immediately to `shard.ShardForTarget` (`collectors/internal/shard/ring.go:7-18`).
- **Listeners:** Set `SNMP_TRAP_ENABLED=false` / `SYSLOG_ENABLED=false` to disable unsolicited listeners without affecting polling. `sitebuf` retains buffered `.rec` files cleanly across restarts.
- **Auto-Discovery:** Set `AUTODISCOVERY_ENABLED=false` to halt scanning; existing `discovered_staged` rows remain untouched for manual review.
- **Universal Packs:** Existing `zenvora/storage-profile/v1` packs and `collectors/internal/storageprofile/` remain unmodified and loadable directly.
- **Database:** `00022` is strictly additive (new tables only, zero alterations to `00001..00021`); application rollback simply ignores the new tables.
- **Fail-closed invariant:** Rollbacks must **never** weaken `tenant_id` derivation, `FORCE ROW LEVEL SECURITY`, Ed25519 signature checks, Vault `secret_ref` validation, or SSRF DNS-pinning guards.

---

## Assumptions Log

| # | Claim | Section | Risk if Wrong |
|---|---|---|---|
| A1 | `github.com/gosnmp/gosnmp v1.47.0` exposes `NewTrapListener` and `GetBulk` with `(oids []string, nonRepeaters uint8, maxRepetitions uint32)` signature. | Standard Stack | Low — Wave 2/3 executor checks local Go module cache before writing code and adapts signature if needed. |
| A2 | `events.pb.go:313` init panic noted in Phase 49 handoff may still trigger when running `go test` importing `proto/gen/go/zenvora/ingest/v1`. | Reuse Inventory / Risks | Medium — Executor verifies with `go test` in Wave 1 and surfaces any panic before proceeding. |

---

## Metadata

**Confidence breakdown:**
- Existing code & reuse inventory: **HIGH** (all key files opened and line-cited directly this session)
- Phase 48 contracts & gap list: **HIGH** (ADRs, design docs, schemas, and contract fixtures verified)
- `gosnmp v1.47.0` trap listener method signatures: **MEDIUM** (module version verified in `go.mod:13`, internal package source not opened)

**Research date:** 2026-12-16
**Valid until:** 30 days (stable contracts; re-check once Phases 42–49 dirty tree is committed)
