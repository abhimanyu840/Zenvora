# Phase 58 Pre-Execution Blocker Remediation Report (`B-1` – `B-5`)

*   **Date:** 2026-12-24
*   **Baseline Commit:** `06ef7ba` (`main`)
*   **Environment:** Windows 11 + Podman `6.2.0` (WSL2), Python `3.11.9` (`api\.venv`), Go `1.26`
*   **Status:** All five blockers (`B-1` – `B-5`) remediated and locally verified. Hosted Linux VM deployment, external pilot infrastructure, human security sign-off, and multi-node HA remain strictly **`DEFERRED_TO_REAL_SERVER_VALIDATION`**.

---

## Executive Summary

| Blocker | Status vs `06ef7ba` | Remediation Outcome | Evidence Classification |
|---|---|---|---|
| **`B-1`** Duplicate unauthenticated `/readyz` Valkey check & route/payload mismatch | **Confirmed present** | **Fixed & locally verified** | `UNIT_TESTED` |
| **`B-2`** Missing `gateway` ↔ `api` SSE auth wiring, `127.0.0.1` container binds, misplaced `ZENVORA_DEPLOYMENT_PROFILE` | **Confirmed present** | **Fixed & locally verified** | `UNIT_TESTED`, `LOCAL_INTEGRATION_TESTED` |
| **`B-3`** Missing Containerfiles, sibling-package/build-context gaps, mixed Python runtime/dev deps | **Confirmed present** | **Fixed & locally verified** | `LOCAL_INTEGRATION_TESTED` |
| **`B-4`** Incomplete ClickHouse backup list, missing `backups.xml`, `pg_dump -U zenvora_app` RLS trap | **Confirmed present** | **Fixed & locally verified** | `LOCAL_INTEGRATION_TESTED` |
| **`B-5`** Missing consolidated `Risks & Mitigations` register & security-sensitive config hygiene | **Confirmed present** | **Fixed & documented** | `LOCAL_INTEGRATION_TESTED` (automated config checks); `DEFERRED_TO_REAL_SERVER_VALIDATION` (human security sign-off) |

---

## `B-1` — Unified `/readyz` Contract & Valkey RESP2 `AUTH`

*   **Affected Files & Components:**
    *   `api/app/config.py` (`_parse_valkey_endpoint`, `Settings.valkey_password`)
    *   `api/app/services/health_probe.py` (`check_valkey_sync`, `_HEALTH_CACHE` key, `probe_system_health`)
    *   `api/app/main.py` (`@app.get("/readyz")`)
    *   `api/tests/test_health_probe_valkey.py` (new)
*   **Root Cause:** Against `06ef7ba`, `_parse_valkey_endpoint()` (`api/app/config.py:94-103`) discarded any password from `ZENVORA_VALKEY_URL` and returned a 2-tuple. Both `api/app/services/health_probe.py:105-110` and `api/app/main.py:178-181` sent unauthenticated raw RESP2 `PING` commands. Enabling Valkey auth would cause both `probe_system_health()` and `GET /readyz` to fail (`-NOAUTH` / `503`).
*   **Required Implementation Changes:**
    *   Extended `_parse_valkey_endpoint()` to return `(host, port, password)` (reading `parsed.password` from `ZENVORA_VALKEY_URL` with fallback to `ZENVORA_VALKEY_PASSWORD`) and exposed `valkey_password` on `Settings`.
    *   Added shared `check_valkey_sync(host, port, password, timeout)` in `health_probe.py` that sends RESP2 `AUTH <password>` (checking `+OK`) before `PING` when `password` is set, returning `False` on `-NOAUTH`/`-WRONGPASS` without leaking the secret.
    *   Added a truncated SHA-256 fingerprint of `valkey_password` to `_HEALTH_CACHE` key in `probe_system_health()`.
    *   Updated `api/app/main.py` `@app.get("/readyz")` to call `check_valkey_sync(...)` and removed the unused `socket` import.
    *   Kept `/readyz` (`{"status": "ready"}` / `503 {"status": "not_ready", "failing": [...]}`) internal to the container network; `Caddyfile` does not expose `/readyz` publicly.
