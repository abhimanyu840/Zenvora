---
phase: "55"
slug: "site-collector-wan-edge-fenced-ha"
status: draft
nyquist_compliant: false
wave_0_complete: false
created: "2026-12-18"
---

# Phase 55 — Validation Strategy

> Per-phase validation contract for feedback sampling during execution.

---

## Test Infrastructure

| Property | Value |
|----------|-------|
| **Framework** | `go test`, `pytest` (for SBOM/packaging checks) |
| **Config file** | `collectors/go.mod`, `gateway/go.mod` |
| **Quick run command** | `Push-Location collectors; go test -count=1 ./internal/sitebuf/... ./internal/shard/... ./internal/netflow/... ./internal/snmptrap/...; Pop-Location` |
| **Full suite command** | `Push-Location collectors; go test -count=1 ./...; go build ./cmd/collectors/...; Pop-Location` |
| **Estimated runtime** | ~15 seconds |

---

## Sampling Rate

- **After every task commit:** Run quick run command for modified collector package
- **After every plan wave:** Run `cd collectors; go test -count=1 ./...; go build ./cmd/collectors/...`
- **Before `/gsd-verify-work`:** Full suite must be green
- **Max feedback latency:** 20 seconds

---

## Per-Task Verification Map

| Task ID | Plan | Wave | Requirement | Threat Ref | Secure Behavior | Test Type | Automated Command | File Exists | Status |
|---|---|---|---|---|---|---|---|---|---|
| 55-01-01 | 01 | 1 | P55-01 | T-55-01 | Non-logging Vault `secret_ref` & bounded concurrency | unit | `Push-Location collectors; go test -count=1 ./internal/runtime/...; Pop-Location` | ❌ W0 | ⬜ pending |
| 55-02-01 | 02 | 2 | P55-02 | — | Single-binary Site Collector `/healthz` & `/readyz` + SBOM | unit | `Push-Location collectors; go test -count=1 ./cmd/collectors/...; go build ./cmd/collectors/...; Pop-Location` | ❌ W0 | ⬜ pending |
| 55-03-01 | 03 | 1 | P55-03 | T-55-02 | Per-tenant quotas & stdlib gzip WAN compression | unit | `Push-Location collectors; go test -count=1 ./internal/sitebuf/...; Pop-Location` | ✅ | ⬜ pending |
| 55-04-01 | 04 | 2 | P55-04 | — | Raw-preservation policy & flow reconciliation | unit | `Push-Location collectors; go test -count=1 ./internal/netflow/...; Pop-Location` | ✅ | ⬜ pending |
| 55-05-01 | 05 | 2 | P55-05 | — | Trap deduplication preserves clear/recovery traps | unit | `Push-Location collectors; go test -count=1 ./internal/snmptrap/...; Pop-Location` | ✅ | ⬜ pending |
| 55-06-01 | 06 | 3 | P55-06 | T-55-03 | Lease-backed ownership & monotonic fencing tokens | unit | `Push-Location collectors; go test -count=1 ./internal/shard/...; Pop-Location` | ✅ | ⬜ pending |

*Status: ⬜ pending · ✅ green · ❌ red · ⚠️ flaky*

---

## Wave 0 Requirements

- `collectors/cmd/collectors/main_test.go` — created in Plan `55-02` for `/healthz`, `/readyz`, and `--config` tests.
- `collectors/internal/runtime/` — created in Plan `55-01` for shared runtime budgets and circuit breaker tests.

---

## Manual-Only Verifications

| Behavior | Requirement | Why Manual | Test Instructions |
|----------|-------------|------------|-------------------|
| `systemd` unit installation on Linux host | P55-02 | Windows host cannot run `systemctl` | Verify `deploy/storage-collector/zenvora-site-collector.service` on Linux target or CI |

---

## Validation Sign-Off

- [ ] All tasks have `<automated>` verify or Wave 0 dependencies
- [ ] Sampling continuity: no 3 consecutive tasks without automated verify
- [ ] Wave 0 covers all MISSING references
- [ ] No watch-mode flags
- [ ] Feedback latency < 20s
- [ ] `nyquist_compliant: true` set in frontmatter

**Approval:** pending
