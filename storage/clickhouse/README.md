# ClickHouse Storage

## Overview

Houses Zenvora's ClickHouse telemetry schema migrations (`migrations/`) and schema verification tests (`schema_test.go`). The SQL migrations are embedded into the `storage` Go module by `storage.ClickHouseMigrations` (`storage/embed.go:8`).

## Subdirectories & Boundaries

- [`./migrations/README.md`](./migrations/README.md) — 4 Goose SQL migrations (`00001`–`00004`) defining 11 telemetry tables and 5 rollup materialized views (`metrics_*`, `logs`, `events`, `flows_*`, `otel_traces`).
- `schema_test.go` — Go test suite validating the ClickHouse schema (requires ClickHouse when not run with `-short`).
