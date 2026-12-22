# vault

## Overview

Provides the `CredentialProvider` abstraction and canonical per-tenant KV v2 path builder, with a HashiCorp Vault KV v2 implementation and an in-memory `StaticDevProvider` for local development and tests.

File: [provider.go](./provider.go).

## Interface

- **Sentinel Errors:**
  - `ErrInvalidPath` `[provider.go:ErrInvalidPath]`
  - `ErrSecretNotFound` `[provider.go:ErrSecretNotFound]`
- **Core Interface & Path Builder:**
  - `CredentialProvider` (`GetSecret(ctx context.Context, tenantID, secretRef string) (map[string]string, error)`) `[provider.go:CredentialProvider]`
  - `BuildTenantSecretPath(tenantID, secretRef string) (string, error)` `[provider.go:BuildTenantSecretPath]`
- **Vault KV v2 Provider:**
  - `VaultKV2Provider` `[provider.go:VaultKV2Provider]`
  - `NewVaultKV2Provider(addr, token, mount string) (*VaultKV2Provider, error)` `[provider.go:NewVaultKV2Provider]`
  - `NewVaultKV2ProviderFromClient(client *vaultapi.Client, mount string) (*VaultKV2Provider, error)` `[provider.go:NewVaultKV2ProviderFromClient]`
  - `(*VaultKV2Provider).String() string` `[provider.go:String]`
  - `(*VaultKV2Provider).GetSecret(ctx context.Context, tenantID, secretRef string) (map[string]string, error)` `[provider.go:GetSecret]`
- **In-Memory Dev/Test Provider:**
  - `StaticDevProvider` `[provider.go:StaticDevProvider]`
  - `NewStaticDevProvider(initial map[string]map[string]string) *StaticDevProvider` `[provider.go:NewStaticDevProvider]`
  - `(*StaticDevProvider).String() string` `[provider.go:String]`
  - `(*StaticDevProvider).Set(tenantID, secretRef string, data map[string]string) error` `[provider.go:Set]`
  - `(*StaticDevProvider).GetSecret(_ context.Context, tenantID, secretRef string) (map[string]string, error)` `[provider.go:GetSecret]`

## Invariants

- **Strict tenant-scoped path isolation:** `BuildTenantSecretPath` trims inputs, rejects empty `tenantID` or `secretRef`, rejects `/`, `\`, or `..` in `tenantID`, rejects `\`, leading/trailing `/`, empty segments, `.`, and `..` in `secretRef`, and always formats paths as `tenants/<tenant_id>/<secret_ref>` `[provider.go:BuildTenantSecretPath]`.
- **Default KV v2 mount:** `NewVaultKV2ProviderFromClient` requires a non-nil `client` and defaults blank `mount` to `"secret"` `[provider.go:NewVaultKV2ProviderFromClient]`.
- **Redacted string representations:** Both `VaultKV2Provider.String()` and `StaticDevProvider.String()` redact tokens and stored secret material `[provider.go:String]`.
- **Nil filtering & missing-secret normalization:** `VaultKV2Provider.GetSecret` returns `ErrSecretNotFound` when Vault returns `vaultapi.ErrSecretNotFound` or a nil secret/data map, skips nil map values, and converts non-string values with `fmt.Sprint` `[provider.go:GetSecret]`.
- **Concurrency & defensive copies:** `StaticDevProvider` guards its `secrets` map with `sync.RWMutex` and copies maps on initialization, `Set`, and `GetSecret` `[provider.go:NewStaticDevProvider]`, `[provider.go:Set]`, `[provider.go:GetSecret]`.

## Side Effects

- `VaultKV2Provider.GetSecret` performs outbound HTTP/HTTPS read requests to the configured HashiCorp Vault KV v2 endpoint via `vaultapi.Client` `[provider.go:GetSecret]`.
- `StaticDevProvider.Set` mutates the in-memory `secrets` map `[provider.go:Set]`.

## Verification

- Windows (PowerShell): `cd collectors; go test ./...`
- Linux/CI: `cd collectors && go test ./...`
