# gateway/cmd/pki

## Overview

Developer PKI generator CLI (`package main`) that creates a self-signed ECDSA P-256 dev root CA, a gateway server certificate (`ServerAuth`), and an agent client certificate (`ClientAuth`) carrying a Zenvora SPIFFE SAN URI.

Source file: [main.go](./main.go).

## Interface

- **CLI Flags** (`[main.go:main]`):
  - `--out-dir` (default `"deploy/certs"`) — output directory for generated PEM certificate and key pairs.
  - `--tenant-id` (default `"00000000-0000-0000-0000-000000000001"`) — UUID embedded in the agent SPIFFE SAN URI.
  - `--host-id` (default `"dev-host-01"`) — host identifier embedded in the agent SPIFFE SAN URI and CN (`agent-<host-id>`).
- **Generated Artifacts** (`[main.go:writeCertAndKey]`):
  - `ca.crt` / `ca.key` — self-signed root CA (`Zenvora Dev Root CA`, validity `-5m` to `+365d`).
  - `gateway.crt` / `gateway.key` — server cert (`zenvora-gateway`, DNS `localhost`/`gateway`, IPs `127.0.0.1`/`::1`, validity `-5m` to `+90d`).
  - `agent.crt` / `agent.key` — client cert with URI `spiffe://zenvora/tenant/<tenant-id>/host/<host-id>` (validity `-5m` to `+90d`).

## Invariants

- `[main.go:main]`: `--tenant-id` must parse as a valid UUID (`uuid.Parse`) and `--host-id` must be non-empty; otherwise exits with `log.Fatalf`.
- `[main.go:main]`: CA certificate sets `BasicConstraintsValid: true`, `IsCA: true`, and `MaxPathLenZero: true`.
- `[main.go:randomSerial]`: certificate serial numbers are cryptographically random 128-bit integers (`crypto/rand`).
- `[main.go:writeCertAndKey]`: certificates are written with mode `0o644` and EC private keys with mode `0o600` (PEM block `EC PRIVATE KEY`).

## Side Effects

- `[main.go:main]`: creates `--out-dir` (`os.MkdirAll` with `0o755`) and writes/overwrites `ca.crt`, `ca.key`, `gateway.crt`, `gateway.key`, `agent.crt`, and `agent.key` on disk.
- `[main.go:main]`: logs a summary line via `log.Printf` (no private key material logged).

## Verification

- Windows (PowerShell): `cd gateway; go test ./...`
- Linux / CI: `cd gateway && go test ./...`
