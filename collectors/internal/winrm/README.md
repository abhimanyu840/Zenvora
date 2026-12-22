# winrm

## Overview

Polls Windows hosts over WinRM using tenant-scoped credentials from `vault.CredentialProvider`, executes a PowerShell CIM query for CPU and memory utilization, and emits an `ingestv1.Envelope` containing `MetricBatch` gauge samples.

File: [collector.go](./collector.go).

## Interface

- **Runner Abstraction:**
  - `WinRMRunner` (`Run(ctx context.Context, host string, port int, useTLS, insecure bool, user, pass, cmd string) (stdout, stderr string, exitCode int, err error)`) `[collector.go:WinRMRunner]`
  - `MasterzenRunner` (`Timeout time.Duration`) `[collector.go:MasterzenRunner]`
  - `(*MasterzenRunner).Run(...)` `[collector.go:Run]`
- **Target & Collector:**
  - `Target` (`TenantID`, `SiteID`, `TargetID`, `Host`, `Port`, `UseTLS`, `Insecure`, `SecretRef`) `[collector.go:Target]`
  - `Collector` `[collector.go:Collector]`
  - `NewCollector(creds vault.CredentialProvider, runner WinRMRunner) *Collector` `[collector.go:NewCollector]`
  - `(*Collector).Collect(ctx context.Context, target Target) (*ingestv1.Envelope, error)` `[collector.go:Collect]`

## Invariants

- **Context & identity checks:** `Collect` returns `ctx.Err()` immediately if canceled and requires non-empty trimmed `TenantID` and `TargetID` `[collector.go:Collect]`.
- **Required credentials:** `Collect` requires non-empty `username` and `password` entries in the Vault secret returned for `(target.TenantID, target.SecretRef)` `[collector.go:Collect]`.
- **Default port & timeout:** When `target.Port == 0`, `Collect` selects `5986` if `UseTLS` is true and `5985` otherwise `[collector.go:Collect]`. `NewCollector` defaults a nil `runner` to `&MasterzenRunner{Timeout: 30 * time.Second}`, and `MasterzenRunner.Run` defaults non-positive `Timeout` to `30s` `[collector.go:NewCollector]`, `[collector.go:Run]`.
- **Exit code & payload contract:** `Collect` fails on non-zero `exitCode` or invalid JSON output for `cimPayload` (`cpu_percent`, `total_kb`, `free_kb`). `winrm.memory.utilization` is calculated as `((total_kb - free_kb) / total_kb) * 100.0` only when `total_kb > 0` (otherwise `0`) `[collector.go:Collect]`.
- **Emitted envelope shape:** Emits `SchemaVersion: 1`, `TenantId: target.TenantID`, `HostId: target.TargetID`, and two `METRIC_KIND_GAUGE` samples (`winrm.cpu.utilization`, `winrm.memory.utilization`, unit `"percent"`) labeled with `collector: "winrm"` and `site_id: target.SiteID` `[collector.go:Collect]`.

## Side Effects

- Fetches tenant credentials from `vault.CredentialProvider.GetSecret` `[collector.go:Collect]`.
- Executes remote PowerShell CIM commands (`Get-CimInstance Win32_OperatingSystem`, `Win32_Processor`) over WinRM HTTP/HTTPS via `github.com/masterzen/winrm` `[collector.go:Run]`, `[collector.go:Collect]`.

## Verification

- Windows (PowerShell): `cd collectors; go test ./...`
- Linux/CI: `cd collectors && go test ./...`