*   **Dependencies & Compatibility Risks:** Any external caller unpacking `_parse_valkey_endpoint()` as a 2-tuple must update to 3-tuple (repo-wide check showed only `Settings.from_env()` calls it). Backwards-compatible with unauthenticated local dev Valkey (`valkey_password == ""`).
*   **Automated Verification (`UNIT_TESTED`):**
    *   Command: `api\.venv\Scripts\python.exe -m pytest -v api\tests\test_health_probe_valkey.py api\tests\test_gateway_sse_relay.py api\tests\test_workspace_status_u15.py`
    *   Result: **`37 passed, 2 warnings in 8.41s`** (covers unauthenticated `PING`, authenticated `AUTH`+`PING`, `-WRONGPASS` without secret leak, `-NOAUTH`, and `/readyz` `200`/`503` payloads).
    *   Command: `api\.venv\Scripts\ruff.exe check api\app\config.py api\app\main.py api\app\services\health_probe.py api\tests\test_health_probe_valkey.py api\tests\test_gateway_sse_relay.py`
    *   Result: **`All checks passed!`**
*   **Manual / Deferred Verification:** Real Valkey container with `0600` mounted `valkey.conf` on hosted Linux VM (`DEFERRED_TO_REAL_SERVER_VALIDATION`).
*   **Evidence Classification:** `UNIT_TESTED`.

---

## `B-2` — Authenticated `gateway` ↔ `api` SSE Wiring & Container Network Bindings

*   **Affected Files & Components:**
    *   `api/tests/test_gateway_sse_relay.py` (new)
    *   `deploy/compose/reverse-proxy/Caddyfile` (new)
    *   `deploy/compose/compose.hosted-lite.yml` (new)
    *   `deploy/compose/.env.hosted.example` (new)
*   **Root Cause:** Against `06ef7ba`, `gateway/cmd/gateway/main.go:57-66` defaults listeners to `127.0.0.1:9443` / `127.0.0.1:4318` (unreachable across containers), `gateway` does not read `ZENVORA_DEPLOYMENT_PROFILE` (only `api/app/config.py:190` reads it), and hosted Compose lacked `ZENVORA_GATEWAY_LIVE_URL`, shared `ZENVORA_LIVE_INTERNAL_KEY`, `ZENVORA_LITE_SPOOL_DIR`, and `ZENVORA_TLS_*`.
*   **Required Implementation Changes:**
    *   Created `deploy/compose/compose.hosted-lite.yml` overriding `gateway` binds to `0.0.0.0:9443`, `0.0.0.0:4317`, `0.0.0.0:4318`, `0.0.0.0:8081`; setting `ZENVORA_LITE_SPOOL_DIR=/var/lib/zenvora/spool`; wiring `ZENVORA_DEPLOYMENT_PROFILE=lite` on `api`; wiring `ZENVORA_GATEWAY_LIVE_URL=http://gateway:4318` and shared `ZENVORA_LIVE_INTERNAL_KEY` (`${VAR:?required}`); publishing only `9443` (`gateway`) and `443` (`reverse-proxy`).
    *   Created `deploy/compose/reverse-proxy/Caddyfile` proxying `/api/v1/metrics/stream` with `flush_interval -1` (unbuffered SSE), `/api/*` to `api:8000`, static SPA from `/srv/ui`, security headers, and keeping `/readyz` internal.
    *   Created `api/tests/test_gateway_sse_relay.py` exercising `_relay_gateway_live_stream()` against a loopback HTTP server enforcing `X-Internal-Live-Key`.
