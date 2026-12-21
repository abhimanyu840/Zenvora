---
phase: 54-handoff-envelope-lite-spool-vertical-slice
plan: 04
subsystem: api,gateway,docs
tags: [python, fastapi, go, deployment-profile, lite-mode, parity, workspace-status]
status: complete
dependency_graph:
  requires: [54-03]
  provides: [deployment-profile-validation, workspace-status-capabilities, LiteVsKafkaSinkParity, lite-profile-validation-doc]
  affects: [api/app/config.py, api/app/services/health_probe.py, api/app/routers/overview.py, gateway/internal/sink]
tech-stack:
  added: []
  patterns:
    - Strict allowlist validation of ZENVORA_DEPLOYMENT_PROFILE ('lite', 'standard', 'distributed')
    - Static, sanitized capability flags and topology limits emitted from GET /api/v1/workspace-status
    - External Go test package (package sink_test) parity suite covering LiteSink, KafkaSink, ingest.NormalizeAndValidateEnvelope, and storage/writer.BatchWriter
key-files:
  created:
    - gateway/internal/sink/parity_test.go
    - docs/implementation/phase-49/lite-profile-validation.md
  modified:
    - api/app/config.py
    - api/app/services/health_probe.py
    - api/app/routers/overview.py
    - api/tests/test_workspace_status_u15.py
    - gateway/internal/sink/sink.go
decisions:
  - "D-54-04: No git commit/reset/stash/checkout executed; STATE.md and ROADMAP.md untouched."
  - "Zero new Python or Go dependencies added."
  - "D-54-03: Extended existing GET /api/v1/workspace-status response with optional/defaulted profile, capabilities, and topology_limits fields without adding a parallel endpoint or breaking existing assertions."
  - "Fixed LiteSink.Publish (gateway/internal/sink/sink.go:474-478) to reject nil/unsupported Envelope payloads with the exact same error string as KafkaSink.TopicForEnvelope (sink.go:127)."
  - "Documented max_active_series (50k/500k/2M) as conservative assumed defaults proportional to max_hosts (100/2500/10000) because no prior constant existed in the repository."
metrics:
  tasks: 2
  completed: "2026-12-20"
  go_mod_changes: 0
  python_dep_changes: 0
actuals:
  tasks: 2
  commits: 0
  note: "Per D-54-04, changes are left uncommitted on disk."
---

# Phase 54 Plan 04: Deployment Profile Capabilities & Lite vs Kafka Parity Summary

Added fail-fast `ZENVORA_DEPLOYMENT_PROFILE` validation (`lite`, `standard`, `distributed`) and sanitized capability/topology-limit reporting on `GET /api/v1/workspace-status`, fixed a missing payload-type validation bug in `LiteSink.Publish`, implemented the `TestLiteVsKafkaSinkParity` contract-parity suite, and published `docs/implementation/phase-49/lite-profile-validation.md`.

## Tasks Completed

### Task 1: Validated `deployment_profile` & `/api/v1/workspace-status` capability reporting
- Updated `api/app/config.py`:
  - Added `VALID_DEPLOYMENT_PROFILES = ("lite", "standard", "distributed")` (`config.py:10`).
  - Added `_parse_deployment_profile(raw: str | None) -> str` (`config.py:13-24`) accepting case-insensitive `lite`, `standard`, `distributed` (`None`/empty/whitespace defaults to `"standard"`) and raising `ValueError` on any other value (`T-54-11`).
  - Added `profile_capabilities(profile: str) -> dict[str, Any]` (`config.py:27-80`) returning fresh dicts with static `capabilities` (`kafka_streaming`, `local_wal_spool`, `flows_ingest`, `multi_node_ha`, `ai_enabled`) and `topology_limits` (`max_hosts`, `max_metrics_per_sec`, `max_active_series`):
    - `lite`: `100` hosts, `10_000` mps, `50_000` active series (assumed default); `kafka_streaming=False`, `local_wal_spool=True`, `flows_ingest=False`, `multi_node_ha=False`, `ai_enabled=True`.
    - `standard`: `2_500` hosts, `100_000` mps, `500_000` active series (assumed default); `kafka_streaming=True`, `local_wal_spool=False`, `flows_ingest=True`, `multi_node_ha=False`, `ai_enabled=True`.
    - `distributed`: `10_000` hosts, `500_000` mps, `2_000_000` active series (assumed default); `kafka_streaming=True`, `local_wal_spool=False`, `flows_ingest=True`, `multi_node_ha=True`, `ai_enabled=True`.
  - Added `deployment_profile: str = "standard"` to `Settings` (`config.py:133`) and wired it in `Settings.from_env()` (`config.py:192-194`).
- Updated `api/app/services/health_probe.py`:
  - Included `"profile": settings.deployment_profile` in `probe_system_health` (`health_probe.py:83`).
  - Extended `sanitize_workspace_status(..., *, version="0.1.0", profile=None)` (`health_probe.py:110-186`) to emit validated `profile`, `capabilities`, and `topology_limits` while preserving `overall_status`, `checked_at`, `version`, and `components` with zero DSNs/hostnames/secrets (`T-54-10`).
- Updated `api/app/routers/overview.py`:
  - Extended `WorkspaceStatusResponse` (`overview.py:404-411`) with defaulted `profile: str = "standard"`, `capabilities: dict[str, bool]`, and `topology_limits: dict[str, int]`.
  - Passed `profile=settings.deployment_profile` into `sanitize_workspace_status` (`overview.py:429-431`).
- Extended `api/tests/test_workspace_status_u15.py`:
  - Added tests for `_parse_deployment_profile` valid/invalid inputs, `Settings.from_env()` validation, `profile_capabilities` freshness & invalid rejection, and `/api/v1/workspace-status` capability reporting across `lite`, `standard`, and `distributed`.

