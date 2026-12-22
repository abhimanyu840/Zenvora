# Kubernetes Collector (`internal/k8s`)

## Overview

Polls Kubernetes API servers (`/api/v1/nodes` and `/api/v1/pods`) using Bearer token authentication from `vault.CredentialProvider` and optional custom CA PEM, emitting cluster capacity and readiness gauge metrics in an `ingestv1.Envelope`.

## Interface

- [`Target`](collector.go) (`collector.go:Target`) — Target configuration (`TenantID`, `SiteID`, `TargetID`, `APIServer`, `SecretRef`, `Insecure`).
- [`Collector`](collector.go), [`NewCollector`](collector.go) (`collector.go:NewCollector`) — Creates a collector with a `vault.CredentialProvider` and optional custom `*http.Client`.
- [`Collector.Collect`](collector.go) (`collector.go:Collect`) — Fetches credentials, requests `/api/v1/nodes` and `/api/v1/pods`, counts `Ready=True` nodes and `Running` pods, and returns an `ingestv1.Envelope` containing gauge samples `k8s.nodes.total`, `k8s.nodes.ready`, `k8s.pods.total`, and `k8s.pods.running` (`unit: "count"`, labels `collector="k8s"`, `site_id`).

## Invariants

- Returns immediately if `ctx.Err() != nil` (`collector.go:Collect`).
- `TenantID`, `TargetID`, and `APIServer` must be non-empty after trimming (`collector.go:Collect`).
- Credentials must provide non-empty `bearer_token` or fallback `token` (`collector.go:Collect`).
- Default HTTP client enforces `MinVersion: tls.VersionTLS12` and `Timeout: 15s`; `InsecureSkipVerify` is only set when `target.Insecure` is true (`collector.go:clientFor`).
- If `creds["ca_pem"]` is present, it must parse into an `x509.CertPool` or an error is returned (`collector.go:clientFor`).
- HTTP responses outside `200..299` return an error; response bodies are capped at `8 MiB` via `io.LimitReader` (`collector.go:getJSON`).
- Output envelope sets `SchemaVersion: 1`, `TenantId: target.TenantID`, `HostId: target.TargetID` (`collector.go:Collect`).

## Side Effects

- Calls `c.creds.GetSecret(ctx, target.TenantID, target.SecretRef)` (`collector.go:Collect`).
- Executes outbound HTTP `GET` requests to `<APIServer>/api/v1/nodes` and `<APIServer>/api/v1/pods` with `Authorization: Bearer <token>` (`collector.go:Collect`, `collector.go:getJSON`).

## Verification

- Windows (PowerShell): `cd collectors; go test ./...`
- Linux/CI: `cd collectors && go test ./...`
