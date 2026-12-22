# Autodiscovery (`internal/autodiscovery`)

## Overview

Bounded, SSRF-guarded site-local auto-discovery engine and fail-closed policy validator. It expands allowlisted IPv4 CIDRs (excluding denied and always-blocked prefixes), probes targets under strict concurrency/RPS/time budgets, matches device fingerprints against signed universal packs, emits discovered entities (defaulting to `discovered_staged`) and `observed` topology edge hints.

## Interface

### Constants (`policy.go`)

- `MaxTargetsPerRun` (`4096`), `MaxConcurrency` (`64`), `MaxRequestsPerSecond` (`200`), `MaxRunSeconds` (`3600`), `MinRunSeconds` (`10`), `MaxAutoEnrollPerRun` (`500`), `MaxAllowlistedCIDRs` (`64`), `MaxDeniedCIDRs` (`64`), `MaxProbesPerPolicy` (`8`), `SupportedSchemaVer` (`"1.0.0"`), `DefaultOnboardingState` (`"discovered_staged"`).

### Types & Functions

- [`Policy`](policy.go) (`policy.go:Policy`) — Mirrors `contracts/v1/autodiscovery-policy.v1.schema.json`, containing `Scope`, `SSRFGuard`, `ProbeSpec`, `PackMatching`, `TopologyDiscovery`, `Onboarding`, `Schedule`, and `Budgets`.
- [`Policy.Validate`](policy.go) (`policy.go:Validate`) — Validates schema version, required IDs, SSRF guard flags, CIDR bounds/IPv4 format, probe port/timeout/secret_ref rules, `require_signed_pack`, `provenance_kind`, onboarding state, and budget ranges.
- [`ExpandAllowlistedTargets`](policy.go) (`policy.go:ExpandAllowlistedTargets`) — Expands `scope.AllowlistedCIDRs`, removes `scope.DeniedCIDRs` and always-blocked prefixes, deduplicates IPs, and caps output at `maxTargets`.
- [`ObservedNeighbor`](engine.go), [`ProbeOutput`](engine.go), [`Prober`](engine.go) (`engine.go:Prober`) — Abstraction for protocol probing against a `netip.Addr`.
- [`DiscoveredEntity`](engine.go), [`ObservedEdge`](engine.go), [`RunResult`](engine.go) (`engine.go:RunResult`) — Output types emitted by `Engine.Run`.
- [`Engine`](engine.go), [`NewEngine`](engine.go) (`engine.go:NewEngine`) — Creates an `Engine` with `HTTPProber` and the supplied `vault.CredentialProvider`.
- [`HTTPProber`](engine.go), [`HTTPProber.Probe`](engine.go) (`engine.go:Probe`) — Default prober supporting `https_api` and `redfish` over HTTPS using `restapi.NewSSRFClient` with redirects disabled.
- [`Engine.Run`](engine.go) (`engine.go:Run`) — Executes the bounded discovery run across expanded targets using `ratelimit.TargetLimiter` and `universalpack.MatchDevice`.

## Invariants

- Policy validation fails closed unless `schema_version == "1.0.0"`, `ssrf_guard.dns_pinning == true`, `block_loopback == true`, `block_link_local == true`, `block_multicast == true`, `allow_redirects == false`, `pack_matching.require_signed_pack == true`, and `topology_discovery.provenance_kind == "observed"` (`policy.go:Validate`).
- Only IPv4 CIDRs are supported in `allowlisted_cidrs` and `denied_cidrs`; `169.254.0.0/16`, `127.0.0.0/8`, `224.0.0.0/4`, and `0.0.0.0/8` are unconditionally excluded by `alwaysBlockedPrefixes` (`policy.go:alwaysBlockedPrefixes`, `policy.go:parseIPv4Prefix`, `policy.go:ExpandAllowlistedTargets`).
- `secret_ref` rejects `..`, `\x00`, and `\` (`policy.go:validateSecretRef`).
- Probe ports must be `1..65535` and `timeout_ms` must be `100..10000` (`policy.go:Validate`).
- Budgets are bounded: `1 <= MaxTargetsPerRun <= 4096`, `1 <= MaxConcurrency <= 64`, `1 <= MaxRequestsPerSecond <= 200`, `10 <= MaxRunSeconds <= 3600`, `0 <= AutoEnrollMaxPerRun <= 500` (`policy.go:Validate`).
- `HTTPProber.Probe` only permits `https_api` and `redfish`, forces `AllowHTTP: false`, pins DNS via `restapi.NewSSRFClient`, overrides `CheckRedirect` to always return `restapi.ErrSSRFBlocked`, and discards at most `4096` bytes of the response body (`engine.go:Probe`).
- When `policy.PackMatching.RequireSignedPack` is true, packs with `Signature == nil` are filtered out before matching (`engine.go:Run`).
- `onboarding.default_state == "active"` is rejected unless `auto_enroll_enabled == true`; runtime auto-enrollment enforces `require_pack_match`, `auto_enroll_entity_families`, and `auto_enroll_max_per_run` (`policy.go:Validate`, `engine.go:Run`).
- Observed edges are always emitted with `ProvenanceKind: "observed"` (`engine.go:Run`).

## Side Effects

- Performs outbound HTTPS `GET https://<ip>:<port>/` requests (with optional `Authorization: Bearer` header) via `HTTPProber.Probe` (`engine.go:Probe`).
- Queries `Engine.Creds.GetSecret(runCtx, policy.TenantID, *spec.SecretRef)` when a probe specifies `SecretRef` (`engine.go:Run`).
- Spawns up to `policy.Budgets.MaxConcurrency` worker goroutines bounded by `context.WithTimeout` for `MaxRunSeconds` (`engine.go:Run`).

## Verification

- Windows (PowerShell): `cd collectors; go test ./...`
- Linux/CI: `cd collectors && go test ./...`
