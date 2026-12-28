# Goldfish Annotated Review Report

**Target:** `docs/designs/phase-59-agent-enrollment-bootstrap.md` (`full file`)
**Baseline commit:** `5697e75`
**Date:** 2026-12-27

## Prioritized Findings & AI Suggestions

### [Issue 1] [`egm-zoom-out` / `egm-codebase-details`] - Severity: Blocker
*   **Affected Scope:** `docs/designs/phase-59-agent-enrollment-bootstrap.md` (Architecture & Plan 59-02)
*   **Discrepancy Description:** `POST /api/v1/connections/agents/enroll` already exists (`api/app/routers/connections.py:2261-2296`), calling `store.consume_enrollment_token()` (`connections.py:853-926`), upserting `entities`, returning `409 Conflict`, and auditing `"agent.enrolled"` with `actor_id=None`. Adding a second `POST /api/v1/agents/enroll` creates two diverging enrollment endpoints.
*   **Rationale:** Two endpoints split payload names (`enroll_token` vs `enrollment_token`), error codes (`401` vs `409`), and leave an unverified path open that bypasses CSR verification.
*   ***AI Suggestion:*** `PROPOSE FIX`
*   ***Justification:*** Confirmed directly in `api/app/routers/connections.py:2261-2296`. Extending the existing endpoint eliminates duplication and preserves the `entities` upsert and `list_enrolled_agents()` contract.
*   ***Proposed Edit:***
    *   Location: `docs/designs/phase-59-agent-enrollment-bootstrap.md` (Architecture step 4, Plan 59-02) and `59-02-PLAN.md`
    *   Change: Delete `api/app/routers/agent_enrollment.py` enrollment route; instead extend `AgentEnrollRequest` and `POST /api/v1/connections/agents/enroll` (`connections.py:2261-2296`) to require/verify `csr_pem`, return signed `client_cert_pem` + `ca_cert_pem` (full chain) + `cert_serial` + `not_after`, keep `409 Conflict`, and reuse `hash_bearer_token()` + `audit.log(..., None, "agent.enrolled", ...)`.

### [Issue 2] [`egm-design` / `egm-inventive-catalyst`] - Severity: Blocker
*   **Affected Scope:** `docs/designs/phase-59-agent-enrollment-bootstrap.md` (Risks bullet 1, Plan 59-03)
*   **Discrepancy Description:** Mounting `${ZENVORA_PKI_DIR}` into the internet-facing `services.api` container exposes both the root `ca.key` (cross-tenant cert forgery) and `gateway.key` (MITM).
*   **Rationale:** `scripts/bootstrap-hosted-lite.sh:11,244-258` stores `ca.key`, `ca.crt`, `gateway.key`, and `gateway.crt` in the same directory.
*   ***AI Suggestion:*** `PROPOSE FIX`
*   ***Justification:*** Using a dedicated `pathlen:0` intermediate enrollment sub-CA (`enroll-ca.crt` + `enroll-ca.key`) is low-cost and prevents exposing either the root CA key or `gateway.key` to `api`.
*   ***Proposed Edit:***
    *   Location: Architecture, Risks, Plan 59-03, `scripts/bootstrap-hosted-lite.sh`, `deploy/compose/compose.hosted-lite.yml`
    *   Change: Mint a dedicated `pathlen:0` enrollment sub-CA (`enroll-ca.crt`, `enroll-ca.key`) in a separate dir (e.g., `/etc/zenvora/enroll-pki`) owned by `10001:10001` (`0600` on key). Mount *only* that directory `:ro,Z` into `services.api`. Keep root `ca.key` strictly `root:root 0600` on host. Return full chain (`leaf + enroll-ca`) in `client_cert_pem`.

