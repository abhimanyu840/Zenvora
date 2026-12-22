# collectors

## Overview
Go module `github.com/abhimanyu840/Zenvora/collectors` (`go 1.26.0`, manifest `collectors/go.mod`) providing Zenvora's sharded agentless polling collectors, passive network telemetry listeners (`snmptrap`, `syslog`, `netflow`), declarative storage/universal profile engines, and site-local auto-discovery. Consumes local Go modules `../mapper` and `../proto/gen/go` via `replace` directives in `collectors/go.mod:5-8`.

## Subdirectories & Boundaries
- **cmd**: [./cmd/README.md](./cmd/README.md) - Executable collector daemon entrypoint (`cmd/collectors`).
- **internal**: [./internal/README.md](./internal/README.md) - 19 internal packages covering protocol collectors, passive listeners, storage/universal profile packs, Vault credentials, SSRF pinning, sharding, rate limiting, and disk buffering.

## Verification
- Windows: `cd collectors; go test ./...`
- Linux/CI: `cd collectors && go test ./...` (CI also runs `go vet ./...` via `make lint`)
