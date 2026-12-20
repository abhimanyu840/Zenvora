---
phase: 45-storage-module-s2
plan: "04"
subsystem: storage
tags: [hitachi-cm, oneview-parity, storagerules, storageengine, validation-runbook]
requires:
  - phase: 45-01
    provides: hitachi-configuration-manager.json, Simulator, expected-oneview-parity.json
  - phase: 45-02
    provides: storagerules.EvaluateAccessGroup, storagerules.EvaluatePool
provides:
  - End-to-end Simulator -> storageengine.Engine -> storagerules OneView parity integration test
  - ST-18 real-array validation runbook (docs/storage-hitachi-cm-validation.md)
affects: [collectors/internal/storagepacks/hitachicm, docs]
tech-stack:
  added: []
  patterns: [2-step HostGroupID + LUN join, OneView parity assertion, zero-secret serialization check]
key-files:
  created:
    - collectors/internal/storagepacks/hitachicm/parity_test.go
    - docs/storage-hitachi-cm-validation.md
  modified: []
decisions:
  - Keep storage/profiles/packs/hitachi-configuration-manager.json at status "experimental" until live Hitachi VSP / Configuration Manager validation succeeds.
  - Note that storageengine.runJoin currently joins 2 inputs on 1 key; parity_test.go performs the 2-step (portId, hostGroupNumber) HostGroupID + LUN join over res.Steps and maps res.Emitted pools to storagerules snapshots.
metrics:
  tasks: 2
  commits: 0
status: complete
---

# Phase 45 Plan 04: Hitachi CM OneView Parity & ST-18 Validation Runbook Summary

End-to-end `Simulator` -> `storageengine.Engine` -> `storagerules` OneView parity test (`ST-16`, `ST-17`) and `ST-18` real-array validation runbook implemented; `hitachi-configuration-manager.json` remains `experimental` pending live-array access.

## Files Created / Modified

- Created `collectors/internal/storagepacks/hitachicm/parity_test.go` (`TestOneViewParity`, `buildAccessGroupsFromResult`, `buildPoolsFromResult`, `assertNoSecrets`):
  - Loads `storage/profiles/packs/hitachi-configuration-manager.json` via `storageprofile.LoadSignedPack` (`parity_test.go:46`).
  - Seeds `vault.NewStaticDevProvider` (`parity_test.go:57-63`) and executes `storageengine.Engine.PollNow` against `hitachicm.NewSimulator()` with `AllowLoopbackForTest: true` (`parity_test.go:65-77`).
  - Performs 2-step `HostGroupID` (`portId:hostGroupNumber`) + `LUN` join from `res.Steps` (`parity_test.go:195-256`) and maps emitted `pool` records (`parity_test.go:258-297`) into `storagerules.AccessGroupSnapshot` and `storagerules.PoolSnapshot`.
  - Verifies exact parity against `storage/profiles/fixtures/hitachi-cm/expected-oneview-parity.json` across all 6 host-group scenarios (`healthy_2_of_2`, `single_path_1_of_2`, `reduced_1_of_3`, `down_0_of_2`, `excluded_default_empty_group_0`, `masked_0_luns`) and all 3 pool scenarios (`normal_62`, `warning_84`, `unlimited_sentinel` `-1`).
  - Verifies zero secrets (`DefaultPassword`, `"sim-session-token"`) in serialized `RunResult` and `Finding` outputs (`parity_test.go:299-316`).
- Created `docs/storage-hitachi-cm-validation.md`:
  - Documents prerequisites (read-only account, HTTPS port `23451`, CA cert, Vault `secret_ref`), fixture capture & sanitization checklist, `[from OneView code]` payload fields (`usedCapacityRate`, `virtualVolumeCapacityRate == -1`, `totalLocatedCapacity`, default host group `0`), parallel-run parity steps, and `experimental` -> `supported` promotion criteria.
- `collectors/go.mod`: untouched (`git status --short` clean).
- Git commits: 0 (commits skipped per orchestrator instruction).

## Verification (Verbatim Output)

Commands run on Windows PowerShell 5.1:
```powershell
go -C collectors test -v ./internal/storagepacks/hitachicm/...; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; go -C collectors test ./...; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; go -C collectors vet ./...
```

Output (exited with code 0):
```text
=== RUN   TestLoadSignedHitachiPack
--- PASS: TestLoadSignedHitachiPack (0.00s)
=== RUN   TestHitachiPackExecutesAgainstSimulator
--- PASS: TestHitachiPackExecutesAgainstSimulator (0.01s)
=== RUN   TestSimulatorEndpointsAndParityFixture
--- PASS: TestSimulatorEndpointsAndParityFixture (0.00s)
=== RUN   TestOneViewParity
--- PASS: TestOneViewParity (0.00s)
PASS
ok  	github.com/abhimanyu840/HummingBird/collectors/internal/storagepacks/hitachicm	0.181s
?   	github.com/abhimanyu840/HummingBird/collectors/cmd/collectors	[no test files]
ok  	github.com/abhimanyu840/HummingBird/collectors/internal/cloud	(cached)
ok  	github.com/abhimanyu840/HummingBird/collectors/internal/k8s	(cached)
ok  	github.com/abhimanyu840/HummingBird/collectors/internal/ratelimit	(cached)
ok  	github.com/abhimanyu840/HummingBird/collectors/internal/restapi	(cached)
ok  	github.com/abhimanyu840/HummingBird/collectors/internal/shard	(cached)
ok  	github.com/abhimanyu840/HummingBird/collectors/internal/sitebuf	(cached)
ok  	github.com/abhimanyu840/HummingBird/collectors/internal/snmp	(cached)
ok  	github.com/abhimanyu840/HummingBird/collectors/internal/ssh	(cached)
ok  	github.com/abhimanyu840/HummingBird/collectors/internal/storageengine	(cached)
ok  	github.com/abhimanyu840/HummingBird/collectors/internal/storagepacks/hitachicm	0.211s
ok  	github.com/abhimanyu840/HummingBird/collectors/internal/storageprofile	(cached)
ok  	github.com/abhimanyu840/HummingBird/collectors/internal/storagerules	0.221s
ok  	github.com/abhimanyu840/HummingBird/collectors/internal/vault	(cached)
ok  	github.com/abhimanyu840/HummingBird/collectors/internal/winrm	(cached)
```

## Gaps & Notes

- **Live-array validation (`ST-18`):** No live Hitachi VSP / Configuration Manager array is reachable in this environment; `storage/profiles/packs/hitachi-configuration-manager.json` remains `status: "experimental"` until an operator executes `docs/storage-hitachi-cm-validation.md` against a real array.
- **Engine multi-input join:** `storageengine/engine.go:829-834` (`runJoin`) joins two inputs on a single key; the 2-step `(portId, hostGroupNumber)` + `luns` join is exercised in `parity_test.go:195-256` over `res.Steps`.

## Self-Check: PASSED

- `collectors/internal/storagepacks/hitachicm/parity_test.go` — FOUND
- `docs/storage-hitachi-cm-validation.md` — FOUND
- `collectors/go.mod` — unmodified
- `go -C collectors test -v ./internal/storagepacks/hitachicm/...`, `go -C collectors test ./...`, `go -C collectors vet ./...` — all exited 0