*   **Dependencies & Compatibility Risks:** `deploy/compose/compose.yml` (local dev) was left untouched. Running `compose.hosted-lite.yml` requires populating a `0600` env file from `.env.hosted.example`.
*   **Automated Verification (`UNIT_TESTED`, `LOCAL_INTEGRATION_TESTED`):**
    *   `api/tests/test_gateway_sse_relay.py`: passed within the `37 passed in 8.41s` pytest run (`valid key -> sample event`, `wrong key -> 401`).
    *   `go -C gateway test -count=1 ./internal/live/...`: **`ok github.com/abhimanyu840/Zenvora/gateway/internal/live 2.550s`**.
    *   `podman compose -f deploy/compose/compose.hosted-lite.yml config` (missing vars): **`NEG_EXIT=1`** (fails closed).
    *   `podman compose -f deploy/compose/compose.hosted-lite.yml --env-file <temp-env> config`: **`POS_EXIT=0`**, only `published: "9443"` and `published: "443"`.
    *   `podman run --rm localhost/zenvora/ui:b3-check caddy validate --config /etc/caddy/Caddyfile`: **`Valid configuration`**, **`UI_VALIDATE_EXIT=0`** (caught and removed an invalid `$schema:` global option block on first attempt).
*   **Manual / Deferred Verification:** Live browser SSE streaming across real TLS termination on hosted Linux VM (`DEFERRED_TO_REAL_SERVER_VALIDATION`).
*   **Evidence Classification:** `UNIT_TESTED`, `LOCAL_INTEGRATION_TESTED`.

---

## `B-3` — Clean Multi-Stage Container Builds & Dependency Separation

*   **Affected Files & Components:**
    *   `api/requirements.txt` (modified — runtime only)
    *   `api/requirements-dev.txt` (new — adds `pytest`, `ruff`, `jsonschema`, `PyYAML`)
    *   `deploy/containers/Containerfile.gateway` (new)
    *   `deploy/containers/Containerfile.migrate` (new)
    *   `deploy/containers/Containerfile.api` (new)
    *   `deploy/containers/Containerfile.ui` (new)
*   **Root Cause:** Against `06ef7ba`, zero Containerfiles existed in the repo, `api/requirements.txt:1-12` mixed `pytest`/`ruff` with runtime dependencies and lacked `jsonschema`/`PyYAML`, `api/` imports sibling `ai/` and `connectors/` packages, and `gateway/go.mod:5-9` / `storage/go.mod:15` use relative `replace` directives requiring repo-root build context.
*   **Required Implementation Changes:**
    *   Separated runtime deps (`api/requirements.txt`) from dev/test deps (`api/requirements-dev.txt`).
    *   Created 4 multi-stage Containerfiles built from repo-root context `.`:
        *   `Containerfile.gateway`: copies `proto/gen/go`, `mapper`, `storage`, `gateway`; static `CGO_ENABLED=0` build of `gateway` and `pki`; non-root `alpine:3.21` runtime (`uid 10001`).
        *   `Containerfile.migrate`: copies `proto/gen/go`, `storage`; static `CGO_ENABLED=0` build of `migrate`; non-root `alpine:3.21` runtime.
        *   `Containerfile.api`: installs runtime-only `api/requirements.txt`; copies `api/`, `ai/`, `connectors/`; `PYTHONPATH=/app:/app/api`; non-root `python:3.11-slim` runtime.
        *   `Containerfile.ui`: builds `ui/` workspace on `node:24-alpine`; copies `/src/ui/dist` (fixed from `/src/ui/packages/shell/dist` after build caught path mismatch) into `caddy:2-alpine` with `Caddyfile`.
*   **Dependencies & Compatibility Risks:** `npm ci` during `Containerfile.ui` reported `2 high severity vulnerabilities` in existing lockfile (not modified here; no `npm install` executed). `deploy/airgap/build-bundle.sh` expects per-subdir Dockerfiles if invoked; note future alignment if air-gap bundle reuses `deploy/containers/`.
*   **Automated Verification (`LOCAL_INTEGRATION_TESTED`):**
    *   `podman build -t zenvora/migrate:b3-check -f deploy/containers/Containerfile.migrate .`: **`MIGRATE_EXIT=0`** (`localhost/zenvora/migrate:b3-check`).
    *   `podman build -t zenvora/gateway:b3-check -f deploy/containers/Containerfile.gateway .`: **`GATEWAY_EXIT=0`** (`localhost/zenvora/gateway:b3-check`).
    *   `podman build -t zenvora/api:b3-check -f deploy/containers/Containerfile.api .`: **`API_EXIT=0`** (`localhost/zenvora/api:b3-check`).
    *   `podman run --rm localhost/zenvora/api:b3-check python -c "..."`: **`IMPORTS_OK`**, **`HAS_PYTEST=False`**, **`HAS_RUFF=False`**.
    *   `podman build -t zenvora/ui:b3-check -f deploy/containers/Containerfile.ui .` + `caddy validate`: **`UI_VALIDATE_EXIT=0`**, **`Valid configuration`**.
