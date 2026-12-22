# gateway/internal/jsoningest

## Overview

HTTP handler and PostgreSQL profile resolver (`package jsoningest`) for generic and profile-mapped Universal JSON metric ingestion (`POST /api/v1/ingest/json` and `/api/v1/ingest/json/{profile_or_slug}`). Delegates flattening and CEL profile evaluation to `github.com/abhimanyu840/Zenvora/mapper`.

Source files: [handler.go](./handler.go), [store.go](./store.go).

## Interface

- **HTTP Handler (`handler.go`)**
  - `[handler.go:DefaultMaxJSONBytes]` (`16 << 20`, 16 MiB), `[handler.go:MaxIdempotencyKeyLen]` (`128`), `[handler.go:ingestJSONPrefix]` (`"/api/v1/ingest/json"`).
  - `[handler.go:Handler]`, `[handler.go:NewHandler]`.
  - `[handler.go:Handler.SetBudgetLimiter]`, `[handler.go:Handler.SetMaxBodyBytes]`, `[handler.go:Handler.SetRejectCallback]` (profile `"json"`).
  - `[handler.go:Handler.RegisterHTTP]` — mounts `/api/v1/ingest/json` and `/api/v1/ingest/json/`.
  - `[handler.go:Handler.ServeHTTP]` — returns `202 Accepted` with `{"accepted": <n>, "batches": <m>, "warnings"?: [...]}`.
- **Profile Resolver (`store.go`)**
  - `[store.go:ErrProfileNotFound]`.
  - `[store.go:ProfileResolver]` — interface `ResolveProfile(ctx context.Context, tenantID, key string) (*mapper.CompiledProfile, error)`.
  - `[store.go:PostgresProfileResolver]`, `[store.go:NewPostgresProfileResolver]`, `[store.go:PostgresProfileResolver.ResolveProfile]`.

## Invariants

- `[handler.go:Handler.ServeHTTP]`: authenticates via `h.auth.AuthenticateHTTP(r)` before acquiring per-tenant budget (`AcquireWithReason`), checking method (`POST`), validating `Idempotency-Key`, or reading body (`http.MaxBytesReader`, reporting `budget.ReasonBodySize` on `413`).
- `[handler.go:parseIdempotencyKeyHeader]`: when `Idempotency-Key` header is present, allows at most one header value, non-empty, length `<= 128`, containing only `[A-Za-z0-9-_.:/]`; otherwise returns `400`.
- `[handler.go:Handler.ServeHTTP]`: checks `h.budget.AllowCPU(id.TenantID)` before evaluating a compiled mapping profile (`429` with `budget.ReasonCPUBudget` if exhausted) and always deducts wall time via `h.budget.ConsumeCPU`.
- `[handler.go:Handler.ServeHTTP]`: resolves profile key from URL path suffix first, falling back to `?profile=` query parameter; uses `mapper.FlattenGenericJSON` when empty.
- `[handler.go:Handler.ServeHTTP]`: publishes one `ingestv1.Envelope` per non-empty host group in deterministic sorted host order, carrying `IdempotencyKey` and `SchemaVersion: 1`.
- `[store.go:PostgresProfileResolver.ResolveProfile]`: executes lookups in a read-only transaction with `SELECT set_config('app.tenant_id', $1, true)` for PostgreSQL RLS isolation; checks `json_ingest_endpoints` (requiring `enabled = true` and non-empty `profile_id`) before falling back to `telemetry_mapping_profiles` (`id::text = $1 OR name = $1`).
- `[store.go:PostgresProfileResolver.ResolveProfile]`: caches compiled profiles per `tenantID + ":" + key` for `30s` (`defaultProfileCacheTTL`); clears the entire cache when size reaches `4096` (`defaultProfileCacheMaxEntries`).

## Side Effects

- `[handler.go:Handler.ServeHTTP]`: reads HTTP request body, invokes `onReject` callback, updates CPU budget accounting, publishes envelopes to `sink.Sink`, and writes JSON HTTP responses.
- `[store.go:PostgresProfileResolver.ResolveProfile]`: queries PostgreSQL (`json_ingest_endpoints`, `telemetry_mapping_profiles`) via `*pgxpool.Pool` and mutates its `sync.RWMutex`-guarded in-memory cache.

## Verification

- Windows (PowerShell): `cd gateway; go test ./...`
- Linux / CI: `cd gateway && go test ./...`
