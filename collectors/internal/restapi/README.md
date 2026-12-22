# REST / Redfish API Collector (`internal/restapi`)

## Overview

Universal HTTP/JSON polling collector for REST, Redfish, and Swordfish APIs driven by declarative `mapper.Profile` definitions. It provides connect-time SSRF protection with DNS pinning and redirect re-validation (`ssrf.go`), Vault-backed static and dynamic authentication with single-flight deduplication and account-lockout protection (`auth.go`), bounded pagination (`collector.go`), and control-plane profile/target synchronization (`sync.go`).

## Interface

### SSRF Guard (`ssrf.go`)

- Constants: `DefaultRequestTimeout` (`15s`), `DefaultMaxResponseBytes` (`16 MiB`), `DefaultMaxRedirects` (`5`).
- Error: `ErrSSRFBlocked`.
- Types & Functions: [`SSRFPolicy`](ssrf.go), [`ValidateAndResolveURL`](ssrf.go) (`ssrf.go:ValidateAndResolveURL`), [`NewSSRFClient`](ssrf.go) (`ssrf.go:NewSSRFClient`).

### Auth Manager (`auth.go`)

- Errors: `ErrCredentialError`, `ErrAuthBackoff`.
- Types & Functions: [`AuthOptions`](auth.go), [`AuthManager`](auth.go), [`NewAuthManager`](auth.go) (`auth.go:NewAuthManager`), `JarFor`, `Invalidate`, `ResetLockout`, `Apply`, `ApplyWithOptions`, `Logout`.
- Supported `AuthConfig.Type` values: `""`/`"none"`, `"basic"`, `"bearer_static"`, `"session_login"`, `"oauth2_client_credentials"`.

### Collector (`collector.go`)

- Error: `ErrAsyncJobUnsupported` (`202 Accepted`).
- Types & Functions: [`Target`](collector.go), [`Collector`](collector.go), [`NewCollector`](collector.go) (`collector.go:NewCollector`), [`Collector.Collect`](collector.go) (`collector.go:Collect`).

### Control-Plane Syncer (`sync.go`)

- Types & Functions: [`ControlPlaneSyncer`](sync.go), [`NewControlPlaneSyncer`](sync.go) (`sync.go:NewControlPlaneSyncer`), [`ControlPlaneSyncer.FetchTargets`](sync.go) (`sync.go:FetchTargets`).

## Invariants

- SSRF checks require scheme `https` unless `AllowHTTP == true`; reject empty hosts, loopback (unless `AllowLoopbackForTest == true`), link-local unicast/multicast, multicast, unspecified IPs, and private IPs unless `AllowPrivate == true` (`ssrf.go:ValidateAndResolveURL`, `ssrf.go:checkIPAllowed`).
- `NewSSRFClient` enforces `MinVersion: tls.VersionTLS12`, dials resolved validated IPs directly (preventing DNS rebinding TOCTOU), re-validates every redirect URL, and caps redirects at `MaxRedirects` (values `<= 0` normalize to `DefaultMaxRedirects = 5`) (`ssrf.go:normalized`, `ssrf.go:NewSSRFClient`).
- `AuthManager.ApplyWithOptions` enforces single-flight deduplication per `<tenant_id>:<site_id>:<target_id>`, defaults session TTL to `10m`, refreshes at `RefreshFraction` (default `0.80`), escalates backoff (`5m`, `15m`, `60m`), and sets `ErrCredentialError` lockout after `MaxAuthFailures` (default `3`) consecutive `401`/`403` login responses until `ResetLockout` is called (`auth.go:ApplyWithOptions`, `auth.go:recordAuthFailureLocked`, `auth.go:checkLockoutLocked`).
- `fetchDynamicToken` validates `login_path` via `ValidateAndResolveURL`, restricts `LoginMethod` to `GET` or `POST`, and caps auth response reads at `1 MiB` (`auth.go:fetchDynamicToken`).
- `redactSensitiveErr` replaces secret values, tokens, echoed headers, and cookie values of length `>= 4` with `[REDACTED]` while preserving `ErrSSRFBlocked` and `ErrCredentialError` wrapping (`auth.go:redactSensitiveErr`).
- `Collector.Collect` caps pagination at `defaultMaxPages = 25` and `hardMaxPages = 100`, detects visited URL cycles, strips `Host` and `Content-Length` from custom `RequestHeaders`, applies auth after custom headers, enforces `MaxResponseBytes` (`16 MiB` default), retries once after token invalidation on `401` for dynamic auth types, and returns `ErrAsyncJobUnsupported` on `202 Accepted` (`collector.go:Collect`, `collector.go:fetchPageWithAuthRetry`).
- `next_link` pagination rejects URLs whose scheme or host differs from `target.BaseURL` (`collector.go:computeNextPageURL`).
- `Collector` caches up to `1024` compiled `mapper.CompiledProfile` entries; on reaching capacity it clears the cache (`collector.go:getCompiled`).
- `ControlPlaneSyncer.FetchTargets` returns `nil, nil` when `BaseURL` or `APIToken` is empty, skips disabled targets or targets without a matching profile, and caps API response reads at `8 MiB` (`sync.go:FetchTargets`, `sync.go:getJSON`).

## Side Effects

- Resolves DNS and performs outbound HTTPS/HTTP requests against targets, login endpoints, and logout endpoints (`ssrf.go:NewSSRFClient`, `collector.go:fetchPageWithAuthRetry`, `auth.go:fetchDynamicToken`, `auth.go:Logout`).
- Fetches tenant secrets from `vault.CredentialProvider` (`auth.go:ApplyWithOptions`).
- Maintains in-memory token cache, cookie jars, in-flight call map, lockout state (`auth.go:AuthManager`), and compiled mapper cache (`collector.go:Collector`).
- Calls control-plane endpoints `GET /api/v1/telemetry/profiles` and `GET /api/v1/telemetry/targets` with Bearer token (`sync.go:FetchTargets`).

## Verification

- Windows (PowerShell): `cd collectors; go test ./...`
- Linux/CI: `cd collectors && go test ./...`
