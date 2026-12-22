# gateway/internal/auth

## Overview

Authentication and authorization package (`package auth`) verifying mTLS client certificate SPIFFE SAN URIs and SHA-256-hashed Bearer API tokens with a bounded LRU TTL cache.

Source files: [bearer.go](./bearer.go), [mtls.go](./mtls.go).

## Interface

- **Constants & Errors**
  - `[bearer.go:ErrUnauthenticated]`, `[bearer.go:ErrAuthBackend]`.
  - `[bearer.go:defaultTokenCacheTTL]` (`60s`), `[bearer.go:minTokenCacheTTL]` (`1s`), `[bearer.go:maxTokenCacheTTL]` (`300s`), `[bearer.go:defaultTokenCacheMaxEntries]` (`10_000`), `[bearer.go:tokenCacheTTLEnvVar]` (`ZENVORA_TOKEN_CACHE_TTL_SECONDS`).
  - `[mtls.go:spiffeHost]` (`"zenvora"`).
- **Types**
  - `[bearer.go:Identity]` (`TenantID`, `HostID`, `Method` = `"mtls"` or `"bearer"`).
  - `[bearer.go:TokenVerifier]` interface (`VerifyToken(ctx, tokenHash) (tenantID string, expiresAt time.Time, ok bool, err error)`).
  - `[bearer.go:PostgresTokenVerifier]` / `[bearer.go:NewPostgresTokenVerifier]` — queries `SELECT tenant_id::text, expires_at FROM resolve_api_token($1)`.
  - `[bearer.go:AuthOption]`, `[bearer.go:WithCacheConfig]`, `[bearer.go:WithCacheTTLFromEnv]`.
  - `[bearer.go:DualAuthenticator]` / `[bearer.go:NewDualAuthenticator]`.
- **Methods & Functions**
  - `[bearer.go:DualAuthenticator.AuthenticateHTTP]` — checks verified mTLS SPIFFE SAN first, then `Authorization: Bearer <token>` using cache.
  - `[bearer.go:DualAuthenticator.AuthenticateHTTPNoCache]` — bypasses positive Bearer token cache and evicts the entry on failure, expiry, or backend error.
  - `[bearer.go:DualAuthenticator.AuthenticateGRPC]` — checks gRPC peer `VerifiedChains` SPIFFE SAN first, then `authorization` metadata Bearer token; returns gRPC `Unauthenticated` or `Internal` errors.
  - `[mtls.go:ParseSpiffeSAN]` — parses and validates `spiffe://zenvora/tenant/<uuid>/host/<host_id>` from `*x509.Certificate`.
  - `[mtls.go:AuthorizeEnvelope]` — verifies mTLS peer certificate SAN and enforces equality with `env.GetTenantId()` and `env.GetHostId()`.

## Invariants

- `[bearer.go:DualAuthenticator.authenticateHTTP]`: unauthenticated headers such as `X-Tenant-ID` are ignored; identity derives solely from verified mTLS chains or verified Bearer tokens.
- `[bearer.go:DualAuthenticator.verifyBearer]`: raw Bearer tokens are hashed with SHA-256 (`hex.EncodeToString`) before cache lookup or `TokenVerifier.VerifyToken`; expired tokens (`!expiresAt.IsZero() && !expiresAt.After(now)`) are rejected.
- `[bearer.go:DualAuthenticator.putCache]`: cache size is bounded to `maxEntries` (default `10,000`) with oldest-entry LRU eviction; `[bearer.go:tokenCacheTTLFromEnv]` clamps `ZENVORA_TOKEN_CACHE_TTL_SECONDS` to `[1s, 300s]`.
- `[bearer.go:DualAuthenticator.verifyBearer]`: when `bypassCache == true`, any failure, missing/empty tenant, expiry, or backend error evicts the hash from cache.
- `[mtls.go:ParseSpiffeSAN]`: rejects nil certificates, missing SAN URI, multiple `spiffe://zenvora` URIs, malformed path segments, invalid tenant UUIDs, or empty `host_id`.
- `[mtls.go:AuthorizeEnvelope]`: rejects missing peer info, unverified client certificate chains, nil envelopes (`InvalidArgument`), and mismatched `tenant_id` or `host_id` (`PermissionDenied`).

## Side Effects

- `[bearer.go:PostgresTokenVerifier.VerifyToken]`: executes read query `resolve_api_token($1)` against the injected `*pgxpool.Pool`.
- `[bearer.go:WithCacheTTLFromEnv]`: reads `ZENVORA_TOKEN_CACHE_TTL_SECONDS` environment variable.
- `[bearer.go:DualAuthenticator]`: mutates its mutex-guarded in-memory LRU cache map/list.

## Verification

- Windows (PowerShell): `cd gateway; go test ./...`
- Linux / CI: `cd gateway && go test ./...`
