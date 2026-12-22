# gateway

## Overview

Go ingestion gateway module (`github.com/abhimanyu840/Zenvora/gateway`, `go 1.26.0` in [go.mod](./go.mod)) terminating native agent mTLS gRPC, OTLP gRPC/HTTP, Prometheus remote-write, Universal JSON push, NetFlow/IPFIX/sFlow batches, and live SSE streaming. Uses local module replacements (`../mapper`, `../proto/gen/go`, `../storage`) and direct dependencies including `github.com/golang/snappy`, `github.com/google/uuid`, `github.com/jackc/pgx/v5`, `github.com/twmb/franz-go`, `go.opentelemetry.io/proto/otlp`, `google.golang.org/grpc`, and `google.golang.org/protobuf`.

## Subdirectories & Boundaries

- [cmd](./cmd/README.md) — Executable entrypoints: the multi-profile `gateway` server daemon and the `pki` developer certificate generator CLI.
- [internal](./internal/README.md) — Core internal packages covering `auth`, `budget`, `config`, `ingest`, `jsoningest`, `live`, `otlp`, `promwrite`, and `sink`.
