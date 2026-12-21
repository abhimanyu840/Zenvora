---
phase: 54-handoff-envelope-lite-spool-vertical-slice
plan: 02
subsystem: ingest
tags: [protobuf, buf, envelope, n-2-compat, dlq, quarantine, replay, multi-tenancy]
requires: []
provides:
  - "Regenerated proto/gen/go/zenvora/ingest/v1/ingest.pb.go exposing additive Envelope fields 5..9 and 16..17"
  - "N-2 dual-accept envelope adapter wired to all 7 additive getters with strict fail-closed TENANT_MISMATCH"
  - "Bounded on-disk QuarantineStore with FIFO eviction, secret redaction, atomic IngestCounters, and audited dry-run-first ReplayQuarantine"
affects:
  - "gateway/internal/ingest"
  - "proto/gen/go/zenvora/ingest/v1"
tech-stack:
  added: []
  patterns:
    - "Containerized buf generate via Podman (docker.io/bufbuild/buf) with pinned remote plugins v1.36.11 / v1.5.1"
    - "Atomic .tmp-* write + Chmod(0o600) + Sync + Rename matching collectors/internal/sitebuf/buffer.go:338-368"
    - "Fail-closed tenant_id derivation and defense-in-depth on-disk tenant verification during DLQ list/replay"
key-files:
  created:
    - gateway/internal/ingest/dlq.go
    - gateway/internal/ingest/dlq_test.go
    - proto/gen/go/zenvora/ingest/v1/flows.pb.go
  modified:
    - proto/gen/go/zenvora/ingest/v1/ingest.pb.go
    - proto/gen/go/zenvora/ingest/v1/events.pb.go
    - proto/gen/go/zenvora/ingest/v1/logs.pb.go
    - proto/gen/go/zenvora/ingest/v1/metrics.pb.go
    - gateway/internal/ingest/envelope_adapter.go
    - gateway/internal/ingest/envelope_adapter_test.go
decisions:
  - "Started stopped podman-machine-default via podman machine start to run containerized buf generate."
  - "Kept buf-regenerated events.pb.go, logs.pb.go, metrics.pb.go (rawDesc reformatted and stale HIX prefix fixed to ZIX); internal/sink tests passed without nil-map panic."
  - "Kept ReplayOptions{DryRun bool, TenantID string, Limit int, Actor string} matching plan spec and added DefaultReplayOptions(tenantID, actor) returning DryRun: true; flagged Go zero-value bool nuance under [HUMAN REVIEW]."
metrics:
  tasks: 2
  commits: 0
  completed: "2026-12-20"
status: complete
actuals:
  tasks: 2
  commits: 0
  note: "Commits intentionally omitted per D-54-04 (no git commit/reset/stash/checkout)."
---

# Phase 54 Plan 02: Canonical Envelope Proto Sync & Bounded DLQ Summary

Regenerated `proto/gen/go/zenvora/ingest/v1/ingest.pb.go` via containerized `buf generate` to expose all 7 additive `Envelope` fields (`5..9`, `16..17`), wired all 7 getters in `gateway/internal/ingest/envelope_adapter.go` with N-2 backward compatibility and fail-closed `TENANT_MISMATCH`, and implemented a zero-dependency bounded on-disk DLQ/quarantine store with secret redaction, atomic counters, and audited dry-run-first replay in `gateway/internal/ingest/dlq.go`.

## Constraints Honored

- Per `D-54-04`: zero `git commit`, `git reset`, `git stash`, or `git checkout` commands executed; `STATE.md` and `ROADMAP.md` left untouched.
- Zero new `go.mod` dependencies (`gateway/go.mod` unchanged).

## Task 1: Sync `ingest.pb.go` via containerized `buf generate` & wire `envelope_adapter.go`

- **Podman note:** `podman run` initially failed with `dial tcp 127.0.0.1:52521: connectex: No connection could be made because the target machine actively refused it.` (`podman machine list --format` showed `running=false`). Ran `podman machine start podman-machine-default` (exit 0), then ran:
  `podman run --rm -v "c:/Users/abhim/code_playground/Zenvora/proto:/workspace" -w /workspace docker.io/bufbuild/buf generate` (exit 0).
