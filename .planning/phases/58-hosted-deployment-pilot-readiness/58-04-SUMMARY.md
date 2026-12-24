---
phase: 58-hosted-deployment-pilot-readiness
plan: "04"
subsystem: deployment-docs-and-bootstrap
tags: [hosted-lite, bootstrap, pki, caddy, valkey, runbook]
status: complete
completed: 2026-12-24
baseline_commit: 06ef7ba
files_created:
  - scripts/bootstrap-hosted-lite.sh
  - docs/operations/hosted-lite-deployment-guide.md
  - .planning/phases/58-hosted-deployment-pilot-readiness/58-04-SUMMARY.md
files_modified: []
requirements:
  - P58-S1
evidence:
  bootstrap_script: UNIT_TESTED (syntax & invariant checks)
  compose_config: LOCAL_INTEGRATION_TESTED (fail-closed negative + positive port checks)
  valkey_and_sse_regressions: UNIT_TESTED
  live_linux_vm_execution: DEFERRED_TO_REAL_SERVER_VALIDATION
---

# Plan 58-04 Summary — Hosted Lite Bootstrap Script & Operations Guide

## What Was Built

1. **`scripts/bootstrap-hosted-lite.sh`** (POSIX `sh`, LF line endings, `set -eu`, `umask 077`, no `set -x`/xtrace)
   - Auto-detects `podman compose` vs `docker compose` (overridable via `OCI_BIN` / `OCI_COMPOSE`).
   - Idempotently creates `/etc/zenvora/secrets` (`0700 root:root`) and `/etc/zenvora/pki` (initially `0700`, tightened to `0750 root:${GATEWAY_GID}` after image build).
   - Generates random 32-byte hex secrets (`postgres_password`, `app_db_password`, `clickhouse_password`, `valkey_password`, `live_internal_key`) into `0600` files without rotating existing secrets on re-run.
   - Writes `0600` `${SECRETS_DIR}/valkey.conf` (`requirepass` + `appendonly yes`, chowned to `VALKEY_UID` default `999`) and atomically writes `0600` `.env.hosted` matching `deploy/compose/.env.hosted.example` and `deploy/compose/compose.hosted-lite.yml`.
   - Builds images (unless `--no-build`), initializes deployment-unique CA and gateway certificate via `--entrypoint /usr/local/bin/pki` on `zenvora/gateway:0.1.0` (`--mode init`, `--mode gateway`).
   - Resolves `GATEWAY_UID` and `GATEWAY_GID` at runtime via `--entrypoint id` (Alpine default `10001:101`), sets `${PKI_DIR}` to `0750 root:${GATEWAY_GID}`, keeps `ca.key` `root:root 0600`, and sets `gateway.key` to `${GATEWAY_UID}:${GATEWAY_GID} 0600`.
   - Starts backing stores (`postgres`, `clickhouse`, `valkey`), runs `migrate up`, runs `migrate bootstrap-hosted` with `--user 0:0` and `ZENVORA_APP_DB_PASSWORD_FILE=/secrets/app_db_password` (never dev seed), and enforces `root:root 0600` on `pilot-admin-token`.
   - Brings up `gateway`, `api`, and `reverse-proxy`, then verifies internal `http://127.0.0.1:8000/readyz` returns `{"status": "ready"}`.

2. **`docs/operations/hosted-lite-deployment-guide.md`**
   - Strictly scoped to single-VM Linux **Hosted Lite** (`deploy/compose/compose.hosted-lite.yml`).
   - Covers VM sizing (`>= 4 GiB` RAM, log rotation), conditional firewall (`:443`, `:9443`, plus `:80` only for HTTP-01 ACME), Caddy ACME vs private CA `tls` gap (`OQ-2`), bootstrap & distinct client cert issuance, runtime `10001:101` UID/GID handling, `scp` + `0600` delivery + `chown zenvora-agent` + `ZENVORA_DOMAIN_NAME` SNI, UI **Advanced → API Bearer Token** login, 90-day cert & secret rotation, backup/restore using `zenvora_migrator` + `backups.xml`, snapshot-based upgrade/rollback (never `goose down`, citing `00017_u20_saas_completeness.sql`), troubleshooting, and deferred Standard-profile `FlowsColdArchiver` unsigned S3 `PUT` defect + `deploy/airgap/build-bundle.sh` alignment follow-up.
   - Cross-references `docs/implementation/phase-49/upgrade-and-rollback-guide.md`, `docs/implementation/phase-49/site-collector-design-and-operations.md`, and `deploy/airgap/backup-restore.md` without duplicating them.

3. **Existing Blocker Fixes (`B-1..B-5`)**
   - Reused as-is with zero modifications.

## Verification Results (Exact Outputs)

- **Bootstrap script LF, invariants, and `wsl sh -n`:**
  - `LF_OK`
  - `BOOTSTRAP_INV_OK`
  - `SH_SYNTAX_OK` (`wsl sh -n scripts/bootstrap-hosted-lite.sh`, exit `0`)
  - `GUIDE_INV_OK`
- **Compose fail-closed negative check (`podman compose -f deploy/compose/compose.hosted-lite.yml config`):**
  - `NEG_EXIT=1`
- **Compose positive check (temp dummy env file deleted in `finally`):**
  - `POS_EXIT=0`
  - Published ports:
    ```
    published: "9443"
    published: "443"
    ```
- **API Valkey/SSE/workspace pytest suite (`api\.venv\Scripts\python.exe -m pytest api\tests\test_health_probe_valkey.py api\tests\test_gateway_sse_relay.py api\tests\test_workspace_status_u15.py -q`):**
  - `37 passed, 2 warnings in 9.09s` (`PYTEST_EXIT=0`)
- **Gateway live hub tests (`go -C gateway test -count=1 ./internal/live/...`):**
  - `ok  github.com/abhimanyu840/Zenvora/gateway/internal/live  2.472s` (`GO_TEST_EXIT=0`)

## Deferred / Not Claimed Passed

- Executing `scripts/bootstrap-hosted-lite.sh` on a real Linux VM, live TLS termination, `valkey.conf` container permissions check, backup/restore drill with live mTLS reconnect, and human security sign-off remain **`DEFERRED_TO_REAL_SERVER_VALIDATION`**.
- No git commit was created (per caller instruction).
