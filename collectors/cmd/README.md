# collectors/cmd

## Overview
Executable daemon entrypoints for the Zenvora agentless and passive telemetry collectors Go module (`github.com/abhimanyu840/Zenvora/collectors`).

## Subdirectories & Boundaries
- **collectors**: [./collectors/README.md](./collectors/README.md) - Main daemon entrypoint wiring environment config, control-plane sync, shard ownership, mTLS gRPC `IngestBatch` shipping, bounded `sitebuf` spooling, optional passive listeners (`snmptrap`, `syslog`, `netflow`), auto-discovery, and HTTP `/healthz`, `/readyz`, `/metrics` endpoints.
