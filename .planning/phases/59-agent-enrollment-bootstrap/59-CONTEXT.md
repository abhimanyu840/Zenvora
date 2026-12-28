# Phase 59 Context — Self-Service Agent Enrollment & Bootstrap

**Date:** 2026-12-27
**Baseline commit:** `5697e75` (`feat(phase-58): add hosted lite packaging, PKI/migrate/agent fixes, bootstrap, runbooks, and UAT [HUMAN REVIEW]`)
**Status:** Discussed & locked (`[HUMAN REVIEW]` required for token/enrollment/CA signing before production merge)

## Objective

Make the UI "Add a server" one-line install command (`ui/packages/mfe-connections/src/components/AddServerWizard.tsx`) work end-to-end over standard HTTPS while keeping the native agent gRPC listener (`:9443`) strictly mTLS (`ClientAuth: tls.RequireAndVerifyClientCert` at `gateway/cmd/gateway/main.go:99`).

## Reusable Assets (verified on disk)

- **Atomic single-use token DB function:** `consume_enrollment_token(p_token_hash TEXT, p_host_id TEXT)` (`SECURITY DEFINER`, revokes `PUBLIC`, grants `zenvora_app`) — `storage/postgres/migrations/00007_saas_connections.sql:78-109`
- **Token lifecycle API:** `GET/POST/DELETE /api/v1/connections/agents/enrollment-tokens` — `api/app/routers/connections.py:2184-2240`
- **Install command builder:** `build_install_commands()` — `api/app/routers/connections.py:1774-1794`
- **Wizard UI:** `ui/packages/mfe-connections/src/components/AddServerWizard.tsx` (Steps 1–3 + host arrival polling)
- **Crypto library:** `cryptography==51.0.1` already pinned in `api/requirements.txt` (zero new Python dependencies)
- **PKI conventions:** ECDSA P-256 CA + 90-day leaf certs with `spiffe://zenvora/tenant/<tid>/host/<hid>` SAN — `gateway/cmd/pki/main.go:28-31`
- **Reverse proxy:** `deploy/compose/reverse-proxy/Caddyfile:18` already proxies `/api/*` to `api:8000`
- **Agent unit & env template:** `deploy/agent/zenvora-agent.service`, `deploy/agent/agent.env.example`

## Locked Decisions

### 1. Scope — Option A (Linux-first)
- **In scope:** Linux (`amd64` + `arm64`) — `install.sh`, `agent-core` release binaries, `ca.crt`, and `checksums.sha256`.
- **Default install mode:** `systemd` service (`deploy/agent/zenvora-agent.service` + `/etc/zenvora/agent.env` mode `0600`), with `--no-systemd` fallback for containers/local dev.
- **Out of scope / follow-up:** Windows PowerShell automated enrollment (`windows_amd64` `.ps1` + `agent-core.exe`) — UI labels it clearly as manual/preview until a follow-up phase.

### 2. Signing Architecture — Option A (API signs CSRs directly)
- **Implementation:** FastAPI `api/` signs incoming CSRs using existing `cryptography==51.0.1`.
- **Configuration:** Read-only `ZENVORA_ENROLL_CA_CERT` and `ZENVORA_ENROLL_CA_KEY` env vars (mounted read-only in `deploy/compose/compose.hosted-lite.yml` when enrollment is enabled).
- **Fail-closed behavior:** If enrollment CA cert/key are not configured, `POST /api/v1/agents/enroll` returns `503` with a clear configuration error, and `build_install_commands()` does not emit fake `'<SHA256_CA_PIN>'` placeholders.
- **Security trade-off accepted (deferred hardening):** Mounting `ca.key` into the API container is acceptable for Hosted Lite / MVP; a dedicated internal Go signing sidecar (reusing `gateway/cmd/pki`) is noted as a future hardening path.
- **Review gate:** Marked `[HUMAN REVIEW]` per `AGENTS.md` (agent enrollment, tokens, and cert signing).

### 3. Artifact Serving — Option A (`api/` `/api/v1/agent-dist/*`)
- **Endpoints (public read-only, allowlisted filenames only — no path traversal):**
  - `GET /api/v1/agent-dist/install.sh`
  - `GET /api/v1/agent-dist/ca.crt`
  - `GET /api/v1/agent-dist/checksums.sha256`
  - `GET /api/v1/agent-dist/agent-core-linux-amd64`
  - `GET /api/v1/agent-dist/agent-core-linux-arm64`
- **Backing directory:** `ZENVORA_AGENT_DIST_DIR` (configurable env var).
- **Ingress:** Reuses existing `Caddyfile:18` (`/api/*` -> `api:8000`); no new public ports or `:9443` mTLS changes.

### 4. Enrollment Mechanism & Cert Lifecycle — Option A (`openssl` CSR in `install.sh`)
- **Keygen/CSR:** Generated on the host via `openssl` (ECDSA P-256) inside `install.sh`. Private key never leaves the host. Zero new Rust dependencies; preserves `agent-core` release binary budget (`<= 7 MiB`, `AGENTS.md`).
- **Enrollment endpoint:** `POST /api/v1/agents/enroll` (public, token-authenticated, rate-limited):
  - Request: `{ enroll_token, host_id, csr_pem }` (bounded sizes, sanitized `host_id` suitable for SPIFFE URI segment).
  - Validates CSR signature, ECDSA/RSA key strength, and rejects client-supplied SAN/CA extensions (server sets `BasicConstraints(ca=False)`, `ExtendedKeyUsage(CLIENT_AUTH)`, and `URI:spiffe://zenvora/tenant/<tid>/host/<hid>`).
  - Atomically consumes token via `consume_enrollment_token(sha256(token), host_id)`.
  - Returns `{ client_cert_pem, ca_cert_pem, tenant_id, host_id, gateway_addr, not_after }`.
- **CA pinning:** `build_install_commands()` computes the real DER SHA-256 fingerprint of `ZENVORA_ENROLL_CA_CERT` for `--ca-pin`, verifies it in `install.sh` against the downloaded `ca.crt`, and never emits `'<SHA256_CA_PIN>'`.
- **URL separation:** `curl .../api/v1/agent-dist/install.sh` uses the API/public HTTPS origin (`ZENVORA_PUBLIC_BASE_URL` or configured API origin); `--gateway-addr` points to the `:9443` mTLS gRPC endpoint.
- **Leaf cert TTL:** `90` days (matching `gateway/cmd/pki/main.go:30`).
- **Renewal:** Deferred to a future phase (initial enrollment only in Phase 59).

## Deferred Items

- Windows PowerShell one-line enrollment (`windows_amd64`).
- Automated leaf certificate rotation/renewal before 90-day expiry.
- Dedicated internal signing sidecar so `ca.key` is isolated from the `api` container.
- Human security review & real-server validation (per `docs/validation/real-server-validation-register.md`).
