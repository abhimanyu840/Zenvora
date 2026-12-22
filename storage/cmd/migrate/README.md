# Storage Migrate CLI

## Overview

Command-line migration and local dev-seed runner (`storage/cmd/migrate/main.go`) that applies Goose migrations embedded in `storage.ClickHouseMigrations` and `storage.PostgresMigrations` to ClickHouse and PostgreSQL.

## Interface

Binary entry point: `storage/cmd/migrate/main.go` (`package main`, `main()` / `run(ctx, args)`).

- **Subcommands:** `up`, `down`, `status`, `seed` (`main.go:47,78-99`).
- **Flags:** `--target all|clickhouse|postgres` (default `all`; `main.go:64-73`).
- **Environment variables:**
  - `ZENVORA_PG_MIGRATE_DSN` — PostgreSQL DSN (defaults to `defaultPGMigrateDSN` at `main.go:26`).
  - `ZENVORA_CH_DSN` — ClickHouse DSN (defaults to `defaultCHDSN` at `main.go:27`).
- **Seed behavior (`seedPostgres`, `main.go:137-185`):** PostgreSQL-only (skips ClickHouse with log message at `main.go:92-95`). Idempotently inserts (`ON CONFLICT (id) DO NOTHING`) a dev tenant (`devTenantID`), `admin` role with `["*"]` permissions (`devAdminRoleID`), and SHA-256-hashed API token (`devAPITokenID`, prefix `devTokenPrefix`).

## Invariants

- Validates `--target` strictly against `all`, `clickhouse`, and `postgres` before connecting (`main.go:69-73`).
- `runGoose` (`main.go:102-135`) uses the `pgx` stdlib driver for PostgreSQL and `clickhouse` driver for ClickHouse, reading exclusively from the embedded filesystems (`goose.SetBaseFS(fsys)`).
- `openWithRetry` (`main.go:187-226`) retries `PingContext` up to 15 times (`maxAttempts = 15`), with a `3s` per-ping timeout and exponential backoff from `500ms` capped at `3s`, aborting on context cancellation.
- `seedPostgres` runs all three inserts inside a single SQL transaction and rolls back on any error (`main.go:144-181`).
- Handles `os.Interrupt` and `syscall.SIGTERM` via `signal.NotifyContext` (`main.go:37`).
- Hardcoded dev constants (`defaultPGMigrateDSN`, `defaultCHDSN`, `devRawToken` at `main.go:26-33`) are local-dev defaults only; production deployments must override DSNs via env vars and should not run `seed`.

## Side Effects

- Executes DDL migrations (`up`/`down`) against PostgreSQL (`goose.UpContext`/`DownContext`) and ClickHouse, modifying schema and Goose version tracking tables.
- `status` performs read-only migration state inspection and prints status output.
- `seed` writes rows to `tenants`, `roles`, and `api_tokens` in PostgreSQL using the migrator DSN.
- Exits non-zero via `log.Fatalf` on any error (`main.go:41`).

## Verification

```powershell
cd storage; go test -short ./...
```

(Note: `storage/cmd/migrate` currently has no dedicated `*_test.go` file; running the command above builds/tests the `storage` module. Command not executed by this documentation worker.)
