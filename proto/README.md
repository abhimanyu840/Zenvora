# proto (Protobuf Contracts & Codegen)

## Overview

Root directory for Zenvora Protocol Buffer contracts, Buf configuration, and generated language bindings.

Root configuration files:
- `proto/buf.yaml` (13 lines): Buf v2 module config enforcing `STANDARD` lint rules (except `RPC_REQUEST_RESPONSE_UNIQUE`, `RPC_REQUEST_STANDARD_NAME`, `RPC_RESPONSE_STANDARD_NAME`) and `FILE`-level breaking-change detection (`proto/buf.yaml:1-13`).
- `proto/buf.gen.yaml` (13 lines): Buf v2 managed codegen config injecting `go_package_prefix: github.com/abhimanyu840/Zenvora/proto/gen/go` and invoking remote plugins `buf.build/protocolbuffers/go:v1.36.11` and `buf.build/grpc/go:v1.5.1` outputting to `gen/go` with `paths=source_relative` (`proto/buf.gen.yaml:1-13`).

CI enforces lint, breaking-change checks (on PRs against `main`), regeneration, and clean diff on `proto/gen/go/` (`.github/workflows/ci.yml:13-41`).

## Subdirectories & Boundaries

- [./zenvora/README.md](./zenvora/README.md) — Hand-authored `proto3` source schema tree (`zenvora.*`).
- [./gen/README.md](./gen/README.md) — Generated language bindings (`gen/go/` Go module committed and verified in CI).
