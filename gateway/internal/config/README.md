# gateway/internal/config

## Overview

gRPC `zenvora.ingest.v1.ConfigServiceServer` implementation (`package config`) serving per-host JSON agent configuration with mTLS SPIFFE SAN authorization and SHA-256 ETag conditional responses.

Source file: [server.go](./server.go).

## Interface

- `[server.go:Provider]` — interface `GetConfig(ctx context.Context, tenantID, hostID string) ([]byte, error)`.
- `[server.go:Server]` — embeds `ingestv1.UnimplementedConfigServiceServer`.
- `[server.go:NewServer]` — constructs `*Server` with `provider` (defaults to `defaultProvider` returning `schema_version: 1`, `scrape_interval_seconds: 15`, `collect_logs: true`).
- `[server.go:Server.PullConfig]` — handles `PullConfigRequest` and returns `PullConfigResponse` (`Unchanged`, `Etag`, `ConfigJson`).

## Invariants

- `[server.go:Server.PullConfig]`: rejects nil requests with `codes.InvalidArgument`.
- `[server.go:Server.PullConfig]`: requires verified mTLS peer certificate chain with valid `spiffe://zenvora/tenant/<uuid>/host/<host_id>` SAN parsed via `auth.ParseSpiffeSAN` (`codes.Unauthenticated`).
- `[server.go:Server.PullConfig]`: enforces exact match between request `tenant_id`/`host_id` and SAN identity (`codes.PermissionDenied`).
- `[server.go:Server.PullConfig]`: computes `etag` as lowercase hex SHA-256 of `cfgBytes`; when `req.GetCurrentEtag()` matches, returns `Unchanged: true` and omits `ConfigJson`.

## Side Effects

- `[server.go:Server.PullConfig]`: invokes `s.provider.GetConfig(ctx, sanTenantID, sanHostID)`. No filesystem or network I/O when using `defaultProvider`.

## Verification

- Windows (PowerShell): `cd gateway; go test ./...`
- Linux / CI: `cd gateway && go test ./...`
