# gateway/cmd/pki

## Overview

PKI generator CLI (`package main`) that manages an ECDSA P-256 root CA, gateway server certificates (`ServerAuth`), and distinct agent/site-collector client certificates (`ClientAuth`) carrying Zenvora SPIFFE SAN URIs. Supports both non-destructive hosted issuance modes (`init`, `gateway`, `client`) and the legacy single-shot dev mode (`all`).

Source file: [main.go](./main.go). Tests: [main_test.go](./main_test.go).

> `[HUMAN REVIEW]`: Security-sensitive PKI issuance (`ADR-002`, `D-58-08`). Human security review is required before production use and is deferred to [real-server-validation-register.md](../../docs/validation/real-server-validation-register.md).

## Interface

- **CLI Flags** (`[main.go:run]`):
  - `--mode` (default `"all"`) — issuance mode:
    - `all` — legacy dev-only mode; regenerates `ca`, `gateway`, and `agent` certificates in `--out-dir` (always overwrites `ca.key`).
    - `init` — creates a new root CA (`ca.crt` / `ca.key`) in `--ca-dir` (defaults to `--out-dir`). Refuses to overwrite an existing `ca.key` unless `--force` is set.
    - `gateway` — loads existing CA from `--ca-dir` and issues `gateway.crt` / `gateway.key` (`ExtKeyUsageServerAuth`) into `--out-dir`. Requires at least one `--dns-names` or `--ip-addrs` entry.
    - `client` — loads existing CA from `--ca-dir` and issues `<client-name>.crt` / `<client-name>.key` (`ExtKeyUsageClientAuth`) into `--out-dir` with SPIFFE URI `spiffe://zenvora/tenant/<tenant-id>/host/<host-id>`.
  - `--out-dir` (default `"deploy/certs"`) — output directory for generated PEM certificate and key pairs.
  - `--ca-dir` (default `""`, falls back to `--out-dir`) — directory holding `ca.crt` and `ca.key`.
  - `--days` (default `0`) — certificate validity in days (`0` uses defaults: `365` days for CA, `90` days for gateway/client leaf). Must not be negative.
  - `--dns-names` (default `""`) — comma-separated DNS SANs for the gateway certificate (defaults to `localhost,gateway` in `all` mode when both `--dns-names` and `--ip-addrs` are empty).
  - `--ip-addrs` (default `""`) — comma-separated IP SANs for the gateway certificate (defaults to `127.0.0.1,::1` in `all` mode when both `--dns-names` and `--ip-addrs` are empty).
  - `--client-name` (default `""`) — required plain basename for client certificate files (`<client-name>.crt` / `<client-name>.key`) in `client` mode.
  - `--tenant-id` (default `"00000000-0000-0000-0000-000000000001"`) — UUID embedded in the client SPIFFE SAN URI.
  - `--host-id` (default `"dev-host-01"`) — host identifier embedded in the client SPIFFE SAN URI (convention: `collector-<site-id>` for site collectors).
  - `--force` (default `false`) — allows `init` mode to overwrite an existing `ca.key`.
- **Generated Artifacts** (`[main.go:writeCertAndKey]`):
  - `ca.crt` / `ca.key` — self-signed root CA (`Zenvora Dev Root CA`, validity `-5m` to `+365d` default).
  - `gateway.crt` / `gateway.key` — server cert (`zenvora-gateway`, `ServerAuth`, configured DNS/IP SANs, validity `-5m` to `+90d` default).
  - `<client-name>.crt` / `<client-name>.key` (or `agent.crt` / `agent.key` in `all` mode) — client cert (`ClientAuth`) with URI `spiffe://zenvora/tenant/<tenant-id>/host/<host-id>` (validity `-5m` to `+90d` default).

## Invariants

- `[main.go:run]`: `--days` must be `>= 0`; `--mode` must be one of `all`, `init`, `gateway`, `client`.
- `[main.go:run]`: `--tenant-id` must parse as a valid UUID (`uuid.Parse`) and `--host-id` must be non-empty in `client` and `all` modes.
- `[main.go:validateClientName]`: `--client-name` must be a non-empty plain basename with no path separators (`/` or `\`) or `..`.
- `[main.go:parseGatewaySANs]`: `gateway` mode requires at least one valid DNS name or IP address; invalid IP strings fail fast.
- `[main.go:issueCA]`: non-destructive guard — `init` mode refuses to overwrite an existing `ca.key` unless `--force` is passed. CA certificate sets `BasicConstraintsValid: true`, `IsCA: true`, and `MaxPathLenZero: true`.
- `[main.go:loadCA]`: loaded CA certificate must have `IsCA == true` and a valid EC private key.
- `[main.go:randomSerial]`: certificate serial numbers are cryptographically random 128-bit integers (`crypto/rand`).
- `[main.go:writeCertAndKey]`: certificates are written with mode `0644` and EC private keys with mode `0600` (PEM block `EC PRIVATE KEY`).

## Side Effects

- `[main.go:issueCA]`, `[main.go:run]`: creates CA and output directories with `os.MkdirAll(..., 0o700)`.
- `[main.go:writeCertAndKey]`: writes certificate (`0644`) and private key (`0600`) PEM files on disk.
- `[main.go:run]`: logs a summary line via `log.Printf` (no private key material logged).

## Verification

- Windows (PowerShell): `go -C gateway test -v -count=1 ./cmd/pki/...; go -C gateway vet ./cmd/pki/...`
- Linux / CI: `cd gateway && go test -v -count=1 ./cmd/pki/... && go vet ./cmd/pki/...` (executes POSIX `0600`/`0644` mode assertions skipped on Windows)
