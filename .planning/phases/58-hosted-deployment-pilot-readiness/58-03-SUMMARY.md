---
phase: 58-hosted-deployment-pilot-readiness
plan: "03"
status: complete
baseline_commit: 06ef7ba
requirements:
  - P58-S1
human_review_required: true
---

# Plan 58-03 Summary: Fail-Closed `migrate seed` and `bootstrap-hosted` CLI

## Outcome

Implemented fail-closed `seed` guarding and the idempotent `bootstrap-hosted` subcommand in [storage/cmd/migrate/main.go](../../../storage/cmd/migrate/main.go) (`[HUMAN REVIEW]`), added unit tests in [storage/cmd/migrate/bootstrap_test.go](../../../storage/cmd/migrate/bootstrap_test.go), and updated all 13 executable `go run ./cmd/migrate seed` caller lines across 12 CI/script files. Zero new Go dependencies were added. No git commit was created.

## Files Changed

### Task 1: `storage/cmd/migrate`
- **Modified:** `storage/cmd/migrate/main.go`
  - Added top-level `[HUMAN REVIEW]` comment documenting DB role password rotation and pilot admin API token minting.
  - Updated usage string to `migrate <up|down|status|seed|bootstrap-hosted> [flags]`.
  - Added `checkSeedAllowed(allowDevSeed bool)` failing closed before `openWithRetry` unless `ZENVORA_ENV` is `dev`/`local` (trimmed, case-insensitive) or `--allow-dev-seed` is passed.
  - Added `bootstrap-hosted` subcommand accepting `--tenant-name`, `--tenant-slug` (`^[a-z0-9][a-z0-9-]{0,62}$`), `--token-name` (default `hosted-pilot-admin`), `--token-out` (mode `0600`), and `--target` (skips `clickhouse`).
  - Added `validateBootstrapOptions`, `validateSecret`, `readRequiredSecret`, `readOptionalSecret` (supports `*_FILE` fallback with trailing `\r\n` trim; rejects empty, whitespace-only, ASCII control chars, `dev_app_pw`, and `dev_migrator_pw`).
  - Added `quoteSQLLiteral` rejecting runes `< 0x20` or `== 0x7f` and escaping `'` to `''` for `ALTER ROLE` DDL.
  - Added `generateBootstrapToken` using `crypto/rand` for 4-byte hex prefix `zv_<8-hex>` and 32-byte rawURL-base64 secret, returning lowercase hex SHA-256 digest.
  - Added `writeTokenFile` writing plaintext token once atomically via temp file + `Chmod(0o600)` + `Rename`.
  - Never logs `pgDSN`, DB passwords, `token_hash`, or plaintext token.
- **Created:** `storage/cmd/migrate/bootstrap_test.go`
  - `TestSeedFailClosed` (denied: unset, `hosted`, `prod`, `staging`, `production`; allowed: `dev`, `local`, `DEV`, ` local `, `--allow-dev-seed`)
  - `TestBootstrapPasswordValidation` (empty, whitespace, `dev_app_pw`, `\n`, `\r`, `\x7f`, `\x00` via `validateSecret` and `*_FILE`, plus file fallback trailing newline trim)
  - `TestQuoteSQLLiteral` (single-quote escaping and control-char rejection)
  - `TestGenerateBootstrapTokenAndWriteFile` (prefix regex `^zv_[0-9a-f]{8}$`, distinct tokens, SHA-256 match, file write; POSIX `0600` assertion skipped on Windows)
  - `TestBootstrapCLIFlagValidation` (missing name/slug/token-out, invalid uppercase and leading-dash slugs)

### Task 2: Executable `migrate seed` callers (13 lines across 12 files)
- **Inline `ZENVORA_ENV=dev` (CI and `.sh`):**
  - `.github/workflows/ci.yml:144-145` (2 lines)
  - `scripts/verify-api-e2e.sh:28`
  - `scripts/verify-phase3-scale.sh:24`
  - `scripts/verify-phase4-topology.sh:26`
  - `scripts/verify-phase5-ai-enterprise.sh:22`
  - `scripts/verify-vertical-slice.sh:24`
- **Flag `--allow-dev-seed` (`.ps1`):**
  - `scripts/start-all.ps1:51`
  - `scripts/verify-api-e2e.ps1:24`
  - `scripts/verify-phase3-scale.ps1:54`
  - `scripts/verify-phase4-topology.ps1:72`
  - `scripts/verify-phase5-ai-enterprise.ps1:41`
  - `scripts/verify-vertical-slice.ps1:43`

## Verification Results

1. **Go tests & vet:** `go -C storage test -v -count=1 ./cmd/migrate/...; go -C storage vet ./cmd/migrate/...` — **PASS** (`ok github.com/abhimanyu840/Zenvora/storage/cmd/migrate 0.251s`, `GO_OK`).
2. **Caller guard audit:** `git grep -n "go run ./cmd/migrate seed" -- .github scripts` — **PASS** (`CALLERS_OK count=13`, zero unguarded executable callers). Broad `Select-String -Pattern "migrate seed"` returned 18 hits total: the 13 guarded executable callers plus 5 `throw "migrate seed failed ($LASTEXITCODE)"` error-message lines in `.ps1` scripts.
3. **Shell syntax check:**
   - Git Bash (`C:\Program Files\Git\bin\bash.exe -n` on all 5 `.sh` scripts) — **PASS** (`GIT_BASH_SYNTAX_OK`).
   - WSL `sh -n` exited 2 on `scripts/verify-api-e2e.sh:18` due to pre-existing CRLF line endings on Windows checkout (not modified).

## Caveats & Deferred Checks

- POSIX `0600` file-mode assertion in `TestGenerateBootstrapTokenAndWriteFile` was skipped on Windows (`runtime.GOOS == "windows"`). Run on Linux/CI to verify mode bits directly.
- Live PostgreSQL round-trip execution of `bootstrap-hosted` (including idempotent re-run and `ALTER ROLE` rotation) was not run here; deferred to Plan `58-05` Stage 1.
- `[HUMAN REVIEW]` gate on `storage/cmd/migrate/main.go` remains open (deferred to real-server validation per `AGENTS.md`).
- Follow-up doc item noted in plan: `scripts/export-release.ps1:240` README template still references `.\bin\zenvora-migrate.exe seed` (not touched per plan scope).