### Task 2: `LiteSink` vs `KafkaSink` contract-parity suite & validation report
- Created `gateway/internal/sink/parity_test.go` (`package sink_test`):
  - `TestLiteVsKafkaSinkParity/canonical_fixtures_produce_identical_writer_rows_and_preserve_additive_fields`: runs metrics (gauge + counter), logs, events, and heartbeat fixtures carrying additive canonical fields `5..9` and `16..17` through both `LiteSink` and `KafkaSink.TopicForEnvelope` + `proto.Marshal`/`proto.Unmarshal` + `writer.BatchWriter`, asserting identical `CanonicalMeta`, `SeriesRow` (with non-zero `UpdatedAt` normalized), `SampleRow`, `LogRow`, and `EventRow` slices.
  - `TestLiteVsKafkaSinkParity/duplicate_idempotency_key_behaves_identically_in_both_sinks`: verifies 2x delivery of identical `idempotency_key` yields `2` `SeriesRow`s and `4` `SampleRow`s identically in both sinks (sink-level idempotency dropping is not yet implemented in either path).
  - `TestLiteVsKafkaSinkParity/nil_envelope_and_unsupported_payload_return_matching_errors`: asserts exact matching error strings for `nil` envelopes and empty/unsupported payloads.
  - `TestLiteVsKafkaSinkParity/tenant_mismatch_is_rejected_before_either_sink`: asserts `ingest.NormalizeAndValidateEnvelope` rejects mismatched `tenant_id` with `codes.PermissionDenied` (`TENANT_MISMATCH`) for both `strict=false` and `strict=true`.
- Created `docs/implementation/phase-49/lite-profile-validation.md` recording the profile capability matrix, parity matrix using only the 9 canonical evidence labels and 6 status labels (`D-54-05`), exact commands, observed outputs, and unrun live-stack checks.

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 1 - Bug] Fixed missing payload-type validation in `LiteSink.Publish`**
- **Found during:** Task 2 (`TestLiteVsKafkaSinkParity`)
- **Issue:** `LiteSink.Publish` (`gateway/internal/sink/sink.go:465-493`) forwarded envelopes with `Payload: nil` directly to `writer.BatchWriter.WriteEnvelopes`, which silently returned `(0, nil)`, whereas `KafkaSink.TopicForEnvelope` (`sink.go:127`) returned `fmt.Errorf("unsupported envelope payload type %T", env.Payload)`.
- **Fix:** Added a 5-line payload-type `switch` in `LiteSink.Publish` (`gateway/internal/sink/sink.go:474-478`) after the closed-spool check returning the exact same error format as `KafkaSink.TopicForEnvelope`.
- **Files modified:** `gateway/internal/sink/sink.go`
- **Commit:** Uncommitted per `D-54-04`.

## Verification Results

### Python (`pytest` + `ruff`)
Command:
```powershell
$env:PYTHONPATH = ".;api"; api\.venv\Scripts\python.exe -m pytest api\tests\test_workspace_status_u15.py -q
api\.venv\Scripts\ruff.exe check api/app/config.py api/app/services/health_probe.py api/app/routers/overview.py api/tests/test_workspace_status_u15.py
```
Observed output (`pytest=0`, `ruff=0`):
```text
.........................                                                [100%]
25 passed, 2 warnings in 4.82s
All checks passed!
```

Regression check (`api/tests/test_api.py`):
```powershell
$env:PYTHONPATH = ".;api"; api\.venv\Scripts\python.exe -m pytest api\tests\test_api.py -q
```
Observed output (`exit=0`):
```text
.......                                                                  [100%]
7 passed, 2 warnings in 2.90s
```

### Go (`go test` + `go vet`)
Command:
```powershell
Push-Location gateway; go test -v -count=1 -run "TestLiteVsKafkaSinkParity" ./internal/sink/...; go test -count=1 ./internal/sink/...; go vet ./internal/sink/...; Pop-Location
```
Observed output (`parity=0`, `all=0`, `vet=0`):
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

## Known Gaps & Unrun Checks (`D-54-05`)

- Duplicate `idempotency_key` handling is `PARTIAL` (`UNIT_TESTED`, `CONTRACT_TESTED`): both sinks behave identically, but neither drops duplicate sample/log/event rows by `idempotency_key` yet (only `metrics_series` metadata is deduplicated by `series_id`).
- Live ClickHouse/Kafka/PostgreSQL/Valkey integration (`INTEGRATION_TESTED` / `REAL_SYSTEM_TESTED`) was not run in `54-04`.
- Load/throughput validation (`LOAD_TESTED`), human security review (`SECURITY_REVIEWED`), and production validation (`PRODUCTION_VALIDATED`) were not run in `54-04`.

## Self-Check: PASSED

- `api/app/config.py`, `api/app/services/health_probe.py`, `api/app/routers/overview.py`, `api/tests/test_workspace_status_u15.py`: modified and verified (`25 passed`, `ruff` clean).
- `gateway/internal/sink/sink.go`: modified (`LiteSink.Publish` payload guard) and verified (`go test -count=1 ./internal/sink/...` and `go vet ./internal/sink/...` passed).
- `gateway/internal/sink/parity_test.go`: created and verified (`TestLiteVsKafkaSinkParity` 4/4 subtests passed uncached).
- `docs/implementation/phase-49/lite-profile-validation.md`: created with canonical evidence labels and exact command outputs.
- No git mutations (`commit`/`reset`/`stash`/`checkout`), no `STATE.md`/`ROADMAP.md` edits, zero new dependencies.