### [Issue 3] [`egm-design` / `egm-implementation-readiness` / `egm-codebase-details`] - Severity: Blocker
*   **Affected Scope:** `docs/designs/phase-59-agent-enrollment-bootstrap.md` (Plan 59-03), `59-03-PLAN.md`
*   **Discrepancy Description:** `bootstrap-hosted-lite.sh` sets `PKI_DIR` to `0750 root:101` and `ca.key` to `0600 root:root`, while `api` runs as `10001:10001` (`Containerfile.api:13,21`). `bootstrap-hosted-lite.sh` is omitted from Plan 59-03, and compose mounts omit SELinux `:Z`.
*   **Rationale:** Guaranteed `EACCES` on first boot.
*   ***AI Suggestion:*** `PROPOSE FIX`
*   ***Justification:*** Automatically resolved by Issue 2's separate `/etc/zenvora/enroll-pki` directory owned by `10001:10001` + adding `scripts/bootstrap-hosted-lite.sh` and `:ro,Z` mounts explicitly to Plan 59-03.
*   ***Proposed Edit:***
    *   Location: Plan 59-03 (`docs/designs/phase-59-agent-enrollment-bootstrap.md` & `59-03-PLAN.md`)
    *   Change: Add `scripts/bootstrap-hosted-lite.sh` (`Modify`) to create `/etc/zenvora/enroll-pki` (`10001:10001`, `0700`/`0600`) and `/var/lib/zenvora/agent-dist`, export all 6 env vars into `.env.hosted`, and add `:ro,Z` to volume mounts in `compose.hosted-lite.yml`.

### [Issue 4] [`egm-implementation-readiness`] - Severity: Blocker
*   **Affected Scope:** `api/app/main.py:124-135`, Plan 59-02
*   **Discrepancy Description:** `validation_error_handler` only strips `input` when `"secret"` is in `loc`. Any Pydantic `422` validation error on `enrollment_token` or `csr_pem` echoes the raw token back in the JSON response.
*   **Rationale:** Secret disclosure via error responses.
*   ***AI Suggestion:*** `PROPOSE FIX`
*   ***Justification:*** Valid one-line security fix in `api/app/main.py`.
*   ***Proposed Edit:***
    *   Location: Plan 59-02 (`docs/designs/phase-59-agent-enrollment-bootstrap.md` & `59-02-PLAN.md`)
    *   Change: Add `api/app/main.py` (`Modify`) step to scrub `input` whenever `loc` contains `secret`, `token`, or `csr_pem`.

### [Issue 5] [`egm-design` / `egm-implementation-readiness`] - Severity: Blocker
*   **Affected Scope:** `docs/designs/phase-59-agent-enrollment-bootstrap.md` (Risks bullet 2, Plan 59-02)
*   **Discrepancy Description:** Unauthenticated `POST /api/v1/connections/agents/enroll` lacks a concrete pre-parse HTTP body cap (`<= 32 KiB`), per-IP + global rate limiting, and CSR CPU protection.
*   **Rationale:** `Caddyfile:18-20` passes `/api/*` directly to `api:8000` with no limits; Valkey is already available in `compose.hosted-lite.yml:50-65`.
*   ***AI Suggestion:*** `PROPOSE FIX`
*   ***Justification:*** Valid DoS/brute-force risk on a public endpoint.
*   ***Proposed Edit:***
    *   Location: Plan 59-02
    *   Change: Add strict pre-parse `Content-Length` / body-read cap (`<= 32 KiB`, returning `413`), Valkey-backed fixed-window rate limit (`e.g. 20 req/min/IP`, `200 req/min` global, returning `429`), and restrict CSR key policy to ECDSA P-256 only (dissolving RSA CPU DoS).

### [Issue 6] [`egm-design` / `egm-inventive-catalyst` / `egm-zoom-out`] - Severity: Blocker
*   **Affected Scope:** `docs/designs/phase-59-agent-enrollment-bootstrap.md` (Risks bullet 3), `connections.py:884-903`, `00007_saas_connections.sql:93`
*   **Discrepancy Description:** `consume_enrollment_token()` and `_consume_enrollment_token_sync()` unconditionally bind/upsert `host_id`, so a leaked token can impersonate an active production host inside the same tenant and overwrite its `entities` attributes.
*   **Rationale:** Missing host-ID collision guard before token consumption.
*   ***AI Suggestion:*** `PROPOSE FIX`
*   ***Justification:*** Valid intra-tenant spoofing risk with a small DB-side fix.
*   ***Proposed Edit:***
    *   Location: Plan 59-02
    *   Change: Check for an existing active `entities` host row matching `(tenant_id, host_id)` before consuming the token (or require explicit `allow_re_enroll: bool = false` on token creation / request), returning `409 Conflict` on collision.

