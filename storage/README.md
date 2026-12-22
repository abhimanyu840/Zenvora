# Storage Module

## Overview

Go module (`github.com/abhimanyu840/Zenvora/storage`, `go 1.26.0`) packaging Zenvora's embedded ClickHouse and PostgreSQL Goose SQL migrations (`embed.go`), the schema migration CLI, the Kafka-to-ClickHouse writer daemon, and the shared ClickHouse batch-writer / cold-archiver library.

## Interface

- **Embedded migration filesystems (`embed.go:7-13`):**
  - `var ClickHouseMigrations embed.FS` (`//go:embed all:clickhouse/migrations`) — embeds ClickHouse SQL migrations `00001`–`00004`.
  - `var PostgresMigrations embed.FS` (`//go:embed all:postgres/migrations`) — embeds PostgreSQL SQL migrations `00001`–`00027`.
- **Module dependencies (`go.mod:5-15`):** `clickhouse-go/v2`, `pgx/v5`, `goose/v3`, `franz-go`, `google/uuid`, `protobuf`, and local `replace` dependency `github.com/abhimanyu840/Zenvora/proto/gen/go => ../proto/gen/go`.
- **Subpackages & directories:**
  - [`./clickhouse/README.md`](./clickhouse/README.md) — ClickHouse migrations (`00001`–`00004`) and `schema_test.go`.
  - [`./cmd/README.md`](./cmd/README.md) — `migrate` CLI and `writer` Kafka consumer daemon.
  - [`./postgres/README.md`](./postgres/README.md) — PostgreSQL migrations (`00001`–`00027`) and `rls_test.go`.
  - [`./writer/README.md`](./writer/README.md) — Batched ClickHouse writers (`BatchWriter`, `FlowsWriter`, `TracesWriter`) and `FlowsColdArchiver`.

## Invariants

- All ClickHouse and PostgreSQL migrations are compiled into binaries via `go:embed all:...` (`embed.go:7,12`), eliminating runtime migration file path dependencies (supports air-gapped deployments).
- Every PostgreSQL table enforces `tenant_id` (or `id` on `tenants`) via `FORCE ROW LEVEL SECURITY`; every ClickHouse table leads its `ORDER BY` key with `tenant_id UUID`.
- `storage/cmd/writer` disables Kafka auto-commit and commits offsets only after ClickHouse inserts succeed.
- Direct database drivers live in `storage/` (never in `agent/` per `SEC-11` in `AGENTS.md`).

## Side Effects

- Importing `storage` itself only exposes read-only `embed.FS` variables with no runtime I/O.
- Runtime side effects (DDL migrations, dev seeding, Kafka consumption, ClickHouse batch writes, SeaweedFS HTTP PUTs, health HTTP listener) occur in [`./cmd/README.md`](./cmd/README.md) and [`./writer/README.md`](./writer/README.md).

## Verification

```powershell
cd storage; go test -short ./...
```

(Note: full integration tests for ClickHouse schema and PostgreSQL RLS require running database instances and are skipped under `-short`. Command not executed by this documentation worker.)
