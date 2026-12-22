# Lite Profile Capability & Parity Validation (`49-20` / `49-21` / `P54-04`)

**Date:** 2026-12-20  
**Plan:** `.planning/phases/54-handoff-envelope-lite-spool-vertical-slice/54-04-PLAN.md` (Wave 3, Requirement `P54-04`)  
**Workspace:** `c:/Users/abhim/code_playground/Zenvora`  
**Preservation Rule (`D-54-04`):** Zero `git commit`, `git reset`, `git stash`, `git checkout`, or `STATE.md`/`ROADMAP.md` edits performed. Zero new Python or Go dependencies added.

---

## 1. Evidence & Status Vocabulary (`D-54-05`)

- **Canonical status labels:** `VERIFIED_EXISTING`, `PARTIAL`, `UNVERIFIED`, `MISSING`, `CONFLICTING`, `NOT_APPLICABLE`
- **Canonical evidence labels:** `CODE_PRESENT`, `UNIT_TESTED`, `CONTRACT_TESTED`, `INTEGRATION_TESTED`, `SIMULATED`, `REAL_SYSTEM_TESTED`, `LOAD_TESTED`, `SECURITY_REVIEWED`, `PRODUCTION_VALIDATED`

---

## 2. Deployment Profile Configuration & Capability Matrix

Implemented in `api/app/config.py` (`VALID_DEPLOYMENT_PROFILES` at line 10, `_parse_deployment_profile` at line 13, `profile_capabilities` at line 27, `Settings.deployment_profile` at line 133, `Settings.from_env()` at lines 192–194), surfaced by `api/app/services/health_probe.py` (`probe_system_health` line 83, `sanitize_workspace_status` lines 110–186), and returned by `GET /api/v1/workspace-status` (`api/app/routers/overview.py:404-431`).

| Field | `lite` | `standard` | `distributed` | Source / Note |
|---|---|---|---|---|
| `capabilities.kafka_streaming` | `false` | `true` | `true` | Static profile flag (`api/app/config.py:34-80`) |
| `capabilities.local_wal_spool` | `true` | `false` | `false` | `LiteSink` bounded WAL/spool (`gateway/internal/sink/spool.go`) |
| `capabilities.flows_ingest` | `false` | `true` | `true` | Static profile flag (`api/app/config.py:34-80`). **Enforced in gateway (Q1 / `D-54-02`, 2026-12-22):** unspooled Lite `POST /v1/flows` mount removed at `gateway/cmd/gateway/main.go:156`; `mountFlowsHandler` gates route registration on `lcfg.enableOTLP()` and `specs[i].addr == lcfg.otlpHTTPAddr` |
| `capabilities.multi_node_ha` | `false` | `false` | `true` | Static profile flag (`api/app/config.py:34-80`) |
| `capabilities.ai_enabled` | `true` | `true` | `true` | Static profile flag (`api/app/config.py:34-80`) |
| `topology_limits.max_hosts` | `100` | `2500` | `10000` | Plan `54-04` contract |
| `topology_limits.max_metrics_per_sec` | `10000` | `100000` | `500000` | Plan `54-04` contract |
| `topology_limits.max_active_series` | `50000` | `500000` | `2000000` | **Assumed default** proportional to host count (no repo constant existed) |

