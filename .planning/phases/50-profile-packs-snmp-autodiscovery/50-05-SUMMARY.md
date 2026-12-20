---
phase: 50-profile-packs-snmp-autodiscovery
plan: 05
subsystem: collectors-autodiscovery
tags: [autodiscovery, ssrf, sitebuf, snmptrap, syslog, consistent-hash, feature-flags]
status: complete
key-files:
  created:
    - collectors/internal/autodiscovery/policy.go
    - collectors/internal/autodiscovery/engine.go
    - collectors/internal/autodiscovery/engine_test.go
  modified:
    - collectors/cmd/collectors/main.go
---

# Phase 50 Plan 05: Site-Collector Auto-Discovery & Main Wiring Summary

Implemented the bounded, SSRF-guarded Site-Collector Auto-Discovery engine (`autodiscovery-policy.v1`) and wired all Phase 50 runtime capabilities into `collectors/cmd/collectors/main.go` behind safe-default feature flags.

## What Was Built

1. **Auto-Discovery Policy & CIDR Expansion (`collectors/internal/autodiscovery/policy.go`)** `[HUMAN REVIEW]`
   - Mirrors `contracts/v1/autodiscovery-policy.v1.schema.json`.
   - `Policy.Validate()` fails closed if `ssrf_guard` disables `dns_pinning`, `block_loopback`, `block_link_local`, or `block_multicast`, enables `allow_redirects`, disables `require_signed_pack`, sets `provenance_kind != "observed"`, sets `default_state == "active"` without `auto_enroll_enabled`, exceeds `max_targets_per_run <= 4096` / `max_concurrency <= 64` / `max_requests_per_second <= 200`, or uses path traversal in `secret_ref`.
   - `ExpandAllowlistedTargets()` expands `allowlisted_cidrs`, subtracts `denied_cidrs`, and unconditionally excludes `169.254.0.0/16` (cloud metadata), `127.0.0.0/8` (loopback), `224.0.0.0/4` (multicast), and `0.0.0.0/8` (unspecified), stopping at `maxTargets`.

2. **SSRF-Guarded Auto-Discovery Engine (`collectors/internal/autodiscovery/engine.go`, `engine_test.go`)** `[HUMAN REVIEW]`
   - Reuses `restapi.NewSSRFClient` and overrides `client.CheckRedirect` to return `restapi.ErrSSRFBlocked` unconditionally.
   - Enforces `ratelimit.TargetLimiter`, bounded worker pool (`max_concurrency`), `max_run_seconds` timeout, Vault `CredentialProvider` `secret_ref` lookup, and `universalpack.MatchDevice` on signed packs only.
   - Defaults discovered entities to `discovered_staged` unless `auto_enroll_enabled == true` (capped by `auto_enroll_max_per_run`) and emits `ObservedEdge` hints with `provenance_kind: "observed"`.

3. **Safe-Default Feature Flag Wiring (`collectors/cmd/collectors/main.go`)**
   - `SHARD_MODE` (default `modulo`; supports `consistent_hash` with `SHARD_PEERS` and `SHARD_SELF_ID`).
   - `SITEBUF_DIR` (optional disk buffer `64 MiB` / `4 MiB` for failed `IngestBatch` envelopes, flushed on poll tick).
   - `SNMP_TRAP_ENABLED` (default `false`), `SYSLOG_ENABLED` (default `false`), `AUTODISCOVERY_ENABLED` (default `false`, fail-closed `AUTODISCOVERY_POLICY_JSON` validation).

## Verification

- `Push-Location collectors; go test -v ./internal/autodiscovery/...; Pop-Location` — 4/4 tests passed (`TestExpandAllowlistedTargets_AlwaysBlocksMetadataAndLoopback`, `TestPolicyValidate_FailsClosedOnSSRFGuardDisabled`, `TestExpandAllowlistedTargets_RespectsMaxTargetsCap`, `TestEngineRun_PackMatchingAndStagedVsAutoEnroll`).
- `Push-Location collectors; go build ./cmd/collectors/...; Pop-Location` — exited with code 0.

## Deviations from Plan

None - plan executed as specified (git commits skipped per caller instruction).

## Self-Check: PASSED
