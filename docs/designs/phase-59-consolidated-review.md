# Phase 59 Consolidated EGM Brainstorm & Goldfish Review Report

* **Target:** `docs/designs/phase-59-agent-enrollment-bootstrap.md` (+ `.planning/phases/59-agent-enrollment-bootstrap/59-01..59-04-PLAN.md`)
* **Baseline commit:** `5697e75`
* **Date:** 2026-12-27
* **Reviewers:** `egm-design`, `egm-zoom-out`, `egm-inventive-catalyst`, `egm-implementation-readiness`, `egm-codebase-details` (5 fresh-context parallel subagents)

## Executive Summary

All 5 reviewers found concrete architectural and implementation defects that would either duplicate existing code, leak secrets, or fail on first boot in Hosted Lite. **Do not execute Plans `59-01..59-04` as currently written.** Resolve the blockers below in the design doc and plans first.

---

## Consolidated Findings (Deduplicated & Prioritized)

### 🔴 Blockers (must fix before execution)

| # | Finding | Sources | Key Evidence | Fix |
|---|---|---|---|---|
| **B1** | **Duplicate enrollment endpoint:** `POST /api/v1/connections/agents/enroll` already exists (`connections.py:2262-2295`), calling `consume_enrollment_token(%s, %s)` AND upserting the `entities` host row (`connections.py:853-910`). Adding a second `POST /api/v1/agents/enroll` splits contracts (`enrollment_token` vs `enroll_token`, `409` vs `401`) and leaves an unverified enrollment path open. | `egm-zoom-out`, `egm-codebase-details` | `api/app/routers/connections.py:229-234,853-926,2262-2295` | **Extend** the existing `POST /api/v1/connections/agents/enroll` to require/verify `csr_pem` and return signed certs; do **not** create a second enrollment router. |
| **B2** | **Root `ca.key` + `gateway.key` exposed to internet-facing `api` container:** Mounting the entire `ZENVORA_PKI_DIR` into `services.api` exposes both the root CA key (cross-tenant cert forgery) and `gateway.key` (MITM). | `egm-design`, `egm-inventive-catalyst` | `scripts/bootstrap-hosted-lite.sh:11,244-258`; `compose.hosted-lite.yml:112`; `Caddyfile:18-20` | **Never** mount `ZENVORA_PKI_DIR` into `api`. Mint a dedicated `pathlen:0` **enrollment sub-CA** (`enroll-ca.crt` + `enroll-ca.key`), mount *only* those two files into `api` (owned by `10001:10001`, mode `0600`), keep root `ca.key` strictly `root:root 0600` on host. *(Note: `agent.crt` carries full chain `leaf + enroll-ca`.)* |
| **B3** | **Guaranteed `EACCES` on startup (UID/GID/mode + SELinux `:Z`):** `bootstrap-hosted-lite.sh` sets `PKI_DIR` to `0750 root:${GATEWAY_GID}` (`101`) and `ca.key` to `0600 root:root`, while `api` runs as `10001:10001`. `bootstrap-hosted-lite.sh` is not even in Plan 59-03, and compose volume mounts omit `:ro,Z`. | `egm-design`, `egm-implementation-readiness`, `egm-codebase-details`, `egm-zoom-out` | `scripts/bootstrap-hosted-lite.sh:235,244-258`; `Containerfile.api:13,21`; `compose.hosted-lite.yml:108` | Resolved cleanly by **B2** (dedicated `enroll-ca.*` files owned by `10001:10001` in a separate bind mount with `:ro,Z`), plus adding `scripts/bootstrap-hosted-lite.sh` explicitly to Plan 59-03. |
| **B4** | **`RequestValidationError` echoes raw `enroll_token` in HTTP `422` responses:** `api/app/main.py:130-132` only strips `input` when `"secret"` is in `loc`. Any validation error on `enroll_token` / `enrollment_token` leaks the raw token back in JSON. | `egm-implementation-readiness` | `api/app/main.py:124-135` | Update `validation_error_handler` to scrub any `loc` containing `token`, `secret`, or `csr_pem`. |
| **B5** | **Unauthenticated enroll endpoint has zero rate limiting, HTTP body cap, or concurrency cap:** `Caddyfile:18-20` forwards `/api/*` straight to `api:8000` with no rate limit; the `16 KiB` cap is only checked *after* JSON parsing. An attacker can exhaust `api` CPU/workers with oversized JSON or RSA CSRs. | `egm-design`, `egm-implementation-readiness` | `Caddyfile:18-20`; `api/app/main.py:66-120` | Add strict pre-parse request body cap (`<= 32 KiB`), per-IP + global Valkey-backed rate limit (Valkey is already in `compose.hosted-lite.yml:50-65`), and ECDSA P-256-only (or bounded concurrency) CSR verification. |
| **B6** | **`host_id` spoofing/collision within a tenant:** `consume_enrollment_token()` unconditionally sets `bound_host_id = p_host_id`, and `_consume_enrollment_token_sync()` does `ON CONFLICT ... DO UPDATE` on `entities`. A leaked token can mint a valid SPIFFE cert for an existing production host and overwrite its entity attributes. | `egm-design`, `egm-inventive-catalyst`, `egm-zoom-out` | `00007_saas_connections.sql:93`; `connections.py:884-903` | Reject enrollment with `409 Conflict` (before consuming token) if `host_id` already exists as an active enrolled host unless `allow_re_enroll=true` or pre-bound `expected_host_id` was set at token creation. |

