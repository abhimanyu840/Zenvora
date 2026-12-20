---
phase: 45-storage-module-s2
plan: "02"
subsystem: collectors/storagerules
tags: [go, storagerules, oneview-parity, health-rules, st-17]
requires:
  - phase: 43-storage-module-s0
    provides: storage/rules/path-and-capacity.v1.yaml, docs/storage-capacity-and-units.md
provides:
  - Deterministic Go storage health rule evaluator (`storagerules`) implementing all 12 rules plus `exclude.hitachi.default_empty_host_group_0`
affects: [collectors/internal/storageengine, alerts, problems]
tech-stack:
  added: []
  patterns: [zero-dependency stdlib-only evaluator, bounded evidence maps, Hitachi -1 unlimited sentinel guard]
key-files:
  created:
    - collectors/internal/storagerules/evaluator.go
    - collectors/internal/storagerules/evaluator_test.go
  modified: []
key-decisions:
  - "No new Go dependencies added; collectors/go.mod left untouched."
  - "collection.stale uses strict > (seconds_since_last_success > poll_interval_sec * 3) matching storage/rules/path-and-capacity.v1.yaml:197."
  - "pool.oversubscribed skips evaluation whenever IsUnlimited || SubscribedRate < 0, matching docs/storage-capacity-and-units.md:88-94."
status: complete
---

# Phase 45 Plan 02: Storage Health Rule Evaluator (ST-17) Summary

Implemented the zero-dependency Go `storagerules` package in `collectors/internal/storagerules/` evaluating all 12 rules from `storage/rules/path-and-capacity.v1.yaml` plus `exclude.hitachi.default_empty_host_group_0`, emitting `Finding` records with bounded `Evidence` maps.

## Files Created / Modified

- Created `collectors/internal/storagerules/evaluator.go`
  - `Finding`, `InitiatorSnapshot`, `AccessGroupSnapshot`, `PoolSnapshot`, `ArraySnapshot`, `SourceSnapshot` (`evaluator.go:40-108`)
  - `EvaluateAccessGroup` (`evaluator.go:112-249`): `path.down`, `path.single`, `path.reduced`, `initiator.logged_out`, `access.masked` (with `isHitachiDefaultEmptyHostGroup0` at `evaluator.go:253-257`), `access.no_initiator`
  - `EvaluatePool` (`evaluator.go:261-363`): `pool.used_high` (zero-capacity safe, `>= 0.80` warning, `>= 0.90` critical), `pool.oversubscribed` (skipped when `IsUnlimited || SubscribedRate < 0`), `pool.full_soon` (`<= 30` days)
  - `EvaluateArray` (`evaluator.go:366-388`) and `EvaluateSource` (`evaluator.go:392-449`): `array.unreachable` (`>= 3` polls), `credential.error`, `collection.stale` (strict `> 3x` poll interval)
- Created `collectors/internal/storagerules/evaluator_test.go`
  - Unit tests covering all 12 rules, Hitachi default empty host group 0 suppression vs non-empty group 0 firing, `0.79`/`0.80`/`0.90`/zero-capacity pool boundaries, `IsUnlimited` and `-1` sentinel suppression, and strict `> 3x` stale boundary.
- `collectors/go.mod`: unmodified.
- Git commits: none created (per caller instruction).

## Verification Output

Command run on Windows PowerShell 5.1:

```powershell
go -C collectors test -v ./internal/storagerules/...; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; go -C collectors vet ./internal/storagerules/...
```

Verbatim output:

