# Phase 45 Context — Storage Module Phase S2 (Hitachi CM Pack, Rules & OneView Import)

**Spec:** [04-storage-module.md](../../../ai-workspace/prompts/specs/04-storage-module.md) (`ST-16..ST-19`)  
**Prior Phases:** Phase 43 (S0 contracts, `00019_storage_module_s0.sql`, `path-and-capacity.v1.yaml`), Phase 44 (S1 `restapi` auth runner, `storageprofile` Ed25519 loader, `sitebuf`, `storageengine`).  
**Baseline:** `ad2a0f7` (uncommitted Phase 42/43/44 artifacts untouched by Phase 45).

## Locked Decisions
1. **Honest `experimental` labeling (`ST-18`):** No live Hitachi VSP / Configuration Manager array is reachable in this environment, so `hitachi-configuration-manager.json` stays `status: experimental` and `ST-18` produces a concrete real-array validation runbook (`docs/storage-hitachi-cm-validation.md`) rather than claiming live validation.
2. **Pack format:** `storage/profiles/packs/hitachi-configuration-manager.json` matches `collectors/internal/storageprofile.ProfilePack` strictly (because `loader.go` uses `DisallowUnknownFields`).
3. **OneView import security (`ST-19`):** `scripts/import-oneview.py` MUST refuse to output plaintext `password`, `token`, `secret`, or `api_key` values — emitting only relative `secret_ref` placeholder paths (`storage/<site>/<id>`, matching `vault.BuildTenantSecretPath`).
4. **Zero new Go or Python dependencies.** Windows PowerShell 5.1 only (no `&&`/`||`, gate multi-command blocks on `$LASTEXITCODE`).