- **Fail-fast validation (`T-54-11`):** `_parse_deployment_profile(raw)` accepts `lite`, `standard`, `distributed` (case-insensitive, surrounding whitespace trimmed; `None`/empty defaults to `standard`) and raises `ValueError` for any other value.
- **Sanitization (`T-54-10`):** `sanitize_workspace_status` preserves `overall_status`, `checked_at`, `version`, and `components`, and emits only the validated `profile` string, static capability booleans, and numeric topology limits — zero DSNs, hostnames, ports, paths, or exception strings.
- **Q1 Closure (`D-54-02`, 2026-12-22) & Deployment Pairing Invariant:**
  - Unspooled Lite `POST /v1/flows` has been **disabled** in `gateway/cmd/gateway/main.go:156` (matching `flows_ingest: false`). `mountFlowsHandler` guards `POST /v1/flows` with `flowsHandler != nil && lcfg.enableOTLP()` and mounts exclusively on the listener spec where `specs[i].addr == lcfg.otlpHTTPAddr` (no `specs[0]` fallback onto `ProfilePromWrite` or `ProfileJSON`; verified by `TestMountFlowsHandlerProfiles`, `16/16` subtests passing in Plan `54-06`).
  - **Required deployment pairing invariant:** Because `api/` reads `ZENVORA_DEPLOYMENT_PROFILE` (`api/app/config.py:192-194`) and `gateway/` reads `QUEUE_BACKEND` (`gateway/cmd/gateway/main.go:64`), deployments must pair `ZENVORA_DEPLOYMENT_PROFILE=lite` ↔ `QUEUE_BACKEND=lite|none` and `ZENVORA_DEPLOYMENT_PROFILE=standard|distributed` ↔ `QUEUE_BACKEND=kafka`.
  - **Retained unmounted library helper:** `ingest.NewLiteFlowsHandler` remains retained unmounted in `gateway/internal/ingest/flows_handler.go` (comment-only update in Plan `54-06`) pending future WAL-backed Lite flow support; `api/app/routers/flows.py` remains mounted for control-plane read/policy endpoints.
  - **Out-of-scope follow-up:** `storage/cmd/writer/main.go:39-43` defaults `ZENVORA_FLOWS_ENABLED` to `"false"` (so Kafka-backed flow storage in `standard`/`distributed` requires setting `ZENVORA_FLOWS_ENABLED=true` explicitly). Evaluating whether to change that default is tracked in `docs/validation/stabilization-closeout-report.md`.

---

## 3. Lite vs Distributed Sink Parity Matrix

Tested by `TestLiteVsKafkaSinkParity` (`gateway/internal/sink/parity_test.go`) against `gateway/internal/sink/sink.go`, `gateway/internal/ingest/envelope_adapter.go`, and `storage/writer/writer.go`.

