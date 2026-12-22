# universalpack

## Overview

Defines the `zenvora/universal-profile-pack/v1` schema, strict validation, detached and embedded Ed25519 + SHA-256 signature verification, deterministic device-to-pack fingerprint matching, and lossless adaptation from legacy `zenvora/storage-profile/v1` packs.

Files: [spec.go](./spec.go), [loader.go](./loader.go), [match.go](./match.go), [compat.go](./compat.go).

## Interface

- **Schema Constants & Hard Ceilings:**
  - `APIVersion = "zenvora/universal-profile-pack/v1"`, `SchemaVersion = "1.0.0"` `[spec.go:APIVersion]`
  - `MaxCallsCeiling = 5000`, `MaxSecondsCeiling = 300`, `MaxFanoutCeiling = 128`, `MaxPagesCeiling = 100`, `MaxBytesCeiling = 16777216` (16 MiB), `MaxCELCostLimit = 10000`, `MaxLabels = 16`, `MaxLabelValueBytes = 128`, `MaxLocalJSONBodyBytes = 1048576` (1 MiB) `[spec.go:MaxCallsCeiling]`
- **Schema Types & Validation:**
  - `UniversalPack`, `MatchRule`, `Auth`, `AllowlistEntry`, `Budgets`, `Pagination`, `PipelineStep`, `SNMPSpec`, `CommandSpec`, `LocalJsonSpec`, `EmitSpec`, `TrapMapping`, `HealthRuleRef`, `LegacyStorageCompat`, `Ed25519Signature` `[spec.go:UniversalPack]`
  - `(*UniversalPack).Validate() error` `[spec.go:Validate]`
  - `(Budgets).Validate() error` `[spec.go:Validate]`
- **Signed Loader:**
  - `ErrInvalidSignature`, `ErrUntrustedKey`, `ErrContentHashMismatch` `[loader.go:ErrInvalidSignature]`
  - `TrustStore` (`map[string]ed25519.PublicKey`) `[loader.go:TrustStore]`
  - `LoaderOptions` (`DevAllowUnsigned bool`) `[loader.go:LoaderOptions]`
  - `LoadSignedPack(raw []byte, sig []byte, trustStore TrustStore, opts LoaderOptions) (*UniversalPack, error)` `[loader.go:LoadSignedPack]`
- **Device Matching:**
  - `DeviceFingerprint` (`SysObjectID`, `SysDescr`, `HTTPBanner`, `RedfishODataTypes`, `APIVersion`, `SSHUname`, `WinRMOS`) `[match.go:DeviceFingerprint]`
  - `MatchDevice(packs []*UniversalPack, fp DeviceFingerprint) (*UniversalPack, *MatchRule, bool)` `[match.go:MatchDevice]`
- **Legacy Compatibility Adapter:**
  - `LegacyStorageAdapterName = "storage-profile-v1-to-universal-v1"` `[compat.go:LegacyStorageAdapterName]`
  - `FromStorageProfile(src *storageprofile.ProfilePack, tenantID string, sig Ed25519Signature) (*UniversalPack, error)` `[compat.go:FromStorageProfile]`

## Invariants

- **Verify before parse (SEC-15):** `LoadSignedPack` verifies the detached Ed25519 signature over raw JSON bytes before decoding; empty signatures fail unless `DevAllowUnsigned` is `true`, non-empty signatures require a non-empty `TrustStore` (`ErrUntrustedKey`) and valid Ed25519 verification (`ErrInvalidSignature`) `[loader.go:verifyDetachedSignature]`, `[loader.go:LoadSignedPack]`.
- **Strict decoding & embedded signature check:** `LoadSignedPack` uses `DisallowUnknownFields()` and rejects trailing content not returning `io.EOF`. When `pack.Signature != nil && !opts.DevAllowUnsigned`, `verifyEmbeddedSignature` requires `algorithm == "ed25519"`, pinned `key_id` in `trustStore`, matching `content_sha256` over canonical JSON with the `signature` field removed, and valid Ed25519 signature over those canonical bytes `[loader.go:verifyEmbeddedSignature]`, `[loader.go:canonicalPayloadWithoutSignature]`.
- **Hard schema, budget, and path safety rules:** `Validate` enforces `schema_version`, non-empty `tenant_id`, `apiVersion`, `packIDRe` (`^[a-z0-9][a-z0-9-]{0,127}$`), semver `versionRe`, `Vendor`/`Product` length `1..128`, valid `domain`/`source_level`/`status`, `1..8` unique valid `protocols`, unique `stepIDRe` pipeline step IDs, `isSafePath` (rejects `..`, `%2e%2e`, `\x00`, `\`) on `auth.secret_ref` and `step.path`, `health_rules[].cost_limit <= MaxCELCostLimit`, and all 8 `Budgets` fields within `[1, ceiling]` `[spec.go:Validate]`, `[spec.go:isSafePath]`.
- **Step-specific execution guards:** `local_json` steps require `LoopbackURL` matching `127.0.0.1`, `localhost`, or `[::1]` and `MaxBodyBytes` in `[1, 1 MiB]`. `ssh_command` and `winrm_query` steps require `command_sha256` matching the SHA-256 hex digest of `command_template` AND a matching allowlist entry with `reads == true` and identical `protocol` and `command_sha256` `[spec.go:Validate]`, `[spec.go:hasReadAllowlistCommand]`.
- **Deterministic matching:** `MatchDevice` evaluates rules in ascending `priority` order (`1` = highest), tie-breaking by `pack_id`, skipping nil packs and ignoring patterns empty or longer than `maxMatchPatternLen` (`512`) `[match.go:MatchDevice]`, `[match.go:ruleMatches]`, `[match.go:matchBoundedRegex]`.
- **Legacy adapter clamping:** `FromStorageProfile` rejects nil `src`, maps `allowlist` entries with `protocol: "rest_pipeline"` and `reads: true`, clamps budget fields into `[1, ceiling]` via `clampPositive`, copies `ID`/`Type`/`From`/`Emit.Kind` for pipeline steps and `Auth.Type` for auth, and sets `LegacyCompat.Lossless = true` `[compat.go:FromStorageProfile]`, `[compat.go:clampPositive]`.

## Side Effects

None.

## Verification

- Windows (PowerShell): `cd collectors; go test ./...`
- Linux/CI: `cd collectors && go test ./...`