- **Pre- vs post-generation SHA-256 hashes (`proto/gen/go/zenvora/ingest/v1/*.pb.go`):**
  - `events.pb.go`: `B4D434F17FE5D2601BB574747E0536505BDC415CC3FC59A0B51542836C8A7C5D` -> `E72855E2D8270F95D2B064082056864B3A0A9CD5C63723B1EFC2AA47B1BBDA53` (`+31/-1` lines: multi-line `rawDesc` formatting, `HIX` -> `ZIX` at line 260)
  - `ingest.pb.go`: `A4CB309AAFAC04537686CB9344C132271A7DD5A06773DB57F79A24F2EE31A88C` -> `507F0A16FEA8300F954016BBD7B0B6D3248B17F56E207F9AEBA6AD414AB50035` (`+148/-?`, total 4 files `205 insertions(+), 24 deletions(-)`)
  - `ingest_grpc.pb.go`: `93A97F1C8A5903C3BD2ECFA7077EC9996CEB3A5B17A6805161BA7EBCC7AEC3B8` -> `007E95E19922D5B9A6C44FD04E577906FFF48DD62ACDAC6F883E10EB1EB2C59C` (LF normalized; 0 semantic lines changed in `git diff --stat`)
  - `logs.pb.go`: `055A0F0B09C21EC0C2ED23FB611BC455E5CC11D0998F6974F7190094FA0FEA7A` -> `E0E62B12F47F472E2F4FE29AB68F286F5AD038A866EF5D75D60D53A09D3C3CA0` (`rawDesc` formatting, `HIX` -> `ZIX` at line 232)
  - `metrics.pb.go`: `683590535E42FA431D5FBFED479101F1A32AEECDA3A27676A7D10C609282EBA8` -> `812E1F9E52A38096FA875E4A5D8AB600E490F3FD6B6B1E0FF261C8AE3BD2B253` (`rawDesc` formatting, `HIX` -> `ZIX` at line 234)
  - `flows.pb.go`: newly generated untracked file (`456038FD06A5E34CBA435D603BCCFED2BF82317EF6E5761C659FE0B31C0108CC`) from existing `proto/zenvora/ingest/v1/flows.proto`.
- **Additive `Envelope` getters verified in `proto/gen/go/zenvora/ingest/v1/ingest.pb.go`:**
  - `GetSourceId()` line 110
  - `GetSourceInstanceId()` line 117
  - `GetCollectionMethod()` line 124
  - `GetObservedAt()` line 131
  - `GetCollectedAt()` line 138
  - `GetIdempotencyKey()` line 188
  - `GetMappingProfileVersion()` line 195
- **`gateway/internal/ingest/envelope_adapter.go`:** removed `// TODO(buf-gen)` stub and stale doc caveat; wired all 7 getters using `strings.TrimSpace` for strings and `.AsTime().UTC()` for non-nil `ObservedAt`/`CollectedAt`. `StrictModeFromEnv()` still defaults to `false` (lines 48-58).
- **`gateway/internal/ingest/envelope_adapter_test.go`:** added 3 tests (`TestNormalizeAndValidateEnvelope_PopulatedV2Fields`, `TestNormalizeAndValidateEnvelope_V2TenantMismatchRejected`, `TestEnvelopeAdapter_V2WhitespaceOnlyFieldsFallBackOrReject`) covering populated v2 fields (`strict=false` and `strict=true`), v2 tenant mismatch fail-closed, and whitespace-only field fallback/rejection.

## Task 2: Bounded DLQ / Quarantine Store & Audited Replay

- **Created `gateway/internal/ingest/dlq.go` (777 lines):**
  - `IngestCounters` (atomic `uint64`: `Accepted`, `Rejected`, `Duplicated`, `Delayed`, `Retried`, `Quarantined`, `Replayed`) + `Snapshot() IngestCountersSnapshot` (nil-receiver safe).
  - `QuarantineConfig` (`Dir`, `MaxBytes` default `16 << 20`, `MaxRecords` default `10_000`, `MaxPayloadBytes` default `64 << 10`, optional `Counters`, optional `OnAudit`).
  - `QuarantineRecord` (`ID`, `TenantID`, `SourceID`, `Reason`, `ErrorCode`, `QuarantinedAt`, `RedactedPayload`, `Truncated`).
  - `RedactPayload`, `isSensitiveKey`, `scrubInlineSecrets`: recursively redacts JSON keys containing `authorization`, `token`, `password`, or `secret` (case-insensitive) across nested maps/arrays; scrubs inline `Bearer`/`Basic` credentials and key-value secrets in strings and malformed non-JSON payloads and `Reason`; truncates on UTF-8 rune boundaries to `MaxPayloadBytes`.
  - `QuarantineStore`: mutex-protected atomic `.tmp-*` -> `<seq>.dlq.json` persistence (`0o750` dir, `0o600` file via `tmp.Chmod(0o600)`), stale `.tmp-*` cleanup on open, FIFO eviction on `MaxRecords` and `MaxBytes`, rejects single records exceeding `MaxBytes` (`ErrQuarantineRecordTooLarge`), strict digits-only ID validation (`isValidDLQID`), and tenant-scoped `List`/`Delete`.
  - `ReplayOptions`, `DefaultReplayOptions(tenantID, actor)` (`DryRun: true`), `ReplayAuditEvent`, `ReplayReport`, `ReplayQuarantine(ctx, store, opts, replayFn)`.
