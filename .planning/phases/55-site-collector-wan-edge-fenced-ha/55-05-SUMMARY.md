---
phase: 55-site-collector-wan-edge-fenced-ha
plan: 05
subsystem: collectors
tags: [site-collector, go, sitebuf, grpc-gzip, netflow, snmptrap, lease-fencing, sbom, packaging]
requires: [55-01, 55-02, 55-03, 55-04]
provides:
  - Wired single-binary Go Site Collector (collectors/cmd/collectors)
  - Extended buildCollectorHealthMuxWithState on ZENVORA_COLLECTORS_HEALTH_LISTEN
  - Cross-platform build + SHA-256 checksum matrix scripts
  - Windows ZenvoraSiteCollector service script & updated systemd unit
  - CycloneDX 1.5 SBOM coverage for collectors/go.mod and mapper/go.mod
  - Site Collector design and operations documentation
affects: [collectors, deploy, scripts, docs]
key-files:
  created:
    - collectors/cmd/collectors/main_test.go
    - scripts/build-site-collector.ps1
    - scripts/build-site-collector.sh
    - deploy/storage-collector/install-windows-service.ps1
    - docs/implementation/phase-49/site-collector-design-and-operations.md
  modified:
    - collectors/cmd/collectors/main.go
    - collectors/cmd/collectors/metrics.go
    - deploy/storage-collector/zenvora-site-collector.service
    - deploy/airgap/generate-sbom.py
status: complete
completed: 2026-12-22
commits: 0 # No git commit performed per orchestrator instructions
---

# Phase 55 Plan 05: Site Collector Wiring, Packaging & Operations Summary

Wired Wave 1–2 packages (`runtime.Runner`, `sitebuf` + gRPC gzip, `flowagg` `EventBatch` Envelope encoding, `snmptrap` dedup + `Mappings`, and `shard.LeaseManager`) into the single-binary Go Site Collector (`collectors/cmd/collectors`), extended the existing health/metrics HTTP mux (`buildCollectorHealthMuxWithState`) on `ZENVORA_COLLECTORS_HEALTH_LISTEN` with bounded `/readyz` fencing/health fields, added cross-platform build/checksum and Windows service scripts, integrated `collectors/go.mod` + `mapper/go.mod` into `deploy/airgap/generate-sbom.py`, and authored `docs/implementation/phase-49/site-collector-design-and-operations.md`. The Rust host agent (`agent/`) and `collectors/go.mod` remain completely untouched (`D-55-02`, `D-55-01`).

## Key Changes

### Task 1 `[HUMAN REVIEW]`: Daemon Wiring & Extended Health Mux
- `collectors/cmd/collectors/metrics.go`: Extended `collectorReadyStatus` with bounded fields (`status`, `owned_targets`, `fenced`, `sitebuf_healthy`, `ha_scope`) via `buildCollectorHealthMuxWithState`, while preserving `buildCollectorHealthMux` signature for existing `metrics_test.go`. Zero forbidden substrings emitted. `/readyz` returns `503` when fenced, disconnected, or `sitebuf` is backpressured. No second health server on `127.0.0.1:9108`.
- `collectors/cmd/collectors/main.go`:
  - Added stdlib `flag` + `encoding/json` `--config` loader (`loadConfig`) with precedence `flag > env > file > defaults`; default `ZENVORA_COLLECTORS_HEALTH_LISTEN` set to loopback `127.0.0.1:8082` (opt-in `:8082`, `"off"` disables).
  - Imported `_ "google.golang.org/grpc/encoding/gzip"` and wired `grpc.UseCompressor("gzip")` via `ingestSendOptions(cfg.SitebufEnableGzip)` on `IngestBatch` calls (no double compression with `sitebuf.Flush`).
  - Wired `runtime.NewRunner` (`ExecuteBatch`) into `runPoll`, gated by `leaseMgr.IsFenced()`.
  - Implemented `flowBatchToEnvelope(tenantID, siteID, flows, maxChunkBytes)` targeting `ingestv1.Envelope.Events` (`EventBatch`, `collection_method="netflow"`) chunked `<= 2 MiB` (`MaxItemBytes / 2`), replacing the JSON-in-proto mismatch on `netflow` `OnFlush`.
  - Migrated poll-failure spool fallback to `diskBuf.EnqueueWithMeta` (`sitebuf.PriorityBulk`, `t.TenantID`, `t.SiteID`).
  - Extracted `sitebuf` replay into a dedicated background drainer goroutine using `diskBuf.FlushWithRetry`, gated by `LeaseManager.IsFenced()`.
  - Loaded SNMP trap `Mappings`/clear OIDs from config (`snmp_trap_mappings`) or `SNMP_TRAP_MAPPINGS_JSON`, and wired `SNMP_TRAP_DEDUP_WINDOW`, `FLOW_RAW_MODE`, and `SITEBUF_ENABLE_GZIP`.
  - Gated `SHARD_LEASE_ENABLED=true` on `SHARD_LEASE_ALLOW_LOCAL_ONLY=true` (`initLeaseManager`), reporting `"ha_scope": "local_only"` in `/readyz`, and running `LeaseManager.GracefulRelease` on shutdown to close/drain `flowLn` and `trapLn`.
