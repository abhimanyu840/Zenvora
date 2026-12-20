---
phase: 16-housekeeping-and-safety
plan: "01"
subsystem: infra
tags: [housekeeping, makefile, ci, github-actions, rls, pytest, rust, go]

requires:
  - phase: 15-agent-local-json-e2e
    provides: v2.2 Universal Telemetry Ingestion & Custom JSON implementation on disk
provides:
  - HK-01 human security sign-off on v2.2 security-sensitive files
  - Verified AGENTS.md, Makefile, scripts/test-all.{ps1,sh}, and .github/workflows/ci.yml
  - Verified 7 portable Linux E2E bash scripts (scripts/verify-*.sh) and docs/trademark-check.md
affects: [phase-17, ci, security-gates]

tech-stack:
  added: []
  patterns:
    - "Cross-platform test entry point (Makefile -> scripts/test-all.sh + scripts/test-all.ps1)"
    - "Multi-arch CI matrix (linux x86_64, linux aarch64, windows agent + go test -race)"

key-files:
  created: []
  modified:
    - AGENTS.md
    - Makefile
    - .github/workflows/ci.yml
    - scripts/verify-vertical-slice.sh
    - scripts/verify-phase3-scale.sh
    - scripts/verify-phase4-topology.sh
    - scripts/verify-phase5-ai-enterprise.sh
    - scripts/verify-phase6-delivery.sh

key-decisions:
  - "Human review approved HK-01 security-sensitive files without running blind git add -A so uncommitted Phases 42-53 work in the working tree remains undisturbed."

patterns-established:
  - "Verify all v2.2 tests and live Postgres RLS tests prior to HK-01 sign-off."

requirements-completed: [HK-01, HK-02, HK-03, HK-04, HK-05, HK-06, HK-07]

duration: 5min
completed: 2026-12-18
status: complete
---

# Phase 16 Plan 01: Housekeeping, Unified Test Entry Point & Linux CI Summary

**Verified v2.2 security-sensitive files (`HK-01` human-approved), `AGENTS.md`, `Makefile`, multi-arch CI matrix, 7 bash E2E verifiers, and `docs/trademark-check.md` with live Postgres RLS and cross-language test passes.**

## Performance

- **Duration:** ~5 min
- **Completed:** 2026-12-18T03:29:39+05:30
- **Tasks:** 3
- **Files modified:** 0 new edits (artifacts verified on disk)

## Accomplishments
- Verified `.gitignore:35-36` ignores `*.db-shm` and `*.db-wal`, and confirmed no stray `agent/agent-buffer.db-shm` or `agent/agent-buffer.db-wal` files exist in `agent/` root.
- Verified `AGENTS.md` is synced with current stack versions, build/test commands, and DO/DON'T security rules (`HK-02`).
- Ran and passed `api\.venv\Scripts\python.exe -m pytest api/tests/test_telemetry_profiles.py -v` (4/4 passed), `go test ./...` across `mapper/`, `gateway/`, and `collectors/` (all ok), `cargo test --workspace --all-features` in `agent/` (38/38 passed), and `go test -v ./postgres -run TestUniversalTelemetryRLS` in `storage/` against live PostgreSQL on `127.0.0.1:5432` (passed in `0.21s`).
- Verified `Makefile`, `scripts/test-all.ps1`, `scripts/test-all.sh`, and `.github/workflows/ci.yml` (`HK-03`, `HK-04`, `HK-06`), all 7 `scripts/verify-*.sh` scripts (`bash -n` exit 0, `HK-05`), and `docs/trademark-check.md` (`HK-07`).
- Obtained human sign-off on `HK-01` security-sensitive files (`00006_universal_telemetry.sql`, `telemetry_profiles.py`, `mapper/`, `gateway/internal/jsoningest/`, `collectors/internal/restapi/`, `local_json.rs`).

## Task Commits

No `git commit` was executed for `16-01` because the working tree contains uncommitted Phases 42–53 files alongside Phase 16 artifacts; human review approved `HK-01` on disk.

## Files Created/Modified
- `AGENTS.md` - Verified up-to-date project stack, commands, and hard rules
- `Makefile` - Verified `test`, `lint`, `audit`, `build-agent`, `e2e-delivery`, `api-e2e` targets
- `.github/workflows/ci.yml` - Verified `ubuntu-latest`, `ubuntu-24.04-arm`, `windows-latest`, `-race`, storage integration, and audit jobs
- `scripts/verify-*.sh` (7 scripts) - Verified present and valid via `bash -n`
- `docs/trademark-check.md` - Verified registry/trademark check record

## Decisions Made
- Preserved uncommitted Phases 42–53 working-tree changes rather than running a broad `git commit`.

## Deviations from Plan
None — all plan checks executed and verified on disk.

## Issues Encountered
- `ruff check api connectors ai` exited 1 with 68 lint errors in uncommitted Phases 42–53 files (`api/app/routers/autodiscovery.py`, `api/app/routers/flows.py`, `api/tests/test_flows.py`, etc.). Left untouched per scope boundary not to modify Phases 42–53 work.

## User Setup Required
None - no external service configuration required.

## Next Phase Readiness
- `HK-01..07` verified and human-approved; ready for Phase 16 verification (`16-VERIFICATION.md`).

---
*Phase: 16-housekeeping-and-safety*
*Completed: 2026-12-18*
