# Cloud Collector (`internal/cloud`)

## Overview

Multi-provider cloud polling collector supporting `aws`, `azure`, and `gcp` adapters via a pluggable `CloudAdapter` interface. Fetches per-tenant credentials from `vault.CredentialProvider` and emits canonical `ingestv1.Envelope` gauge samples for instance health and CPU utilization. The built-in default adapters currently validate required credential keys and return a single stub `InstanceMetric` (`Healthy: true`, `CPUPercent: 0`).

## Interface

- [`InstanceMetric`](collector.go) (`collector.go:InstanceMetric`) — Normalized struct with `InstanceID`, `Region`, `Healthy`, and `CPUPercent`.
- [`Target`](collector.go) (`collector.go:Target`) — Describes a cloud target (`TenantID`, `SiteID`, `TargetID`, `Provider`, `Region`, `SecretRef`).
- [`CloudAdapter`](collector.go) (`collector.go:CloudAdapter`) — Interface `Collect(ctx context.Context, target Target, creds map[string]string) ([]InstanceMetric, error)`.
- [`Collector`](collector.go), [`NewCollector`](collector.go) (`collector.go:NewCollector`) — Creates a collector seeded with default `aws`, `azure`, and `gcp` adapters, allowing case-insensitive overrides for non-nil adapters.
- [`Collector.Collect`](collector.go) (`collector.go:Collect`) — Validates context/target/provider, fetches tenant secret, invokes adapter, and returns an `ingestv1.Envelope` containing `cloud.instance.healthy` (`unit: "1"`) and `cloud.instance.cpu_utilization` (`unit: "percent"`) gauge samples labeled with `collector`, `provider`, `site_id`, `region`, and `instance_id`.

## Invariants

- Returns immediately if `ctx.Err() != nil` (`collector.go:Collect`).
- `TenantID` and `TargetID` must be non-empty after trimming (`collector.go:Collect`).
- Provider lookup is trimmed and lowercased; unknown providers return an error (`collector.go:Collect`).
- Default credential key requirements:
  - `aws`: `access_key_id`, `secret_access_key` (`collector.go:awsAdapter.Collect`).
  - `azure`: `tenant_id`, `client_id`, `client_secret` (`collector.go:azureAdapter.Collect`).
  - `gcp`: `service_account_json` (`collector.go:gcpAdapter.Collect`).
- Output envelope sets `SchemaVersion: 1`, `TenantId: target.TenantID`, `HostId: target.TargetID` (`collector.go:Collect`).

## Side Effects

- Calls `c.creds.GetSecret(ctx, target.TenantID, target.SecretRef)` (`collector.go:Collect`).
- Invokes the registered `CloudAdapter.Collect` implementation (default adapters perform no network I/O) (`collector.go:Collect`).

## Verification

- Windows (PowerShell): `cd collectors; go test ./...`
- Linux/CI: `cd collectors && go test ./...`
