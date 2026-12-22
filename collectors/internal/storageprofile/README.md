# storageprofile

## Overview

Defines the `zenvora/storage-profile/v1` declarative storage profile pack schema, strict structural validation, read-only segment-aware allowlist matching, and detached Ed25519 signature verification before JSON decoding.

Files: [loader.go](./loader.go), [spec.go](./spec.go).

## Interface

- **Loader:**
  - `ErrInvalidSignature` `[loader.go:ErrInvalidSignature]`
  - `LoaderOptions` (`DevAllowUnsigned bool`) `[loader.go:LoaderOptions]`
  - `LoadSignedPack(raw []byte, sig []byte, trustedKeys []ed25519.PublicKey, opts LoaderOptions) (*ProfilePack, error)` `[loader.go:LoadSignedPack]`
- **Constants & Budget Ceilings:**
  - `APIVersion = "zenvora/storage-profile/v1"` `[spec.go:APIVersion]`
  - `MaxCallsCeiling = 5000`, `MaxSecondsCeiling = 300`, `MaxFanoutCeiling = 128`, `MaxPagesCeiling = 100`, `MaxBytesCeiling = 16777216` (16 MiB) `[spec.go:MaxCallsCeiling]`
- **Schema Types:**
  - `ProfilePack`, `AuthSpec`, `LoginSpec`, `OAuth2Spec`, `ExtractSpec`, `TokenExtract`, `CSRFExtract`, `ApplySpec`, `LogoutSpec`, `VersionProbeSpec`, `AllowlistEntry`, `Budgets`, `PaginationSpec`, `HTTPRequest`, `AsyncJobSpec`, `EmitSpec`, `PipelineStep` `[spec.go:ProfilePack]`
- **Validation & Authorization Methods:**
  - `(*ProfilePack).Validate() error` `[spec.go:Validate]`
  - `(*ProfilePack).Permits(method, path string) bool` `[spec.go:Permits]`

## Invariants

- **Verify before parse (ST-15):** `LoadSignedPack` verifies the detached Ed25519 signature over the exact raw bytes via `verifyPackSignature` before decoding JSON; empty signatures fail unless `LoaderOptions.DevAllowUnsigned` is `true`, and non-empty signatures must have length `ed25519.SignatureSize` and verify against a trusted key of length `ed25519.PublicKeySize` `[loader.go:verifyPackSignature]`, `[loader.go:LoadSignedPack]`.
- **Strict JSON decoding:** `LoadSignedPack` enables `DisallowUnknownFields()` and requires `io.EOF` on a second `Decode` call to reject trailing content `[loader.go:LoadSignedPack]`.
- **Enum & format constraints:** `Validate` enforces `apiVersion`, `packIDRe` (`^[a-z0-9][a-z0-9-]*$`), `stepIDRe` (`^[a-z0-9][a-z0-9_-]*$`), non-empty `Vendor`/`Product`, unique step IDs, non-empty `Allowlist` and `Pipeline`, and valid enums for `source_level` (`array`/`manager`), `status` (`experimental`/`supported`/`deprecated`), `auth.type` (`none`/`basic`/`bearer_static`/`session_login`/`oauth2_client_credentials`/`client_cert`), `pagination.type` (`none`/`offset`/`cursor`/`next_link`/`page_token`), step `type` (`request`/`paginate`/`foreach`/`async_job`/`join`/`map`/`derive`/`emit`), and `emit.kind` (`array`/`pool`/`port`/`access_group`/`initiator`/`volume`/`mapping`/`path`/`metric`/`health`) `[spec.go:Validate]`.
- **Auth endpoint constraints:** `session_login` requires `Login` with `GET`/`POST` and safe absolute path; `oauth2_client_credentials` requires `OAuth2` with `POST` and safe absolute path; optional `Logout` requires `DELETE`/`POST` and safe absolute path; optional `VersionProbe` requires `GET`, safe absolute path, and non-empty `VersionPath` `[spec.go:validateAuth]`.
- **Read-only allowlist & traversal protection:** Allowlist entries must have `Method` in `GET`/`POST`/`HEAD`, safe absolute `Path`, and `Reads == true` `[spec.go:validateAllowlist]`. `Permits` strips query/fragment, rejects paths failing `isSafeAbsolutePath` (missing leading `/`, `\x00`, `\`, `.`, `..`, percent-encoded equivalents, unescaped `/`/`\`/`\x00`, or invalid escapes), and matches segment-by-segment where `{param}` matches exactly one non-empty segment `[spec.go:Permits]`, `[spec.go:isSafeAbsolutePath]`, `[spec.go:segmentsMatch]`.
- **Allowlist coverage:** Every `request`, `foreach`, and `async_job` (`submit`, `status`, `result`, and optional `abort`) HTTP call must be permitted by `Permits` `[spec.go:Validate]`.
- **Hard budget bounds:** All five budget fields (`MaxCalls`, `MaxSeconds`, `MaxFanout`, `MaxPages`, `MaxBytes`) must be within `[1, ceiling]`; optional `step.MaxFanout` and `pagination.MaxPages` must be `0` or within `[1, ceiling]` `[spec.go:validateBudgets]`, `[spec.go:validatePagination]`.

## Side Effects

None.

## Verification

- Windows (PowerShell): `cd collectors; go test ./...`
- Linux/CI: `cd collectors && go test ./...`