### [Issue 7] [`egm-zoom-out` / `egm-design`] - Severity: Major
*   **Affected Scope:** Plan 59-02 (`GET /api/v1/agent-dist/{filename}`), `deploy/compose/reverse-proxy/Caddyfile:2,4-8,23-27`
*   **Discrepancy Description:** Serving static agent binaries through FastAPI duplicates Caddy's `file_server`, and global `encode gzip` (`Caddyfile:2`) wastes CPU on large binaries.
*   **Rationale:** Less Python code and lower API memory/CPU usage.
*   ***AI Suggestion:*** `PROPOSE FIX`
*   ***Justification:*** Caddy is already in `compose.hosted-lite.yml` with `nosniff` set globally.
*   ***Proposed Edit:***
    *   Location: Plan 59-02 & Plan 59-03 (`Caddyfile`, `compose.hosted-lite.yml`)
    *   Change: Serve `${ZENVORA_AGENT_DIST_DIR}` directly from Caddy under `/api/v1/agent-dist/*` using `file_server` (no gzip encoding on binaries). Keep Python dist route only if explicitly needed for standalone non-Caddy local dev (or omit entirely and document `--no-caddy` local staging).

### [Issue 8] [`egm-codebase-details`] - Severity: Major
*   **Affected Scope:** Plan 59-04 (`ui/packages/mfe-connections/src/tabs/AgentOnboardingTab.tsx`)
*   **Discrepancy Description:** `AgentOnboardingTab.tsx:86-92,184-230` is a second live consumer of `createEnrollmentToken()`, `install_commands`, and duplicate `buildDemoInstallCommands()`.
*   **Rationale:** Leaving it untouched creates UI inconsistency.
*   ***AI Suggestion:*** `PROPOSE FIX`
*   ***Justification:*** Confirmed on disk.
*   ***Proposed Edit:***
    *   Location: Plan 59-04
    *   Change: Add `AgentOnboardingTab.tsx` (`Modify`) and share a single `buildDemoInstallCommands()` helper.

### [Issue 9] [`egm-design` / `egm-inventive-catalyst`] - Severity: Major
*   **Affected Scope:** Architecture step 3, Plan 59-03 (`deploy/agent/install.sh`)
*   **Discrepancy Description:** Checking `--ca-pin` inside `install.sh` happens *after* `curl .../install.sh | sudo sh` already ran as root.
*   **Rationale:** Self-signed deployments fail before the pin runs; compromised reverse proxies execute arbitrary root scripts.
*   ***AI Suggestion:*** `PROPOSE FIX`
*   ***Justification:*** Pin-before-exec command for self-signed deployments solves the bootstrap trust inversion with minimal extra UX cost.
*   ***Proposed Edit:***
    *   Location: Architecture step 3, Plan 59-02 (`build_install_commands()`), Plan 59-03 (`install.sh`)
    *   Change: Emit pin-before-exec command (download `ca.crt`, verify DER SHA-256 against pin, then `curl --cacert` `install.sh | sudo sh`). Note detached Ed25519 signature over `checksums.sha256` as follow-up or optional check matching `SEC-15`.

### [Issue 10] [`egm-design` / `egm-inventive-catalyst`] - Severity: Major
*   **Affected Scope:** `build_install_commands()`, `deploy/agent/install.sh`
*   **Discrepancy Description:** Passing `--enroll-token '<tok>'` in argv exposes the token via `ps` / `/proc/<pid>/cmdline` and `~/.bash_history`.
*   **Rationale:** `compose.hosted-lite.yml:59-60` specifically avoided CLI secrets for Valkey.
*   ***AI Suggestion:*** `PROPOSE FIX`
*   ***Justification:*** Easy improvement with real security benefit on multi-user Linux hosts.
*   ***Proposed Edit:***
    *   Location: Plan 59-02 & Plan 59-03
    *   Change: Support `ZENVORA_ENROLL_TOKEN` env var and `--enroll-token-stdin` in `install.sh` (unset immediately after POST); default `ttl_seconds` to `900` (15m) in interactive UI flows.