```text
=== RUN   TestEvaluateAccessGroup_PathRules
=== RUN   TestEvaluateAccessGroup_PathRules/healthy_2/2_emits_no_path_findings
=== RUN   TestEvaluateAccessGroup_PathRules/path.single_1/2_triggers_path.single_and_path.reduced
=== RUN   TestEvaluateAccessGroup_PathRules/path.reduced_2/3_triggers_path.reduced_only
=== RUN   TestEvaluateAccessGroup_PathRules/path.down_0/2_with_initiators_triggers_critical_path.down
--- PASS: TestEvaluateAccessGroup_PathRules (0.00s)
    --- PASS: TestEvaluateAccessGroup_PathRules/healthy_2/2_emits_no_path_findings (0.00s)
    --- PASS: TestEvaluateAccessGroup_PathRules/path.single_1/2_triggers_path.single_and_path.reduced (0.00s)
    --- PASS: TestEvaluateAccessGroup_PathRules/path.reduced_2/3_triggers_path.reduced_only (0.00s)
    --- PASS: TestEvaluateAccessGroup_PathRules/path.down_0/2_with_initiators_triggers_critical_path.down (0.00s)
=== RUN   TestEvaluateAccessGroup_AccessAndExclusions
=== RUN   TestEvaluateAccessGroup_AccessAndExclusions/non-default_empty_group_fires_access.masked_and_access.no_initiator
=== RUN   TestEvaluateAccessGroup_AccessAndExclusions/Hitachi_default_empty_host_group_0_suppresses_access.masked
=== RUN   TestEvaluateAccessGroup_AccessAndExclusions/Hitachi_group_0_with_initiators_and_0_LUNs_fires_access.masked
--- PASS: TestEvaluateAccessGroup_AccessAndExclusions (0.00s)
    --- PASS: TestEvaluateAccessGroup_AccessAndExclusions/non-default_empty_group_fires_access.masked_and_access.no_initiator (0.00s)
    --- PASS: TestEvaluateAccessGroup_AccessAndExclusions/Hitachi_default_empty_host_group_0_suppresses_access.masked (0.00s)
    --- PASS: TestEvaluateAccessGroup_AccessAndExclusions/Hitachi_group_0_with_initiators_and_0_LUNs_fires_access.masked (0.00s)
=== RUN   TestEvaluateAccessGroup_InitiatorLoggedOut
--- PASS: TestEvaluateAccessGroup_InitiatorLoggedOut (0.00s)
=== RUN   TestEvaluatePool_UsedHigh
=== RUN   TestEvaluatePool_UsedHigh/0.79_below_threshold
=== RUN   TestEvaluatePool_UsedHigh/0.80_warning
=== RUN   TestEvaluatePool_UsedHigh/0.90_critical
=== RUN   TestEvaluatePool_UsedHigh/zero_capacity_safe
--- PASS: TestEvaluatePool_UsedHigh (0.00s)
    --- PASS: TestEvaluatePool_UsedHigh/0.79_below_threshold (0.00s)
    --- PASS: TestEvaluatePool_UsedHigh/0.80_warning (0.00s)
    --- PASS: TestEvaluatePool_UsedHigh/0.90_critical (0.00s)
    --- PASS: TestEvaluatePool_UsedHigh/zero_capacity_safe (0.00s)
=== RUN   TestEvaluatePool_Oversubscribed
=== RUN   TestEvaluatePool_Oversubscribed/fires_when_subscribed_ratio_>=_subscription_limit
=== RUN   TestEvaluatePool_Oversubscribed/suppressed_when_IsUnlimited_is_true
=== RUN   TestEvaluatePool_Oversubscribed/suppressed_when_SubscribedRate_is_-1_sentinel
--- PASS: TestEvaluatePool_Oversubscribed (0.00s)
    --- PASS: TestEvaluatePool_Oversubscribed/fires_when_subscribed_ratio_>=_subscription_limit (0.00s)
    --- PASS: TestEvaluatePool_Oversubscribed/suppressed_when_IsUnlimited_is_true (0.00s)
    --- PASS: TestEvaluatePool_Oversubscribed/suppressed_when_SubscribedRate_is_-1_sentinel (0.00s)
=== RUN   TestEvaluatePool_FullSoon
--- PASS: TestEvaluatePool_FullSoon (0.00s)
=== RUN   TestEvaluateSource_OperationalRules
=== RUN   TestEvaluateSource_OperationalRules/array.unreachable_credential.error_and_strict_>3x_collection.stale
=== RUN   TestEvaluateSource_OperationalRules/exact_3x_poll_interval_is_NOT_stale
--- PASS: TestEvaluateSource_OperationalRules (0.00s)
    --- PASS: TestEvaluateSource_OperationalRules/array.unreachable_credential.error_and_strict_>3x_collection.stale (0.00s)
    --- PASS: TestEvaluateSource_OperationalRules/exact_3x_poll_interval_is_NOT_stale (0.00s)
PASS
ok  	github.com/abhimanyu840/HummingBird/collectors/internal/storagerules	0.649s
```

`go -C collectors vet ./internal/storagerules/...` exited with code 0 (no warnings).

## Deviations / Gaps

None. All 12 rules and the Hitachi default empty host group 0 exclusion are implemented and unit-tested.

## Self-Check: PASSED

- `collectors/internal/storagerules/evaluator.go` exists on disk.
- `collectors/internal/storagerules/evaluator_test.go` exists on disk.
- `go -C collectors test -v ./internal/storagerules/...` passed (`ok ... 0.649s`).
- `go -C collectors vet ./internal/storagerules/...` passed (exit 0).
