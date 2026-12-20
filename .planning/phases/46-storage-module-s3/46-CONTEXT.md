# Phase 46 Context — Storage Module S3 (`ST-20..ST-25`)

**Goal:** Deliver Storage Onboarding and Credential Lifecycle (`ST-20..ST-25` from `ai-workspace/prompts/specs/04-storage-module.md`), covering `storage:*` RBAC permissions, Sources/Sites/Test/Rotate/Retry/Poll API, Bulk CSV import with per-row validation, and the Storage Onboarding Wizard + Discovery Preview + Credential Health UI.

## Locked Decisions
1. **RBAC (`[HUMAN REVIEW]`):** Add `storage:read` (`viewer`), `storage:write` (`operator`), and `storage:credentials` + `storage:admin` (`admin`) to `api/app/rbac.py`. All new `/api/v1/storage/*` endpoints enforce `require_permission(...)` and tenant isolation (`auth.tenant_id`).
2. **Zero Plaintext Secrets:** `storage_sources` stores only `secret_ref` (validated via `app.secrets.validate_secret_ref`). URLs reject embedded `user:pass@` via `app.ssrf.ensure_no_url_userinfo`. Never echo or log credentials.
3. **SSRF & Site Private-Network Policy:** `endpoint_url` is validated with `app.ssrf.validate_webhook_url(..., allow_private=body.allow_private)`. Private/RFC1918 ranges are permitted only when `allow_private=True` (explicit per-site allowlist).
4. **TLS Discipline:** `tls_mode` supports `verify`, `custom_ca`, `pin`, `insecure_expiring` (requires non-empty `tls_insecure_reason` and future `tls_insecure_expires_at`, matching `00019_storage_module_s0.sql:103-105`).
5. **Test Connection & Lockout Lifecycle:**
   - `POST /api/v1/storage/sources/test` delegates to an injectable site-collector runner/probe (returning classified errors `dns_error`, `timeout`, `tls_trust`, `bad_credentials`, `insufficient_permission`, `unsupported_version`, `rate_limited`, `ok`, optional `over_privileged_warning`, and `discovery_preview` counts/items).
   - 3 consecutive auth failures (`consecutive_auth_failures >= 3`) place a source into `poll_state = "credential_error"` (lockout protection). `POST /api/v1/storage/sources/{id}/credentials/rotate` and `.../retry` clear lockout and reset failure count, with audit logging.
6. **CSV Import (`ST-24`):** `dry_run=True` by default; rejects plaintext secret columns (`password`, `token`, `secret`, `api_key`, etc.) and returns structured per-row validation errors (`row`, `field`, `error`).
7. **UI Integration (`ST-21..23`):** Add Storage Sources tab & onboarding wizard in `ui/packages/mfe-connections`, reusing `SecretRefField` and `AllowPrivateField`.
8. **No Package Installs / No Live DB Migrations:** Do not install Python/npm packages or apply `00019_storage_module_s0.sql` to a live DB.
