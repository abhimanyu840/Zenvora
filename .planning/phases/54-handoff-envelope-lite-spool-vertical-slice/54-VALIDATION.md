---
phase: "54"
slug: "handoff-envelope-lite-spool-vertical-slice"
status: draft
nyquist_compliant: false
wave_0_complete: false
created: "2026-12-18"
---

# Phase 54 — Validation Strategy

> Per-phase validation contract for feedback sampling during execution.

---

## Test Infrastructure

| Property | Value |
|----------|-------|
| **Framework** | `go test`, `pytest 9.1.1`, `cargo test` |
| **Config file** | None at root (`api/.venv/Scripts/python.exe` + subsystem test dirs) |
| **Quick run command** | `Push-Location gateway; go test -count=1 ./internal/sink/... ./internal/ingest/...; Pop-Location; python -m pytest tests/contracts/test_phase48_conformance.py -q` |
| **Full suite command** | `Push-Location gateway; go test -count=1 ./...; Pop-Location; Push-Location storage; go test -count=1 ./...; Pop-Location; $env:PYTHONPATH='.;api'; api\.venv\Scripts\python.exe -m pytest api/tests/test_sources_freshness.py api/tests/test_authority.py api/tests/test_topology.py connectors/tests -q; python -m pytest tests/contracts/test_phase48_conformance.py -q` |
| **Estimated runtime** | ~25 seconds |

---

## Sampling Rate

- **After every task commit:** Run quick run command for modified subsystem
- **After every plan wave:** Run full suite command
- **Before `/gsd-verify-work`:** Full suite must be green
- **Max feedback latency:** 30 seconds

---

## Per-Task Verification Map

| Task ID | Plan | Wave | Requirement | Threat Ref | Secure Behavior | Test Type | Automated Command | File Exists | Status |
|---|---|---|---|---|---|---|---|---|---|
| 54-01-01 | 01 | 1 | P54-01 | — | Reconciled ADRs & evidence labels | doc-check | `Test-Path docs\implementation\phase-49\phase-48-handoff.md` | ❌ W0 | ⬜ pending |
| 54-02-01 | 02 | 1 | P54-02 | T-54-01 | `tenant_id` derived strictly from mTLS/Bearer auth | unit | `Push-Location gateway; go test -count=1 ./internal/ingest/...; Pop-Location` | ✅ | ⬜ pending |
| 54-03-01 | 03 | 2 | P54-03 | T-54-02 | Bounded Lite spool prevents unbounded disk growth | unit | `Push-Location gateway; go test -count=1 ./internal/sink/... ./internal/ingest/...; Pop-Location` | ✅ | ⬜ pending |
| 54-04-01 | 04 | 2 | P54-04 | — | Profile parity across LiteSink and KafkaSink | contract | `Push-Location gateway; go test -count=1 ./internal/sink/...; Pop-Location` | ✅ | ⬜ pending |
| 54-05-01 | 05 | 3 | P54-05 | T-54-03 | Observed vs inferred topology & RLS isolation | unit | `$env:PYTHONPATH='.;api'; api\.venv\Scripts\python.exe -m pytest api/tests/test_topology.py api/tests/test_authority.py api/tests/test_sources_freshness.py -q` | ✅ | ⬜ pending |
| 54-06-01 | 06 | 3 | P54-06 | — | End-to-end vertical slice + outage stale check | integration | `powershell -ExecutionPolicy Bypass -File scripts\verify-vertical-slice.ps1` | ✅ | ⬜ pending |

*Status: ⬜ pending · ✅ green · ❌ red · ⚠️ flaky*

---

## Wave 0 Requirements

- Existing test infrastructure (`go test`, `pytest`, `cargo test`) covers all Phase 54 requirements; new test files are added alongside each plan's implementation tasks.

---

## Manual-Only Verifications

| Behavior | Requirement | Why Manual | Test Instructions |
|----------|-------------|------------|-------------------|
| `[HUMAN REVIEW]` `tenant_id` derivation & DLQ replay RBAC | P54-02 | Security human-review gate per `AGENTS.md` | Inspect `envelope_adapter.go` and replay endpoint auth before merge |

---

## Validation Sign-Off

- [ ] All tasks have `<automated>` verify or Wave 0 dependencies
- [ ] Sampling continuity: no 3 consecutive tasks without automated verify
- [ ] Wave 0 covers all MISSING references
- [ ] No watch-mode flags
- [ ] Feedback latency < 30s
- [ ] `nyquist_compliant: true` set in frontmatter

**Approval:** pending
