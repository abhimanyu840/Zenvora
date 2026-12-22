# SSH Collector (`internal/ssh`)

## Overview

Polls Linux/Unix hosts over SSH using `golang.org/x/crypto/ssh` (behind a testable `SSHRunner` interface), executes `cat /proc/loadavg /proc/meminfo`, and emits `ssh.cpu.load1` and `ssh.memory.utilization` gauge samples in an `ingestv1.Envelope`.

## Interface

- [`SSHRunner`](collector.go) (`collector.go:SSHRunner`) — Interface `Run(ctx context.Context, addr string, cfg *gossh.ClientConfig, cmd string) (string, error)`.
- [`CryptoSSHRunner`](collector.go) (`collector.go:CryptoSSHRunner`) — Default implementation dialing TCP with context, performing SSH handshake, opening a session, and running `session.Output(cmd)`.
- [`Target`](collector.go) (`collector.go:Target`) — Target configuration (`TenantID`, `SiteID`, `TargetID`, `Host`, `Port`, `SecretRef`, `AllowInsecureHostKey`).
- [`Collector`](collector.go), [`NewCollector`](collector.go), [`Collector.Collect`](collector.go) (`collector.go:Collect`) — Emits `ssh.cpu.load1` (`unit: "1"`) and `ssh.memory.utilization` (`unit: "percent"`) gauge samples labeled with `collector="ssh"` and `site_id`.

## Invariants

- Returns immediately if `ctx.Err() != nil`; `TenantID` and `TargetID` must be non-empty after trimming (`collector.go:Collect`).
- Port defaults to `22` when `target.Port == 0` (`collector.go:Collect`).
- Credentials require non-empty `username` and at least one of `private_key` (PEM) or `password` (`collector.go:buildClientConfig`).
- Host key verification requires `known_host_key` (pinned via `gossh.FixedHostKey`) unless `AllowInsecureHostKey == true` (`collector.go:buildClientConfig`).
- Client dial/handshake timeout is `15s` (`collector.go:buildClientConfig`).
- `parseProcOutput` requires a non-empty `/proc/loadavg` first field and `MemTotal > 0` in `/proc/meminfo`; uses `MemAvailable`, falling back to `MemFree` if `MemAvailable` is absent (`collector.go:parseProcOutput`).

## Side Effects

- Calls `c.creds.GetSecret(ctx, target.TenantID, target.SecretRef)` (`collector.go:Collect`).
- Opens TCP/SSH connections to `<Host>:<Port>` and executes `cat /proc/loadavg /proc/meminfo` (`collector.go:CryptoSSHRunner.Run`, `collector.go:Collect`).

## Verification

- Windows (PowerShell): `cd collectors; go test ./...`
- Linux/CI: `cd collectors && go test ./...`