---

### 🟡 Majors (fix in updated plan)

| # | Finding | Sources | Fix |
|---|---|---|---|
| **M1** | **Serve artifacts from Caddy instead of FastAPI:** `Caddyfile:4-8,23-27` already sets `X-Content-Type-Options: nosniff` globally and runs `file_server`. Exempt `/api/v1/agent-dist/*` from `encode gzip` (`Caddyfile:2`). | `egm-zoom-out`, `egm-design` | Mount `${ZENVORA_AGENT_DIST_DIR}:ro,Z` into Caddy and serve `/api/v1/agent-dist/*` directly with `file_server` (no Python binary streaming). |
| **M2** | **`AgentOnboardingTab.tsx` missed in Plan 59-04:** Second live consumer of `createEnrollmentToken()`, `install_commands`, and duplicate `buildDemoInstallCommands()`. | `egm-codebase-details` | Include `ui/packages/mfe-connections/src/tabs/AgentOnboardingTab.tsx` in Plan 59-04 and extract/share `buildDemoInstallCommands()`. |
| **M3** | **Pin-before-exec bootstrap trust:** Checking `--ca-pin` *inside* `install.sh` does nothing if `curl .../install.sh | sudo sh` already ran an unverified script. Also sign `checksums.sha256` out-of-band (Ed25519, matching `SEC-15`). | `egm-design`, `egm-inventive-catalyst` | For self-signed deployments, emit a pin-before-exec command that fetches `ca.crt`, verifies DER SHA-256 against the pin, and passes `--cacert` before executing `install.sh`. |
| **M4** | **Token leakage on CLI argv (`ps` / shell history):** Passing `--enroll-token '<tok>'` exposes tokens via `/proc/<pid>/cmdline` and `~/.bash_history`. | `egm-design`, `egm-inventive-catalyst` | Read token via `ZENVORA_ENROLL_TOKEN` env var or `--enroll-token-stdin` in `install.sh`, unset immediately after POST, and use short interactive TTL (15–30 min). |
| **M5** | **90-day cert lifecycle visibility & revocation metadata:** Without tracking `serial_number` / `not_after` / `revoked_at`, hosts silently expire on day 90 and stolen keys stay valid for 90 days. | `egm-design`, `egm-inventive-catalyst` | Record `cert_serial` and `cert_not_after` on enrollment (reuse audit/host metadata) so UI can warn before expiry and a future gateway denylist can revoke without a schema retrofit. |
| **M6** | **`install.sh` runtime/idempotency gaps:** Missing `id -u` root check, `ZENVORA_DOMAIN_NAME`, IPv6 URL parsing, `zenvora-agent` user creation + `chown`, binary install path `/usr/bin/zenvora-agent` (`0755`), embedded `zenvora-agent.service` heredoc (not in dist allowlist), `openssl ecparam -noout`, explicit `python3`/`jq` requirement, atomic staging/rollback on partial failure. | `egm-implementation-readiness`, `egm-codebase-details`, `egm-design` | Spell out every item explicitly in Plan 59-03. |
| **M7** | **Missing DB/DI/error contracts & `request: Request` parameter:** `create_enrollment_token()` lacks `request: Request`; `request.base_url` behind Caddy returns `http://api:8000` without `--proxy-headers`; `connections.py:2222` derives internal `https://gateway:9443`. | `egm-implementation-readiness`, `egm-design`, `egm-zoom-out` | Require explicit `ZENVORA_PUBLIC_BASE_URL` and `ZENVORA_GATEWAY_MTLS_URL` in Compose/`.env.hosted`; fail closed if missing; define exact `actor_id=None` audit call and `sign_agent_csr()` order (load/validate CA + CSR before consuming token). |
| **M8** | **File action tags missing (`Create`/`Modify`/`Delete`) & `build_install_commands()` return shape ambiguous (`{}` vs `null`)** | `egm-codebase-details`, `egm-implementation-readiness` | Tag every file `Create`/`Modify`; return `{}` (never `null`) when unconfigured so `AddServerWizard.tsx:218-221` stays safe; update all callers. |

