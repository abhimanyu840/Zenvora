---
phase: 50-profile-packs-snmp-autodiscovery
plan: 01
subsystem: collectors/universalpack
tags: [go, ed25519, sec-15, universal-profile-pack, compat, match-rules]
status: complete
key-files:
  created:
    - collectors/internal/universalpack/spec.go
    - collectors/internal/universalpack/loader.go
    - collectors/internal/universalpack/compat.go
    - collectors/internal/universalpack/match.go
    - collectors/internal/universalpack/pack_test.go
  modified: []
decisions:
  - "Reused storageprofile/loader.go verify-before-decode Ed25519 pattern with key_id TrustStore and canonical content_sha256 verification (SEC-15)."
  - "Zero new Go dependencies added; stdlib crypto/ed25519, crypto/sha256, encoding/json, regexp only."
metrics:
  tasks: 3
  tests_passed: 9
---

# Phase 50 Plan 01: Universal Profile Pack Runtime (`universalpack`) Summary

Implemented `collectors/internal/universalpack` for `zenvora/universal-profile-pack/v1` with Ed25519 verify-before-decode (`SEC-15`), hard budget/allowlist validation, lossless `storage-profile.v1` compatibility adaptation, and deterministic `match_rules` fingerprinting.

## Files Created
- `collectors/internal/universalpack/spec.go` — `UniversalPack` structs and strict `Validate()` enforcing `cel_cost_limit <= 10000`, `max_labels <= 16`, `max_label_value_bytes <= 128`, `max_bytes <= 16 MiB`, `local_json` loopback URL + `<= 1 MiB` body cap, `ssh_command`/`winrm_query` SHA-256 `allowlist[]` (`reads: true`), and `secret_ref` path-traversal checks.
- `collectors/internal/universalpack/loader.go` — `LoadSignedPack` with `TrustStore` (`map[string]ed25519.PublicKey`), detached Ed25519 verification before `json.NewDecoder` (`DisallowUnknownFields()` + trailing-content rejection), and embedded `signature_base64` + `content_sha256` verification (`[HUMAN REVIEW]` `SEC-15`).
- `collectors/internal/universalpack/compat.go` — `FromStorageProfile` lossless adapter from `zenvora/storage-profile/v1` to `zenvora/universal-profile-pack/v1`.
- `collectors/internal/universalpack/match.go` — `MatchDevice` deterministic priority-ordered fingerprinting across all 7 `match_rules` kinds.
- `collectors/internal/universalpack/pack_test.go` — Unit tests covering valid/unsigned/tampered/unknown-`key_id`/trailing-JSON/unknown-fields, hard caps, `FromStorageProfile`, `MatchDevice`, and contract fixtures.

## Verification
- `Push-Location collectors; go test -v ./internal/universalpack/...; Pop-Location` — `PASS` (9/9 tests, 0.673s).
- `collectors/internal/storageprofile/` untouched.

## Deviations from Plan
- None.

## Self-Check: PASSED