- `deploy/storage-collector/zenvora-site-collector.service:11`: Updated `ExecStart` to `--config /etc/zenvora/site-collector.json`.
- `collectors/cmd/collectors/main_test.go`: Added unit tests covering `/healthz` (`200`), `/readyz` (`200` healthy, `503` fenced / unhealthy `sitebuf`, zero forbidden labels), JSON `--config` precedence (`flag > env > file > defaults`), `SHARD_LEASE_ALLOW_LOCAL_ONLY` guard, `flowBatchToEnvelope` -> `sitebuf` (`EnableGzip: true`) -> `proto.Unmarshal` round-trip, and `ingestSendOptions`.

### Task 2: Packaging, Service Lifecycle, SBOM & Ops Docs
- `scripts/build-site-collector.ps1` & `scripts/build-site-collector.sh`: Cross-compile `./cmd/collectors` for `linux/amd64`, `linux/arm64`, and `windows/amd64` (`CGO_ENABLED=0 -trimpath -ldflags "-s -w"`) into `dist/site-collector/` with `SHA256SUMS`.
- `deploy/storage-collector/install-windows-service.ps1`: Manages `ZenvoraSiteCollector` via `sc.exe` (`-Action install|start|stop|uninstall`).
- `deploy/airgap/generate-sbom.py`: Added `parse_go_mod(repo_root / "collectors" / "go.mod")` and `parse_go_mod(repo_root / "mapper" / "go.mod")` to `build_sbom()`.
- `docs/implementation/phase-49/site-collector-design-and-operations.md`: Documented architecture, `D-55-02` separation from `agent/`, build/checksum matrix, Linux/Windows service lifecycle, `/healthz` + `/readyz` + `/metrics` probes, and upgrade/rollback drain gate.

## Deviations from Plan

- **[Rule 1 - Test fixture size]**: In `TestFlowBatchToEnvelopeSitebufRoundTrip`, initial `maxChunkBytes=450` was smaller than a single encoded `EventRecord` with 14 attributes + envelope metadata. Adjusted test chunk budget to `700` bytes so 1 record fits and 2 records reliably chunk into `>= 2` envelopes.

## Verification Results

| Command | Exit Code | Output Summary |
|---|---|---|
| `Push-Location collectors; go test -count=1 ./...; go vet ./...; go build ./cmd/collectors/...; Pop-Location` | `0 / 0 / 0` | `22/22` packages OK (`cmd/collectors` + 21 internal packages) |
| `Push-Location gateway; go test -count=1 ./...; Pop-Location` | `0` | `10` test packages OK, `cmd/pki` `[no test files]` |
| `powershell -ExecutionPolicy Bypass -File scripts\build-site-collector.ps1` | `0` | Built all 3 targets + `dist/site-collector/SHA256SUMS` |
| `python deploy\airgap\generate-sbom.py --dry-run` | `0` | `529` components discovered (`has_gosnmp=True`, `has_gjson=True`, `has_cel=True`) |
| PowerShell parser check (`install-windows-service.ps1`, `build-site-collector.ps1`) | `0` | `INSTALL_PS1_ERRORS=0 BUILD_PS1_ERRORS=0` |
| `git diff HEAD -- collectors/go.mod` | `0` | Empty (`0` lines changed, `D-55-01`) |
| `git status --porcelain agent/` | `0` | Empty (`0` lines changed, `D-55-02`) |

### Cross-Compiled Artifacts (`dist/site-collector/`)

| Artifact | Size (bytes) | SHA-256 |
|---|---|---|
| `zenvora-site-collector-linux-amd64` | `23736482` | `bc3162a2d19b77f8429ce3105d39e6823598673bc05a17554d06262c70f9de4d` |
| `zenvora-site-collector-linux-arm64` | `22347938` | `09f9fdb1e53117935eea6987f852f5ddcd97b0ed1c448d51d13e38d60f2d480d` |
| `zenvora-site-collector-windows-amd64.exe` | `24451072` | `3a24676ab5c47cb03936f5585b1ffb8bd0e8affdf66428a3fb6fef165e0deb33` |

## Explicit `NOT RUN` / Deferred Items

- **`go test -race ./...`**: NOT RUN on this Windows host (race detector requires CGO/GCC).
- **`systemd` unit execution** (`zenvora-site-collector.service`): NOT RUN (Windows host).
- **`linux/arm64` runtime execution**: NOT RUN (cross-compiled only on `windows/amd64`).
- **Multi-node HA failover & live WAN soak**: NOT RUN / deferred (`ha_scope` is `local_only` per `D-55-08`).
- **`[HUMAN REVIEW]` security sign-off** (`T-55-09`, `T-55-10`, `main.go` lease gate & health endpoint): Preserved as `[HUMAN REVIEW]` markers; NOT self-approved; deferred to real-server validation (`docs/validation/real-server-validation-register.md`).

## Self-Check: PASSED

All owned files exist on disk, `collectors/go.mod` and `agent/` are untouched, stray `collectors/collectors.exe` was removed, and all executed commands returned exit code `0`.
