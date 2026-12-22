# proto/gen/go (Go Module Root)

## Overview

Standalone Go module `github.com/abhimanyu840/Zenvora/proto/gen/go` (`go 1.26.0`, defined in `proto/gen/go/go.mod:1-15`) exporting Buf-generated Go protobuf and gRPC stubs consumed via local `replace` directives by 5 downstream Go modules: `gateway/` (`gateway/go.mod:7,13`), `mapper/` (`mapper/go.mod:5,9`), `collectors/` (`collectors/go.mod:7,12`), `storage/` (`storage/go.mod:7,15`), and `tests/` (`tests/go.mod:5,9`).

Direct dependencies (`proto/gen/go/go.mod:5-8`):
- `google.golang.org/grpc v1.85.0`
- `google.golang.org/protobuf v1.36.12`

Verification commands (`Makefile:8`, `scripts/test-all.ps1:19-25`, `.github/workflows/ci.yml:62-66`):
```powershell
cd proto/gen/go; go vet ./...; go test ./...
```

## Subdirectories & Boundaries

- [./zenvora/README.md](./zenvora/README.md) — Generated Go packages mirroring `proto/zenvora/`.
