---
phase: 45-storage-module-s2
plan: "01"
subsystem: collectors/storagepacks
tags: [hitachi, configuration-manager, storage-profile, simulator, st-16]
status: complete
requirements: [ST-16]
key-files:
  created:
    - storage/profiles/packs/hitachi-configuration-manager.json
    - storage/profiles/fixtures/hitachi-cm/expected-oneview-parity.json
    - collectors/internal/storagepacks/hitachicm/simulator.go
    - collectors/internal/storagepacks/hitachicm/pack_test.go
  modified: []
---

# Phase 45 Plan 01: Hitachi CM Pack, Parity Fixture & Simulator Summary

Shipped the `hitachi-configuration-manager` declarative JSON profile pack (`status: "experimental"`), OneView parity reference fixture (6 host-group scenarios + 3 pool scenarios), and `httptest`-backed `hitachicm.Simulator` with Ed25519 signed-pack validation and 401 re-auth tests.

## Files Created

- `storage/profiles/packs/hitachi-configuration-manager.json` — `hummingbird/storage-profile/v1` pack matching `storageprofile.ProfilePack` (`DisallowUnknownFields()`): `session_login` via `POST /ConfigurationManager/v1/objects/storages/834000123456/sessions`, `Authorization: Session <token>`, 7 read-only allowlist entries, budgets (`max_calls: 2000`, `max_seconds: 120`, `max_fanout: 64`, `max_pages: 50`, `max_bytes: 8388608`), and 10-step pipeline (`request`, `emit`, `foreach`, `join`, `derive`).
- `storage/profiles/fixtures/hitachi-cm/expected-oneview-parity.json` — Reference OneView parity fixture for `834000123456` (`VSP G900`) covering 6 host groups (healthy 2/2, single-path 1/2, reduced 1/3, down 0/2, excluded default empty group 0, masked 0 LUNs) and 3 pools (normal 62%, warning 84%, unlimited `-1`).
- `collectors/internal/storagepacks/hitachicm/simulator.go` — `Simulator` wrapping `httptest.NewServer` / `httptest.NewTLSServer` with Basic Auth `POST .../sessions`, `DELETE .../sessions/{id}`, `Authorization: Session <token>` enforcement, `ForceNextUnauthorized(n)` for 401 expiry testing, `pools`, `ports`, `ports/{port_id}`, `host-groups`, `host-wwns`, `luns`, and `ldevs/{ldev_id}`.
- `collectors/internal/storagepacks/hitachicm/pack_test.go` — Verifies Ed25519 signed-pack loading via `storageprofile.LoadSignedPack` (and rejection of unsigned packs), full pipeline execution via `storageengine.Engine.PollNow`, forced 401 re-authentication, and direct simulator endpoint / parity fixture checks.

## Verification Output

```powershell
PS> foreach ($p in 'storage\profiles\packs\hitachi-configuration-manager.json','storage\profiles\fixtures\hitachi-cm\expected-oneview-parity.json') { if (-not (Test-Path $p)) { throw "Missing $p" }; $null = Get-Content -Raw $p | ConvertFrom-Json }; "OK: valid json"
OK: valid json

PS> go -C collectors vet ./internal/storagepacks/hitachicm/...; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; go -C collectors test -v ./internal/storagepacks/hitachicm/...
=== RUN   TestLoadSignedHitachiPack
--- PASS: TestLoadSignedHitachiPack (0.00s)
=== RUN   TestHitachiPackExecutesAgainstSimulator
--- PASS: TestHitachiPackExecutesAgainstSimulator (0.01s)
=== RUN   TestSimulatorEndpointsAndParityFixture
--- PASS: TestSimulatorEndpointsAndParityFixture (0.00s)
PASS
ok  	github.com/abhimanyu840/HummingBird/collectors/internal/storagepacks/hitachicm	0.184s
```

## Deviations & Gaps

- None in plan scope. `collectors/go.mod` was not modified and no `git commit` was created per orchestrator instructions.
- Live Hitachi VSP / Configuration Manager hardware is not reachable in this environment, so `hitachi-configuration-manager.json` remains `status: "experimental"`.

## Self-Check: PASSED
