---
phase: "56"
slug: "storage-retention-query-security-ops"
status: draft
nyquist_compliant: false
wave_0_complete: false
created: "2026-12-18"
---

# Phase 56 — Validation Strategy

> Per-phase validation contract for feedback sampling during execution.

---

## Test Infrastructure

| Property | Value |
|----------|-------|
| **Framework** | `go test`, `pytest 9.1.1` |
| **Config file** | `storage/go.mod`, `gateway/go.mod`, `api/pyproject.toml` |
| **Quick run command** | `Push-Location storage; go test -count=1 ./writer/...; Pop-Location; $env:PYTHONPATH='.;api'; api\.venv\Scripts\python.exe -m pytest api/tests/test_enterprise_security.py -q` |
| **Full suite command** | `Push-Location storage; go test -count=1 ./...; Pop-Location; Push-Location gateway; go test -count=1 ./...; Pop-Location; $env:PYTHONPATH='.;api'; api\.venv\Scripts\python.exe -m pytest api/tests/ -q` |
| **Estimated runtime** | ~30 seconds |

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
| 56-01-01 | 01 | 1 | P56-01 | — | ClickHouse codec/TTL benchmark harness | unit | `api\.venv\Scripts\python.exe -m pytest api/tests/ -k "clickhouse or benchmark" -q` | ❌ W0 | ⬜ pending |
| 56-02-01 | 02 | 1 | P56-02 | — | SeaweedFS `zstd` JSONL archive restore (`RestoreFlows`) | unit | `Push-Location storage; go test -count=1 ./writer/...; Pop-Location` | ✅ | ⬜ pending |
| 56-03-01 | 03 | 2 | P56-03 | — | Zero synchronous vendor HTTP calls on routine GETs | unit | `$env:PYTHONPATH='.;api'; api\.venv\Scripts\python.exe -m pytest api/tests/test_api.py -q` | ✅ | ⬜ pending |
| 56-04-01 | 04 | 2 | P56-04 | T-56-01 | `[HUMAN REVIEW]` Cross-tenant, forged ID, SSRF, CEL limits | security | `$env:PYTHONPATH='.;api'; api\.venv\Scripts\python.exe -m pytest api/tests/test_enterprise_security.py -q` | ✅ | ⬜ pending |
| 56-05-01 | 05 | 3 | P56-05 | T-56-02 | `/healthz`/`/readyz` & redacted diagnostics bundle | unit | `$env:PYTHONPATH='.;api'; api\.venv\Scripts\python.exe -m pytest api/tests/test_admin_u12.py -q` | ✅ | ⬜ pending |
| 56-06-01 | 06 | 3 | P56-06 | — | Startup schema/version compatibility checks | unit | `Push-Location gateway; go test -count=1 ./...; Pop-Location` | ✅ | ⬜ pending |

*Status: ⬜ pending · ✅ green · ❌ red · ⚠️ flaky*

---

## Wave 0 Requirements

- Benchmark script and security test suite files created in Plans `56-01` and `56-04`.

---

## Manual-Only Verifications

| Behavior | Requirement | Why Manual | Test Instructions |
|----------|-------------|------------|-------------------|
| `[HUMAN REVIEW]` Trust-boundary security sign-off | P56-04 | Mandatory human review per `AGENTS.md` | Review `docs/implementation/phase-49/security-review.md` and negative test outputs |

---

## Validation Sign-Off

- [ ] All tasks have `<automated>` verify or Wave 0 dependencies
- [ ] Sampling continuity: no 3 consecutive tasks without automated verify
- [ ] Wave 0 covers all MISSING references
- [ ] No watch-mode flags
- [ ] Feedback latency < 30s
- [ ] `nyquist_compliant: true` set in frontmatter

**Approval:** pending