### [Issue 11] [`egm-design` / `egm-inventive-catalyst`] - Severity: Major
*   **Affected Scope:** Risks bullet 7, Plan 59-02
*   **Discrepancy Description:** No `cert_serial` / `cert_not_after` tracking means hosts silently expire at day 90 and stolen keys stay valid for 90 days.
*   **Rationale:** Recording issuance metadata now avoids a future schema retrofit.
*   ***AI Suggestion:*** `PROPOSE FIX`
*   ***Justification:*** Lightweight metadata capture in the existing `entities.attributes` JSON + audit event requires zero new migrations.
*   ***Proposed Edit:***
    *   Location: Plan 59-02
    *   Change: Record `cert_serial`, `cert_fingerprint_sha256`, and `cert_not_after` in `audit.log` and `entities.attributes` during enrollment. (Automated renewal & gateway denylist remain deferred.)

### [Issue 12] [`egm-implementation-readiness` / `egm-codebase-details` / `egm-design`] - Severity: Major
*   **Affected Scope:** Plan 59-03 (`deploy/agent/install.sh`)
*   **Discrepancy Description:** Missing `id -u` root check, `ZENVORA_DOMAIN_NAME`, IPv6 bracket handling, `zenvora-agent` user creation + `chown`, `/usr/bin/zenvora-agent` (`0755`) destination, embedded `zenvora-agent.service` heredoc, `openssl ecparam -noout`, explicit `python3` requirement for JSON, atomic staging/rollback on partial failure.
*   **Rationale:** Installer would fail or leave broken files under `zenvora-agent.service` (`deploy/agent/zenvora-agent.service:9-23`).
*   ***AI Suggestion:*** `PROPOSE FIX`
*   ***Justification:*** All items are concrete, verifiable shell requirements.
*   ***Proposed Edit:***
    *   Location: Plan 59-03 (`59-03-PLAN.md` & design doc)
    *   Change: Add explicit task bullets covering every item listed above.

### [Issue 13] [`egm-implementation-readiness` / `egm-codebase-details` / `egm-zoom-out`] - Severity: Major
*   **Affected Scope:** Plan 59-01, 59-02, 59-03
*   **Discrepancy Description:** `create_enrollment_token()` lacks `request: Request`; `connections.py:2222` derives internal `https://gateway:9443`; `build_install_commands()` return shape when unconfigured is ambiguous (`{}` vs `null`); files lack `Create`/`Modify` tags; `windows_amd64` command text is unspecified.
*   **Rationale:** Removes implementer ambiguity and prevents silent runtime bugs.
*   ***AI Suggestion:*** `PROPOSE FIX`
*   ***Justification:*** Clear contract fixes.
*   ***Proposed Edit:***
    *   Location: Plans 59-01..59-04 & design doc
    *   Change: Require explicit `ZENVORA_PUBLIC_BASE_URL` and `ZENVORA_GATEWAY_MTLS_URL` (fail closed if unset); return `{}` (never `null`) for `install_commands` when unconfigured; tag every file `Create`/`Modify`; return empty/omitted `windows_amd64` or explicit manual note; update all `build_install_commands()` callers.

### [Issue 14] [`egm-design` / `egm-codebase-details` / `egm-implementation-readiness` / `egm-zoom-out`] - Severity: Nit
*   **Affected Scope:** Various citations & minor polish
*   **Discrepancy Description:** `N1` `0640` cert permissions; `N2` 5 minor 1-line citation drifts; `N3` cite `hash_bearer_token()`; `N4` ECDSA P-256 only; `N5` verify `ca_key` matches `ca_cert` public key; `N6` plain basenames in `checksums.sha256`; `N7` verify test runner commands on disk before claiming verification.
*   **Rationale:** Cleanliness and accuracy.
*   ***AI Suggestion:*** `PROPOSE FIX`
*   ***Justification:*** Trivial edits with clear accuracy value.
*   ***Proposed Edit:***
    *   Location: Design doc & `59-01..59-04-PLAN.md`
    *   Change: Apply `N1–N7` during batch resolution.