*   **Manual / Deferred Verification:** Installing `jsonschema`/`PyYAML` in local `api\.venv` for Phase 57 `S6` remains a separate Gate 0 dependency approval item; full Linux runtime execution of the built stack is `DEFERRED_TO_REAL_SERVER_VALIDATION`.
*   **Evidence Classification:** `LOCAL_INTEGRATION_TESTED`.

---

## `B-4` — Complete PostgreSQL & ClickHouse Backup Coverage + Restore Test

*   **Affected Files & Components:**
    *   `deploy/airgap/backup-restore.md` (modified)
    *   `deploy/compose/clickhouse/backups.xml` (new)
    *   `deploy/compose/postgres/01-init-roles.sh` (new)
    *   `scripts/backup-hosted-lite.sh` (new)
    *   `scripts/restore-hosted-lite.sh` (new)
*   **Root Cause:** Against `06ef7ba`, `deploy/airgap/backup-restore.md:42,50` instructed `pg_dump -U zenvora_app` / `pg_restore -U zenvora_app`, which fails/exports zero rows under `FORCE ROW LEVEL SECURITY` because `zenvora_app` is `NOBYPASSRLS`. ClickHouse backups lacked `/etc/clickhouse-server/config.d/backups.xml` for `Disk('backups', ...)` and Phase 58's design doc omitted `metrics_series`, rollup tables, MVs, and `goose_db_version`.
*   **Required Implementation Changes:**
    *   Updated `deploy/airgap/backup-restore.md` to use `zenvora_migrator` (`BYPASSRLS`) with an explicit RLS warning.
    *   Created `deploy/compose/clickhouse/backups.xml` configuring local disk `backups` at `/var/lib/clickhouse/backups/`.
    *   Created `deploy/compose/postgres/01-init-roles.sh` to pre-create `zenvora_app` with `ZENVORA_APP_DB_PASSWORD` (rejecting empty or `dev_app_pw`) before `00001_init_core.sql` runs.
    *   Created `scripts/backup-hosted-lite.sh` and `scripts/restore-hosted-lite.sh` covering Postgres (`zenvora_migrator` `-Fc`), ClickHouse (`BACKUP DATABASE zenvora` / `RESTORE DATABASE zenvora`), and `0600` PKI+secrets archive with `SHA256SUMS`.
*   **Dependencies & Compatibility Risks:** `BACKUP DATABASE` requires writable `chbackups` volume mounted at `/var/lib/clickhouse/backups` and `backups.xml` mounted read-only into `config.d/`. `01-init-roles.sh` runs only on fresh empty Postgres volumes; existing dev volumes are unaffected.
*   **Automated Verification (`LOCAL_INTEGRATION_TESTED`):**
    *   **Postgres negative check (`zenvora_app`):** `podman exec compose-postgres-1 sh -c 'PGPASSWORD=dev_app_pw pg_dump -U zenvora_app -d zenvora --data-only -t tenants'` → **`APP_DUMP_EXIT=1`**, `ERROR: query would be affected by row-level security policy for table "tenants"`.
    *   **Postgres positive round-trip (`zenvora_migrator`):** dumped `zenvora` → restored into scratch DB `zenvora_b4_restore_test` → **`ORIG_TABLES=89 RESTORED_TABLES=89 RESTORED_TENANTS=7`** → dropped scratch DB.
    *   **ClickHouse round-trip (`backups.xml`):** scratch `clickhouse-server:26.8.55-alpine` with `metrics_series`, `metrics_samples`, `metrics_1m_mv`, and inserted rows → `BACKUP DATABASE zenvora TO Disk('backups', 'b4-test.zip')` (`BACKUP_CREATED`) → `DROP DATABASE zenvora` → `RESTORE DATABASE zenvora FROM Disk('backups', 'b4-test.zip')` (`RESTORED`) → **`CH_PRE_TABLES=4 CH_POST_TABLES=4 PRE_SERIES=1 POST_SERIES=1 PRE_SAMPLES=1 POST_SAMPLES=1`** → scratch container removed.