| Parity Surface | `LiteSink` Path | `KafkaSink` Path | Result | Status | Evidence Labels |
|---|---|---|---|---|---|
| Canonical `metrics` envelope (gauge + counter + additive fields `5..9`, `16..17`) | `NormalizeAndValidateEnvelope` -> `LiteSink.Publish` -> `BatchWriter` -> `captureBatchInserter` | `NormalizeAndValidateEnvelope` -> `KafkaSink.TopicForEnvelope` (`zenvora.metrics.v1`) -> `proto.Marshal`/`proto.Unmarshal` -> `NormalizeAndValidateEnvelope` -> `BatchWriter` -> `captureBatchInserter` | Identical `CanonicalMeta`, `SeriesRow` (excluding wall-clock `UpdatedAt`), and `SampleRow` slices | `VERIFIED_EXISTING` | `CODE_PRESENT`, `UNIT_TESTED`, `CONTRACT_TESTED` |
| Canonical `logs` envelope (additive fields `5..9`, `16..17`) | Same `LiteSink` path | Routed to `zenvora.logs.v1`, proto round-tripped, written via `BatchWriter` | Identical `CanonicalMeta` and `LogRow` slices | `VERIFIED_EXISTING` | `CODE_PRESENT`, `UNIT_TESTED`, `CONTRACT_TESTED` |
| Canonical `events` envelope (additive fields `5..9`, `16..17`) | Same `LiteSink` path | Routed to `zenvora.events.v1`, proto round-tripped, written via `BatchWriter` | Identical `CanonicalMeta` and `EventRow` slices | `VERIFIED_EXISTING` | `CODE_PRESENT`, `UNIT_TESTED`, `CONTRACT_TESTED` |
| Canonical `heartbeat` envelope (additive fields `5..9`, `16..17`) | Same `LiteSink` path | Routed to `zenvora.events.v1`, proto round-tripped, written via `BatchWriter` | Identical `CanonicalMeta` and `EventRow` slices | `VERIFIED_EXISTING` | `CODE_PRESENT`, `UNIT_TESTED`, `CONTRACT_TESTED` |
| Duplicate `idempotency_key` delivery (2x metrics batch) | `BatchWriter` dedups `metrics_series` by `series_id` (`2` rows) and, post-`ZV-FIX-04.2` (`storage/writer/writer.go` bounded `maxSeenIdempEntries=100_000` FIFO ring + `inFlightIdemp`), dedups duplicate samples to `2` `SampleRow`s | Identical `BatchWriter` behavior (`2` `SeriesRow`s, `2` `SampleRow`s) | Identical output across both modes; confirmed `1` row/run in live ClickHouse (`engineering-stabilization-report.md`) *(note: original `54-04` snapshot emitted `4` samples prior to `ZV-FIX-04.2`)* | `VERIFIED_EXISTING` | `CODE_PRESENT`, `UNIT_TESTED`, `CONTRACT_TESTED` |
| Nil envelope error handling | `LiteSink.Publish(ctx, nil)` -> `"cannot publish nil envelope"` (`sink.go:467`) | `KafkaSink.Publish(ctx, nil)` -> `"cannot publish nil envelope"` (`sink.go:133`) | Exact error string match | `VERIFIED_EXISTING` | `CODE_PRESENT`, `UNIT_TESTED`, `CONTRACT_TESTED` |
| Unsupported / nil payload error handling | `LiteSink.Publish` -> `"unsupported envelope payload type <nil>"` (`sink.go:478`, fixed in `54-04`) | `KafkaSink.TopicForEnvelope` -> `"unsupported envelope payload type <nil>"` (`sink.go:127`) | Exact error string match after fixing missing payload guard in `LiteSink.Publish` | `VERIFIED_EXISTING` | `CODE_PRESENT`, `UNIT_TESTED`, `CONTRACT_TESTED` |
| `TENANT_MISMATCH` enforcement (`strict=false` and `strict=true`) | Upstream `ingest.NormalizeAndValidateEnvelope` rejects with `codes.PermissionDenied` (`TENANT_MISMATCH`) | Same upstream `ingest.NormalizeAndValidateEnvelope` gate | Rejected identically before either sink | `VERIFIED_EXISTING` | `CODE_PRESENT`, `UNIT_TESTED`, `CONTRACT_TESTED` |
| `GET /api/v1/workspace-status` profile & capability reporting | Reports `profile="lite"`, static capability flags, numeric topology limits | Reports `profile="distributed"` / `"standard"`, static capability flags, numeric topology limits | Preserves existing schema; zero internal leaks | `VERIFIED_EXISTING` | `CODE_PRESENT`, `UNIT_TESTED`, `CONTRACT_TESTED` |
| Live ClickHouse write + real Kafka broker round-trip | Not run in `54-04` (uses in-memory `captureBatchInserter`) | Not run in `54-04` (uses `TopicForEnvelope` + `proto.Marshal`/`Unmarshal`) | Pending live stack run | `UNVERIFIED` | `CODE_PRESENT` |
| Sustained load/throughput at profile limits (`10k` / `100k` / `500k` mps) | Not run in `54-04` | Not run in `54-04` | Pending benchmark run | `UNVERIFIED` | `CODE_PRESENT` |
| `LiteSink` outage WAL spool/replay under live ClickHouse restart | Unit-tested in `gateway/internal/sink/sink_test.go` (`flakyInserter`); not run against live ClickHouse | N/A | Live restart drill not run in `54-04` | `PARTIAL` | `CODE_PRESENT`, `UNIT_TESTED` |
| Security human review of profile config & sanitization | Pending review | Pending review | Not yet reviewed | `UNVERIFIED` | `CODE_PRESENT` |
| Production deployment validation | Not run | Not run | Not yet validated | `UNVERIFIED` | `CODE_PRESENT` |