- **Created `gateway/internal/ingest/dlq_test.go` (372 lines):**
  - `TestIngestCounters_AtomicSnapshot`
  - `TestQuarantineStore_SecretRedaction` (nested JSON, arrays, `Basic`/`Bearer`, malformed non-JSON, `Reason` scrub, on-disk check)
  - `TestQuarantineStore_BoundedCapsAndEviction` (`MaxRecordsFIFO`, `MaxBytesFIFOAndOversizeReject`, `PayloadTruncation`)
  - `TestReplayQuarantine_DryRunAndLiveWithAuditAndTenantIsolation` (dry-run non-destructive, tampered on-disk `tenant_id` skip, cross-tenant non-interference, audit callback, empty tenant/actor fail-closed)
  - `TestReplayQuarantine_FailureLeavesRecordAndLimitRespected`

## `[HUMAN REVIEW]` Pointers (Required Before Merge)

| Area | File:Lines | Review Focus |
|---|---|---|
| Authoritative `tenant_id` derivation (`ADR-008`, `T-54-03`) | `gateway/internal/ingest/envelope_adapter.go:91-100` | Verify `authTenantID` is non-empty (`codes.Unauthenticated`), `env.GetTenantId() != authTenantID` returns `codes.PermissionDenied` (`TENANT_MISMATCH`) regardless of `strict`, and returned `CanonicalMeta.TenantID` is exclusively `authTenantID` (lines 167-177). |
| Additive getter wiring & N-2 fallback | `gateway/internal/ingest/envelope_adapter.go:102-116` | Confirm `strings.TrimSpace` + `.AsTime().UTC()` handling and `StrictModeFromEnv()` defaulting to `false` (lines 48-58). |
| Secret redaction (`T-54-04`) | `gateway/internal/ingest/dlq.go:54-57,615-699` | Review `sensitiveKeyTerms`, `bearerBasicRe`, and `kvSecretRe` for completeness (e.g., consider whether additional terms like `api_key`/`cookie`/`set-cookie` should be added) and verify malformed payloads cannot leak credentials before truncation. |
| Bounded disk caps (`T-54-05`) | `gateway/internal/ingest/dlq.go:247-325` | Verify `MaxBytes` (`16 MiB`), `MaxRecords` (`10,000`), `MaxPayloadBytes` (`64 KiB`), FIFO eviction, and `0o750`/`0o600` file permissions (lines 174, 735-777 — note `writeDLQFileAtomic` Chmod). |
| DLQ tenant isolation & replay RBAC (`T-54-06`) | `gateway/internal/ingest/dlq.go:327-402,432-567` | **Important review item:** (1) `ReplayOptions.DryRun` is a Go `bool` whose zero value is `false`; callers constructing `ReplayOptions{TenantID: "t1", Actor: "ops"}` without `DefaultReplayOptions()` would trigger live replay. Confirm whether to keep `DefaultReplayOptions()` convention or invert to `Execute bool` for zero-value safety. (2) Verify `opts.TenantID` and `opts.Actor` fail closed when blank, `readEntryForTenant` checks both `rec.TenantID == tenantID` and `rec.ID == entry.id`, and RBAC authorization is enforced by whichever HTTP/CLI caller invokes `ReplayQuarantine`. (3) Audit events are emitted via `ReplayReport.AuditEvent` and optional `QuarantineConfig.OnAudit`; confirm durable audit-log wiring when exposed via API. |

## Verification Output

Ran in Windows PowerShell 5.1:

