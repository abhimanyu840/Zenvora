# Storage Commands

## Overview

Contains the two executable Go entry points shipped by the `storage` module: the Goose schema migration / dev-seed CLI and the Kafka-to-ClickHouse telemetry writer service.

## Subdirectories & Boundaries

- [`./migrate/README.md`](./migrate/README.md) — CLI runner (`storage/cmd/migrate/main.go`) supporting `up`, `down`, `status`, and PostgreSQL-only dev `seed` across embedded ClickHouse and PostgreSQL migrations.
- [`./writer/README.md`](./writer/README.md) — Kafka consumer daemon (`storage/cmd/writer/main.go`, `metrics.go`) persisting metrics, logs, events, heartbeats, flows, and trace spans to ClickHouse with optional SeaweedFS cold archiving and `/healthz`, `/readyz`, `/metrics` endpoints.