---

## 4. Deviation Fixed During Parity Testing

- **Bug (`gateway/internal/sink/sink.go:474-478`):** `LiteSink.Publish` previously passed an envelope with `Payload: nil` directly to `BatchWriter.WriteEnvelopes`, which silently returned `0, nil` instead of rejecting the unsupported payload like `KafkaSink.TopicForEnvelope` (`sink.go:127`). Added a 5-line payload-type `switch` after the closed-spool check in `LiteSink.Publish` returning `fmt.Errorf("unsupported envelope payload type %T", env.Payload)`.

---

## 5. Exact Verification Commands & Observed Outputs

### 5.1 Python Control Plane (`pytest` + `ruff`)

```powershell
$env:PYTHONPATH = ".;api"; api\.venv\Scripts\python.exe -m pytest api\tests\test_workspace_status_u15.py -q
api\.venv\Scripts\ruff.exe check api/app/config.py api/app/services/health_probe.py api/app/routers/overview.py api/tests/test_workspace_status_u15.py
```

Observed output (exit codes `pytest=0`, `ruff=0`):
```text
.........................                                                [100%]
25 passed, 2 warnings in 4.82s
All checks passed!
```
*(Warnings are pre-existing upstream deprecations in `fastapi/telemetry/_api.py:10` and `fastapi/testclient.py:1`.)*

Regression check (`api/tests/test_api.py`):
```powershell
$env:PYTHONPATH = ".;api"; api\.venv\Scripts\python.exe -m pytest api\tests\test_api.py -q
```
Observed output (exit code `0`):
```text
.......                                                                  [100%]
7 passed, 2 warnings in 2.90s
```

### 5.2 Go Sink Parity & Package Tests (`go test` + `go vet`)

```powershell
Push-Location gateway; go test -v -count=1 -run "TestLiteVsKafkaSinkParity" ./internal/sink/...; go test -count=1 ./internal/sink/...; go vet ./internal/sink/...; Pop-Location
```

Observed output (exit codes `parity=0`, `all=0`, `vet=0`):
```text
=== RUN   TestLiteVsKafkaSinkParity
=== RUN   TestLiteVsKafkaSinkParity/canonical_fixtures_produce_identical_writer_rows_and_preserve_additive_fields
=== RUN   TestLiteVsKafkaSinkParity/duplicate_idempotency_key_behaves_identically_in_both_sinks
=== RUN   TestLiteVsKafkaSinkParity/nil_envelope_and_unsupported_payload_return_matching_errors
=== RUN   TestLiteVsKafkaSinkParity/tenant_mismatch_is_rejected_before_either_sink
--- PASS: TestLiteVsKafkaSinkParity (0.00s)
    --- PASS: TestLiteVsKafkaSinkParity/canonical_fixtures_produce_identical_writer_rows_and_preserve_additive_fields (0.00s)
    --- PASS: TestLiteVsKafkaSinkParity/duplicate_idempotency_key_behaves_identically_in_both_sinks (0.00s)
    --- PASS: TestLiteVsKafkaSinkParity/nil_envelope_and_unsupported_payload_return_matching_errors (0.00s)
    --- PASS: TestLiteVsKafkaSinkParity/tenant_mismatch_is_rejected_before_either_sink (0.00s)
PASS
ok  	github.com/abhimanyu840/Zenvora/gateway/internal/sink	0.205s
ok  	github.com/abhimanyu840/Zenvora/gateway/internal/sink	0.243s
```

### 5.3 Checks Not Run in `54-04`
- No live ClickHouse, Kafka, PostgreSQL, or Valkey container probes (`INTEGRATION_TESTED` / `REAL_SYSTEM_TESTED`).
- No `go test -race` run on Windows (standard `go test -count=1` executed).
- No sustained load/throughput benchmarks (`LOAD_TESTED`).
- No human security review sign-off (`SECURITY_REVIEWED`).
- No production validation (`PRODUCTION_VALIDATED`).
