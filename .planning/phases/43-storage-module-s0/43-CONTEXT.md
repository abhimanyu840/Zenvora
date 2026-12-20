# Phase 43 Context — Storage Module Phase S0 (Design, Contracts & Profile Schema)

**Spec:** [04-storage-module.md](../../../ai-workspace/prompts/specs/04-storage-module.md)  
**Research:** [storage-module-research.md](../../../ai-workspace/storage-module-research.md)  
**Baseline:** `ad2a0f7` (with uncommitted Phase 42 edits; Phase 43 S0 touches **only** new docs, schemas, migration draft, validator script/tests, and rule fixtures — zero modifications to Phase 42 files or pre-existing dirty files).

## Locked Decisions (from Spec D1–D9 & Research)
1. **Extend, do not replace:** Phase S1 will extend `collectors/internal/restapi/` and `mapper/`, reusing `SSRFPolicy`, `VaultKV2Provider` (`tenants/<tenant_id>/<secret_ref>`), and `cel-go` cost limits (`10,000`).
2. **Design & contract fixes caught by research:**
   - Profile `auth.login.method` MUST be explicit (`GET` or `POST`) so Dell PowerStore (`GET /api/rest/login_session`) works alongside Hitachi CM (`POST .../sessions`).
   - Redfish/Swordfish pagination default key is `Members@odata.nextLink` (not bare `@odata.nextLink` as in `api/app/telemetry_presets.py:72`).
   - Hitachi packs are distinct: `hitachi-configuration-manager` (array/manager session), `hitachi-vsp360` (manager OAuth2 CC), `hitachi-ops-center-analyzer` (existing v2.2 preset).
   - Consistent-hash ring upgrade for `collectors/internal/shard/ring.go` is deferred to S6 (`ST-51`) and noted in ADR.
3. **Migration safety (`[HUMAN REVIEW]`):** Migration `storage/postgres/migrations/00019_storage_module_s0.sql` is drafted with `FORCE ROW LEVEL SECURITY` on every table, `secret_ref`-only storage, reversible `-- +goose Down`, and marked `[HUMAN REVIEW]` before live apply.
4. **Scope fence:** No Go collector runtime edits (`ST-10..ST-15`), no vendor simulators (`ST-16..ST-19`), no Storage UI MFEs (`ST-30..ST-36`), no write actions (`ST-70`), no new pip/Go dependencies.