*   **Manual / Deferred Verification:** Full `scripts/backup-hosted-lite.sh` → `scripts/restore-hosted-lite.sh` drill including PKI archive and agent mTLS reconnect on a real Linux VM (`DEFERRED_TO_REAL_SERVER_VALIDATION`).
*   **Evidence Classification:** `LOCAL_INTEGRATION_TESTED`.

---

## `B-5` — Consolidated `Risks & Mitigations` Register & Config Hygiene

*   **Affected Files & Components:**
    *   `docs/designs/phase-58-hosted-deployment-pilot-readiness.md` (modified)
    *   `deploy/compose/compose.hosted-lite.yml` (log rotation, non-`default` ClickHouse user, `0600` Valkey config file, zero DB host ports, fail-closed `${VAR:?required}`)
*   **Root Cause:** Against `06ef7ba`, the Phase 58 design document lacked a consolidated `Risks & Mitigations` section covering single-VM disk exhaustion, 90-day cert expiry (`gateway/cmd/pki/main.go:93`), ClickHouse `default` user hygiene, Valkey `--requirepass` CLI exposure in `ps`, and the `pg_dump` RLS trap.
*   **Required Implementation Changes:**
    *   Added `## Risks & Mitigations` table to `docs/designs/phase-58-hosted-deployment-pilot-readiness.md` with severity, detection, and concrete mitigation for all 7 operational/security risks.
    *   Updated backup scope in the design doc to match `zenvora_migrator` + `BACKUP DATABASE zenvora` + `backups.xml`.
    *   Enforced bounded container log rotation (`max-size: 20m`, `max-file: 3`), `CLICKHOUSE_USER=zenvora` (non-`default`), and mounted `/etc/valkey/valkey.conf` (no CLI `--requirepass`) in `compose.hosted-lite.yml`.
*   **Dependencies & Compatibility Risks:** Operators must supply a `0600` `valkey.conf` containing `requirepass <VALKEY_PASSWORD>` (generated by the future host bootstrap script).
*   **Automated Verification:** Verified via `podman compose -f deploy/compose/compose.hosted-lite.yml config` (`NEG_EXIT=1` on missing vars, `POS_EXIT=0` with only `443`/`9443` published) and `docs/designs/phase-58-hosted-deployment-pilot-readiness.md` review.
*   **Manual / Deferred Verification:** Human security sign-off on all `HOSTED_LITE_BLOCKER` items in `docs/validation/real-server-validation-register.md` (`DEFERRED_TO_REAL_SERVER_VALIDATION`).
*   **Evidence Classification:** `LOCAL_INTEGRATION_TESTED` (config validation); `DEFERRED_TO_REAL_SERVER_VALIDATION` (human security review).

---

## Explicitly Deferred (Not Claimed Passed)

The following activities remain **`DEFERRED_TO_REAL_SERVER_VALIDATION`** and were **not** executed or claimed passed during local Windows remediation:

1. Hosted Linux VM deployment, `ss -tlnp` firewall verification, persistent volume restart test, and full `backup-hosted-lite.sh` → `restore-hosted-lite.sh` drill with live mTLS reconnect.
2. External pilot infrastructure connectivity (real Linux host with `zenvora-agent`, real SNMP/Brocade target with `zenvora-site-collector`, WAN disconnect/replay).
3. Human security review / sign-off on `HOSTED_LITE_BLOCKER` register items and Phase 55 threat controls.
4. Multi-node Kubernetes/HA validation and Standard-profile (`FlowsColdArchiver` unsigned S3 `PUT`) certification.