---

### 🟢 Nits

- **N1:** Use `0640` (group `zenvora-agent`) for `agent.crt` / `ca.crt` instead of `0644`.
- **N2:** Fix 5 minor 1-line citation drifts (`connections.py:1774-1793`, `00007_saas_connections.sql:79-106`, `agent.env.example:19-21`, `agent-core/src/lib.rs:96-101`, `Caddyfile:11-27`).
- **N3:** Explicitly reuse `hash_bearer_token()` (`api/app/auth.py`).
- **N4:** Simplify CSR policy to ECDSA P-256 only (matches `gateway/cmd/pki/main.go` and `install.sh`).
- **N5:** Verify `ca_key` public key matches `ca_cert` public key in `load_enrollment_ca()`.
- **N6:** `checksums.sha256` must use plain basenames (`agent-core-linux-amd64`) so `sha256sum -c` works from any temp directory.
- **N7:** Verify actual test-runner invocations (`pytest`, `vitest`) on disk before executing plans.

---

## Traceability Matrix

| Design Area | Raw Reviewer Findings | Consolidated ID |
|---|---|---|
| Enrollment API & DB | `egm-zoom-out` #1, `egm-codebase-details` #1, #8 | **B1**, **N3** |
| PKI / Sub-CA Isolation | `egm-design` #1, `egm-inventive-catalyst` #1 | **B2** |
| Container UID/GID & `:Z` | `egm-design` #2, `egm-impl` #1, `egm-codebase` #2, `egm-zoom-out` #3 | **B3** |
| Validation Secret Scrubbing | `egm-impl` #2 | **B4** |
| Rate Limit & Body Cap | `egm-design` #3, `egm-impl` #4, `egm-codebase` #6 | **B5** |
| `host_id` Impersonation | `egm-design` #4, `egm-inventive-catalyst` #4, `egm-zoom-out` #5 | **B6** |
| Static Serving & Gzip | `egm-zoom-out` #2, `egm-design` #11 | **M1** |
| Second UI Consumer | `egm-codebase` #4 | **M2** |
| Pin-Before-Exec Trust | `egm-design` #5, `egm-inventive-catalyst` #2 | **M3** |
| CLI Token Exposure | `egm-design` #6, `egm-inventive-catalyst` #3 | **M4** |
| 90d Expiry & Revocation | `egm-design` #7, `egm-inventive-catalyst` #5 | **M5** |
| `install.sh` Completeness | `egm-design` #8, `egm-impl` #5, `egm-codebase` #3 | **M6** |
| Compose URLs & DI | `egm-design` #9, `egm-impl` #3, #4, #6, `egm-zoom-out` #3 | **M7** |
| Plan Clarity & Citations | `egm-codebase` #5, #7, #9, `egm-impl` #7, #9, #10, `egm-zoom-out` #4 | **M8**, **N1–N7** |
