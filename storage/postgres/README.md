# PostgreSQL Storage

## Overview

Houses Zenvora's PostgreSQL + `pgvector` schema migrations (`migrations/`) and row-level security verification tests (`rls_test.go`). The SQL migrations are embedded into the `storage` Go module by `storage.PostgresMigrations` (`storage/embed.go:12`).

## Subdirectories & Boundaries

- [`./migrations/README.md`](./migrations/README.md) — 27 Goose SQL migrations (`00001`–`00027`) creating 88 `FORCE ROW LEVEL SECURITY` tables, 8 `SECURITY DEFINER` functions, `pgvector` HNSW indexing, and immutable `audit_logs` enforcement.
- `rls_test.go` — Go test suite verifying PostgreSQL multi-tenant RLS isolation (requires PostgreSQL when not run with `-short`).