```text
ingest.pb.go additive getter matches: 7
TODO(buf-gen) count: 0
=== RUN   TestIngestCounters_AtomicSnapshot
--- PASS: TestIngestCounters_AtomicSnapshot (0.00s)
=== RUN   TestQuarantineStore_SecretRedaction
--- PASS: TestQuarantineStore_SecretRedaction (0.01s)
=== RUN   TestQuarantineStore_BoundedCapsAndEviction
=== RUN   TestQuarantineStore_BoundedCapsAndEviction/MaxRecordsFIFO
=== RUN   TestQuarantineStore_BoundedCapsAndEviction/MaxBytesFIFOAndOversizeReject
=== RUN   TestQuarantineStore_BoundedCapsAndEviction/PayloadTruncation
--- PASS: TestQuarantineStore_BoundedCapsAndEviction (0.05s)
    --- PASS: TestQuarantineStore_BoundedCapsAndEviction/MaxRecordsFIFO (0.04s)
    --- PASS: TestQuarantineStore_BoundedCapsAndEviction/MaxBytesFIFOAndOversizeReject (0.01s)
    --- PASS: TestQuarantineStore_BoundedCapsAndEviction/PayloadTruncation (0.00s)
=== RUN   TestReplayQuarantine_DryRunAndLiveWithAuditAndTenantIsolation
--- PASS: TestReplayQuarantine_DryRunAndLiveWithAuditAndTenantIsolation (0.04s)
=== RUN   TestReplayQuarantine_FailureLeavesRecordAndLimitRespected
--- PASS: TestReplayQuarantine_FailureLeavesRecordAndLimitRespected (0.01s)
=== RUN   TestNormalizeAndValidateEnvelope_LegacyCompatFallback
--- PASS: TestNormalizeAndValidateEnvelope_LegacyCompatFallback (0.00s)
=== RUN   TestNormalizeAndValidateEnvelope_TenantMismatchFailClosed
--- PASS: TestNormalizeAndValidateEnvelope_TenantMismatchFailClosed (0.00s)
=== RUN   TestNormalizeAndValidateEnvelope_StrictRejectsMissingFields
--- PASS: TestNormalizeAndValidateEnvelope_StrictRejectsMissingFields (0.00s)
=== RUN   TestNormalizeAndValidateEnvelope_EmptyAuthTenantRejected
--- PASS: TestNormalizeAndValidateEnvelope_EmptyAuthTenantRejected (0.00s)
=== RUN   TestDeterministicIdempotencyKey_StabilityAndDiscrimination
--- PASS: TestDeterministicIdempotencyKey_StabilityAndDiscrimination (0.00s)
=== RUN   TestStrictModeFromEnv_DefaultFalse
--- PASS: TestStrictModeFromEnv_DefaultFalse (0.00s)
=== RUN   TestNormalizeAndValidateEnvelope_PopulatedV2Fields
--- PASS: TestNormalizeAndValidateEnvelope_PopulatedV2Fields (0.00s)
=== RUN   TestNormalizeAndValidateEnvelope_V2TenantMismatchRejected
--- PASS: TestNormalizeAndValidateEnvelope_V2TenantMismatchRejected (0.00s)
=== RUN   TestEnvelopeAdapter_V2WhitespaceOnlyFieldsFallBackOrReject
--- PASS: TestEnvelopeAdapter_V2WhitespaceOnlyFieldsFallBackOrReject (0.00s)
PASS
ok  	github.com/abhimanyu840/Zenvora/gateway/internal/ingest	0.316s
ok  	github.com/abhimanyu840/Zenvora/gateway/internal/sink	0.149s
ok  	github.com/abhimanyu840/Zenvora/gateway/internal/ingest	0.253s
exit codes: test-v=0 test-all=0 vet=0
```

## Deviations from Plan

1. **Podman machine startup:** `podman-machine-default` was stopped (`running=false`) despite prompt note; started it via `podman machine start podman-machine-default` before running `buf generate`.
2. **Additional generated file `flows.pb.go`:** `buf generate` also emitted `proto/gen/go/zenvora/ingest/v1/flows.pb.go` because `proto/zenvora/ingest/v1/flows.proto` exists in the `proto/` module. Left intact; confirm during human review whether to include or ignore it.
3. **No git commits:** Omitted per `D-54-04`.

## Known Stubs

None. `TODO(buf-gen)` count in `gateway/internal/ingest/envelope_adapter.go` is `0`; stub scan (`TODO`/`FIXME`/`unwrap`/`placeholder`) across `envelope_adapter.go` and `dlq.go` returned 0 hits.

## Self-Check: PASSED

- Verified `proto/gen/go/zenvora/ingest/v1/ingest.pb.go` contains all 7 additive getters.
- Verified `proto/gen/go/zenvora/ingest/v1/events.pb.go` passes `go test -count=1 ./internal/sink/...` (`0.149s`, exit `0`).
- Verified `gateway/internal/ingest/envelope_adapter.go` has 0 `TODO(buf-gen)` matches.
- Verified `gateway/internal/ingest/dlq.go` and `gateway/internal/ingest/dlq_test.go` exist and pass `go test` and `go vet` (exit `0`).
- Verified `gateway/go.mod` is unmodified.
- Pending: human review of `[HUMAN REVIEW]` pointers above before merge/commit.
