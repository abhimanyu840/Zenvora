# Phase 58 — Hosted Deployment & Real-Server Pilot Readiness

*   **Author:** Abhimanyu Kumar
*   **Status:** Implemented Locally — DEFERRED_TO_REAL_SERVER_VALIDATION
*   **Date:** 2026-12-24
*   **Baseline Commit:** `06ef7ba` (`main`)

--------------------------------------------------------------------------------

## Overview

Phase 58 closes the gap between a locally validated Windows Podman/WSL2 developer stack and a reproducibly deployed, operationally usable Zenvora instance connected to real infrastructure. It delivers a hardened **single-VM Linux Hosted Lite deployment (Stage 1)** and validates **outbound-first telemetry ingestion from a real pilot environment (Stage 2)**, gated behind a strict **Pre-Entry Gate 0** that finishes Phase 57 Stage 1 verification and classifies every open security review item before any port is exposed on a real host.

The outcome is reported as one of four unambiguous states — `HOSTED_READY`, `PILOT_VALIDATED`, `BLOCKED`, or `DEFERRED_TO_REAL_SERVER_VALIDATION` — preserving the existing evidence taxonomy and never promoting local or simulated checks into live-system proof.

## The Problem

Zenvora's core agent, gateway, storage, API, and UI components have been built and exercised on local Windows development workstations, but the platform cannot yet be handed to an operator to deploy on a real Linux VM and connect to real customer infrastructure. Seven verified codebase gaps block or compromise a hosted deployment today:

1. **No hosted application packaging (`deploy/compose/compose.yml:1-106`):** The existing Compose file defines only backing stores (`postgres`, `clickhouse`, `valkey`, `kafka`, `seaweedfs`) with `0.0.0.0` port bindings, default development passwords, and no Valkey authentication. It contains zero Containerfiles and zero application services (`gateway`, `api`, `ui`, `migrate`, TLS reverse proxy).
2. **Valkey authentication breaks API health checks (`api/app/config.py:94-105`, `api/app/services/health_probe.py:92-106`, `api/app/main.py:151-200`):** Previously, `_parse_valkey_endpoint()` dropped passwords from `ZENVORA_VALKEY_URL`, and both `health_probe.py` and `main.py`'s `/readyz` sent unauthenticated RESP `PING`. Enabling Valkey auth marked `/readyz` as `503` (`not_ready`). *(Remediated and unit-tested under `B-1`; see [phase-58-blocker-remediation-report.md](../validation/phase-58-blocker-remediation-report.md).)*
3. **Hardcoded database and admin credentials in bootstrap (`storage/postgres/migrations/00001_init_core.sql:5-11`, `storage/cmd/migrate/main.go:42,130,138-174`):** Migration `00001` creates `zenvora_app` with literal `PASSWORD 'dev_app_pw'`, and `migrate seed` inserts the publicly known wildcard admin token `hb_dev_token_local_only_00000001`. *(Remediated and unit-tested under `58-03`: fail-closed `checkSeedAllowed` + idempotent `bootstrap-hosted`; POSIX mode tests skipped on Windows; see [phase-58-pilot-report.md](../validation/phase-58-pilot-report.md).)*
4. **Development PKI tool cannot issue hosted certificates (`gateway/cmd/pki/main.go:40-163,183-186,219-225`):** Previously, `gateway/cmd/pki` hardcoded gateway SANs to `localhost`/`127.0.0.1`, generated a single `agent.crt`, and overwrote `ca.key` on every run, preventing remote hosts from validating a hosted VM FQDN/IP or receiving distinct client identities. *(Remediated and unit-tested under `58-02`: `--mode all|init|gateway|client`, custom SANs, and non-destructive `ca.key` guard; POSIX mode tests skipped on Windows; see [phase-58-pilot-report.md](../validation/phase-58-pilot-report.md).)*
5. **Broken Linux agent systemd unit and wrong default port (`deploy/agent/zenvora-agent.service:12`, `agent/crates/agent-core/src/lib.rs:92,146-200`):** Previously, the shipped systemd unit passed `--config /etc/zenvora/agent.yaml`, which the `agent-core` library crate (backing the `zenvora-agent` binary) does not implement and silently ignores, while defaulting `gateway_addr` to `:4317` (OTLP) instead of `:9443` (native mTLS). *(Remediated and unit-tested under `58-02`: `EnvironmentFile=/etc/zenvora/agent.env` + `:9443` default; see [phase-58-pilot-report.md](../validation/phase-58-pilot-report.md).)*
6. **Unverified network/storage pilot target (`collectors/internal/storagepacks/`, `collectors/internal/snmp/collector.go:94-100,153`):** Only `hitachicm` (Hitachi Configuration Manager pack) exists under `storagepacks/` (no Brocade SAN pack), and `snmp.Collector.Collect()` executes scalar `client.Get()` only (without wiring `bulk.go` table walks) with hardcoded SNMPv3 `SHA256`+`AES`. A built-in `brocade-fos-rest` preset exists for Fabric OS REST API switches (`api/app/telemetry_presets.py:182-204`) but is untested on live hardware.
7. **Unclosed Gate 0 prerequisites (`docs/implementation/phase-49/end-to-end-test-report.md:8`, `docs/validation/gsd-progress-status-2026-12-24.md:214`):** Phase 57 Stage 1 had open failures (`S1` port conflict / clean re-run, `S6` missing `jsonschema` in `api/.venv`, `S8` timeout re-run), and Phase 55's six `[HUMAN REVIEW]` items had not been merged into [real-server-validation-register.md](../validation/real-server-validation-register.md). *(Reconciled under `58-01`: `S1` **`PASS`**, `S6` `EXCEPTION_PENDING_PACKAGE_APPROVAL`, `S8` **`FAIL`** (`661ms` vs `<500ms` latency assertion), PG migrations `28`, and `10a..10f` merged into the register; see [phase-58-pilot-report.md](../validation/phase-58-pilot-report.md).)*

**Proposed solution:** Enforce Gate 0 closure first, then package a dedicated single-VM Hosted Lite Compose stack with minimal surgical fixes to the four pre-deployment blockers (Valkey `AUTH`, hosted PKI SAN/client issuance, non-seed credential bootstrap, and agent systemd unit), validate persistence, RLS, TLS, and backup/restore on a real Linux VM (Stage 1), and execute an outbound-first real-infrastructure pilot against one real Linux host and one real SNMP/Brocade target (Stage 2).

## Goals

*   **Gate 0 (Pre-Entry Prerequisite):** Close Phase 57 Stage 1 (`S1`, `S6`, `S8` passed or explicitly excepted), record the baseline commit and working tree, confirm Linux VM availability, and classify every item in `real-server-validation-register.md` plus Phase 55's six `[HUMAN REVIEW]` items as `HOSTED_LITE_BLOCKER` or `DEFERRED_NON_BLOCKER`.
*   **Stage 1 (`HOSTED_READY`):**
    *   Deliver a reproducible single-VM Linux Lite deployment (`compose.hosted-lite.yml` + multi-stage Containerfiles) with persistent volumes and zero publicly exposed database or Valkey ports.
    *   Enforce zero development credentials or checked-in certificates: fresh per-deployment CA and separate gateway/agent/collector mTLS certs, TLS reverse proxy (`:443`) in front of UI and API, `0600` host-managed secret files, authenticated Valkey with green `/readyz`, rotated `zenvora_app` password, and non-seed admin token bootstrap.
    *   Verify non-superuser `zenvora_app` RLS isolation, service persistence across restarts, and a tested backup-and-restore procedure covering Postgres, ClickHouse, and PKI/secrets.
    *   Publish evidence-backed installation, upgrade, backup/restore, secret rotation, and troubleshooting runbooks.
*   **Stage 2 (`PILOT_VALIDATED`):**
    *   Connect at least one real Linux server via `zenvora-agent` strictly outbound over mTLS `:9443`, proving certificate validation, live metric ingestion, WAN disconnect SQLite buffering, and zero-loss replay on reconnect.
    *   Connect one real network or storage device (preferably a Brocade SAN switch or supported SNMP device, subject to actual access) via `zenvora-site-collector` strictly outbound over mTLS `:9443`, proving `sitebuf` WAN buffering and replay without assuming unverified device packs.
    *   Verify that an operations user can log in over HTTPS, inspect live pilot metrics and alerts, and understand system health.
*   **Honest Reporting:** Report strictly separated Stage 1 and Stage 2 verdicts using the existing evidence taxonomy (`UNIT_TESTED` through `LIVE_SYSTEM_TESTED` / `DEFERRED_TO_REAL_SERVER_VALIDATION`) and one final status (`HOSTED_READY`, `PILOT_VALIDATED`, `BLOCKED`, or `DEFERRED_TO_REAL_SERVER_VALIDATION`).

## Non-Goals

*   **No Kubernetes, k3s, Helm, or multi-node HA certification:** Single-VM Linux Compose Lite only; Helm remains a future deployment target.
*   **No Standard-profile certification:** Kafka, SeaweedFS, and the unsigned `FlowsColdArchiver` (Standard-profile SeaweedFS S3 cold-tier archiver) S3 `PUT` defect remain explicitly out of scope for Lite and tracked as Standard-profile blockers.
*   **No absorption of Phase 57 Stage 1 failures:** `S1`, `S6`, and `S8` must close before Phase 58 begins, not be hidden inside Phase 58 tasks.
*   **No mandatory inbound VPN polling architecture:** First pilot is outbound-only from the customer network; VPN polling remains a separate future option if a specific integration requires it.
*   **No new monitoring engines, AI features, Rust rewrites, or broad UI redesign:** Only surgical fixes directly required to deploy and run the hosted Lite pilot are in scope.
*   **No unverified claims:** Never claim Brocade/SNMP readiness without live-device tests, never waive Critical/High exposed-deployment security items silently, and never promote local/simulated evidence to `LIVE_SYSTEM_TESTED`.

## Open Questions

*   **Question 1 (Target Linux VM):** What Linux distribution, memory/CPU sizing (`>= 4 GiB` RAM), container runtime (`podman compose` vs `docker compose`), and network identity (DNS FQDN vs static IP) are provisioned for the Stage 1 hosted VM? If no Linux VM is available yet, Stage 1 local preparation can finish but hosted deployment will report `BLOCKED`.
*   **Question 2 (Browser TLS Certificate Source):** On `:443`, will the reverse proxy obtain a public ACME/Let's Encrypt certificate for a real DNS domain, or terminate HTTPS using a private/enterprise CA certificate installed on pilot operator browsers?
*   **Question 3 (Stage 2b Switch Access & SNMP Capabilities):** Which exact SNMP/storage device (for example, Brocade switch model and Fabric OS version) is accessible for Stage 2b, which SNMP version/auth protocol does it require (`v2c`, `v3 SHA1/AES`, or `v3 SHA256/AES`), and do scalar OIDs satisfy the initial pilot or are indexed FC port tables (`GetBulk`) required?
*   **Question 4 (Human Security Sign-Off):** Who will review and sign off on the `HOSTED_LITE_BLOCKER` subset of `[HUMAN REVIEW]` items (`#1`, `#2a`, `#3a`, `#3b`, `#4`, `#6`, and Phase 55 `10a`, `10c`, `10f` in `real-server-validation-register.md`) before the hosted instance is exposed to real pilot infrastructure?

## Critical User Journeys (CUJs)

### CUJ 1: Operator Provisions and Verifies a Hosted Lite Instance (Stage 1)

*   **Given**: Gate 0 is closed, a fresh Linux VM with Podman or Docker Compose is available, and host firewall rules allow only `:443` (HTTPS) and `:9443` (agent/collector mTLS).
*   **When**: The operator runs the hosted bootstrap script to generate `0600` secrets and a deployment-unique PKI, starts `compose.hosted-lite.yml`, runs database migrations with `zenvora_app` password rotation and random pilot admin token creation, and runs the post-deploy verification script.
*   **Then**: All Lite services (`postgres`, `clickhouse`, `valkey`, `gateway`, `api`, `reverse-proxy`) reach healthy state; internal `http://127.0.0.1:8000/readyz` reports `{"status": "ready"}` with authenticated Valkey; zero database/Valkey ports are exposed on public interfaces; non-superuser `zenvora_app` RLS tests block cross-tenant queries; and restarting the stack preserves all persisted data.

### CUJ 2: Operator Backs Up and Recovers Hosted Lite State (Stage 1)

*   **Given**: A running Hosted Lite instance with persisted tenant metadata, host metrics, and active deployment PKI.
*   **When**: The operator executes the documented backup procedure (Postgres dump, ClickHouse backup/freeze, and encrypted/restricted `/etc/zenvora/pki` + secrets archive), simulates a volume loss or clean VM rebuild, and executes the documented restore procedure.
*   **Then**: Services restart cleanly, historical metrics and tenant records match pre-backup counts, and existing pilot agents reconnect over mTLS without re-issuing certificates.

### CUJ 3: Pilot Linux Host Streams Telemetry Outbound Across a WAN Outage (Stage 2a)

*   **Given**: A `HOSTED_READY` instance and one real Linux server outside the hosted network provisioned with a deployment-signed SPIFFE client certificate and the fixed `zenvora-agent.service`.
*   **When**: The operator starts `zenvora-agent` (outbound `:9443` mTLS), confirms live CPU/memory/disk/network metrics arrive in ClickHouse and the UI, blocks outbound `:9443` for a timed outage window, and restores connectivity.
*   **Then**: Invalid/expired client certificates are rejected by the gateway; during the outage `agent-buffer` retains metrics on disk without crashing or exceeding its RSS cap; after reconnection buffered metrics replay cleanly without duplicate series corruption.

### CUJ 4: Pilot Site Collector Polls a Real SNMP/Brocade Target Across a WAN Outage (Stage 2b)

*   **Given**: A `HOSTED_READY` instance and a real network or storage target (such as a Brocade SAN switch) reachable on a private customer network where `zenvora-site-collector` is deployed with its own SPIFFE client certificate.
*   **When**: `zenvora-site-collector` polls the target locally and forwards telemetry strictly outbound over mTLS `:9443` with gzip compression, experiences a simulated WAN disconnect, and reconnects.
*   **Then**: No inbound port is opened into the customer network; `sitebuf` (`ZSB1` Site Collector disk buffer format) buffers envelopes on disk during the disconnect and replays them on reconnect; real device telemetry is queryable in Zenvora and tagged `LIVE_SYSTEM_TESTED` (or the stage is reported `DEFERRED_TO_REAL_SERVER_VALIDATION` / `BLOCKED` if no real device is available).

### CUJ 5: Operations User Accesses and Triages Live Pilot Data (Stage 2)

*   **Given**: A `HOSTED_READY` instance ingesting real telemetry from Stage 2a/2b targets.
*   **When**: An operations user opens `https://<hosted-fqdn>/login`, expands **Advanced**, pastes the pilot **API Bearer Token** (read from the `0600` `--token-out` file, matching `LoginPage.tsx` and `api/app/auth.py:100-115`), inspects the host/device inventory, metrics charts, and alert rules, and triggers a controlled threshold alert.
*   **Then**: The UI loads over HTTPS with no mixed-content or CORS errors, SSE live updates stream through the reverse proxy without buffering stalls, real pilot metrics render accurately, and the alert fires and clears as expected.

## Technical Plan (Architecture)

Phase 58 uses a **dual-plane single-VM Lite architecture** separated into three sequential gates: **Gate 0** (pre-entry verification), **Stage 1** (`HOSTED_READY` deployment on one Linux VM), and **Stage 2** (`PILOT_VALIDATED` outbound-only real-infrastructure pilot). No production code is expanded for Kubernetes, Kafka, SeaweedFS, or new monitoring engines.

### 1. System Topology & Network Boundaries

```text
  Customer / Pilot Network (ZERO inbound ports required)
  +----------------------------------------------------------+
  |  Linux Pilot Host                SNMP / Brocade SAN      |
  |  [zenvora-agent]                 [Target Switch/Device]  |
  |  - /proc metrics                           ^             |
  |  - agent-buffer (SQLite)                   | local SNMP  |
  |  - SPIFFE client cert            [zenvora-site-collector]|
  |        |                         - sitebuf (ZSB1 + gzip) |
  |        |                         - SPIFFE client cert    |
  +--------|-----------------------------------|-------------+
           | outbound mTLS :9443               | outbound mTLS :9443
           +-----------------+-----------------+
                             |
                             v
  Hosted Linux VM (Firewall: :443 & :9443; add :80 only for HTTP-01 ACME)
  +----------------------------------------------------------+
  |  Public/LAN Ports:                                       |
  |    :443  -> reverse-proxy (Caddy, TLS term.)             |
  |               |-- /*      -> static /srv/ui (SPA)        |
  |               +-- /api/*  -> api:8000 (flush_interval -1 |
  |                              on /api/v1/metrics/stream)  |
  |    :9443 -> gateway (raw mTLS, SPIFFE SAN verification)  |
  |                                                          |
  |  Internal Compose Network (ZERO host port bindings):     |
  |    gateway (0.0.0.0:9443, :4317, :4318, :8081 probes)    |
  |       |-> QUEUE_BACKEND=lite                             |
  |       |-> ZENVORA_LITE_SPOOL_DIR=/var/lib/zenvora/spool  |
  |       |-> ZENVORA_TLS_* + ZENVORA_LIVE_INTERNAL_KEY      |
  |       +-> clickhouse:8123/:9000   (persistent volume)    |
  |       +-> postgres:5432           (persistent volume)    |
  |    api:8000 (/readyz internal only)                      |
  |       |-> ZENVORA_DEPLOYMENT_PROFILE=lite                |
  |       |-> ZENVORA_GATEWAY_LIVE_URL=http://gateway:4318   |
  |       |-> ZENVORA_LIVE_INTERNAL_KEY (shared w/ gateway)  |
  |       +-> postgres:5432 (non-superuser zenvora_app RLS)  |
  |       +-> clickhouse:8123                                |
  |       +-> valkey:6379 (0600 valkey.conf, RESP2 AUTH)     |
  |    migrate (one-shot init container, migrator role)      |
  |                                                          |
  |  Host-Side Secret & PKI Storage (mode 0700 / 0600):      |
  |    /etc/zenvora/secrets/  (DB, ClickHouse, Valkey, env)  |
  |    /etc/zenvora/pki/      (unique CA + gateway + clients)|
  +----------------------------------------------------------+
```

**Dual-plane port rationale:** Browser UI and `/api/*` terminate standard HTTPS on `:443` at Caddy (same origin eliminates CORS drift; `flush_interval -1` disables response buffering for `/api/v1/metrics/stream` SSE streams). Port `:80` is opened only when using public HTTP-01 ACME (per Open Question 2). Agent and Site Collector mTLS terminates directly on `gateway:9443` so raw client certificates reach `gateway` intact for SPIFFE SAN extraction (`spiffe://zenvora/tenant/<tid>/host/<hid>`). Internal backing stores (`postgres`, `clickhouse`, `valkey`), `api:8000` (including `/readyz`), and `gateway:8081` have zero host `ports:` bindings.

### 2. Gate 0 — Pre-Entry Prerequisite (Not Absorbed Into Phase 58 Implementation)

Gate 0 completes before Stage 1 begins:

1. **Close Phase 57 Stage 1 failures:** *(Executed under `58-01`)* `S1` (`scripts/verify-vertical-slice.ps1`) **`PASS`**, `S6` (`tests/contracts/test_phase48_conformance.py`) **`EXCEPTION_PENDING_PACKAGE_APPROVAL`** (`jsonschema` missing in `api/.venv`), and `S8` (`scripts/verify-api-e2e.ps1`) **`FAIL`** on 1/264 latency assertion (`661ms` vs `<500ms`, not a 180s timeout); see [phase-58-pilot-report.md](../validation/phase-58-pilot-report.md).
2. **Baseline & state record:** *(Executed under `58-01`)* Recorded `git rev-parse HEAD` (`06ef7ba`), PG migrations `28` (`00001..00028`, CH `4`), and reconciled `.planning/STATE.md` to `06ef7ba`.
3. **Target environment confirmation:** Verify whether a real Linux VM (`>= 4 GiB` RAM, Podman or Docker Compose) and pilot infrastructure (1 Linux host + 1 real SNMP/Brocade target) exist. If unavailable, local preparation proceeds and Stage 1/2 are reported `BLOCKED` / `DEFERRED_TO_REAL_SERVER_VALIDATION`.
4. **Unified `[HUMAN REVIEW]` triage:** *(Executed under `58-01`)* Merged the 6 `[HUMAN REVIEW]` items in `55-VERIFICATION.md` (split into `10a..10f`) into [real-server-validation-register.md](../validation/real-server-validation-register.md):

| Register Item | Classification for Hosted Lite | Rationale |
|---|---|---|
| `#1` Phase 42 gates `G0-1..G0-7` | `HOSTED_LITE_BLOCKER` | Auth, RLS, gateway, and secret rules govern the exposed instance. |
| `#2a` Single-node `live.Hub` + bearer auth | `HOSTED_LITE_BLOCKER` | Hosted Lite exposes bearer-token auth and single-node SSE relay (`/api/v1/metrics/stream`). |
| `#2b` Multi-pod Valkey relay / 500+ SSE / OTLP trace path | `DEFERRED_NON_BLOCKER` | Single-VM Lite runs one `gateway` and one `api` instance. |
| `#3a` `ADR-001` trust boundary | `HOSTED_LITE_BLOCKER` | Must verify zero direct DB access from agent/collector hosts (`SEC-11`). |
| `#3b` `ADR-002` CA/mTLS/signing | `HOSTED_LITE_BLOCKER` | Fresh per-deployment CA, SAN validation, and expired/revoked cert rejection. |
| `#4` `00017` `zenvora_app` RLS grants | `HOSTED_LITE_BLOCKER` | Must verify non-superuser `zenvora_app` cross-tenant isolation on live Postgres. |
| `#6` Phase 54 topology RLS & DLQ perms | `HOSTED_LITE_BLOCKER` | Verify `0750`/`0600` DLQ permissions and `zenvora_app` RLS on `entity_relationships`. |
| `10a` Phase 55 security & architecture sign-off (`T-55-01..03, 06, 08..10`) | `HOSTED_LITE_BLOCKER` | Governs config-derived `tenant_id`, Vault redaction, `sitebuf` quotas, and `snmptrap` normalization on pilot collector. |
| `10b` Phase 55 Linux Go race detector (`go test -race`) | `DEFERRED_NON_BLOCKER` | Not required for single-VM pilot runtime; tracked in Linux CI. |
| `10c` Phase 55 systemd unit validation (`zenvora-site-collector.service`) | `HOSTED_LITE_BLOCKER` | Validates pilot collector startup and loopback `/healthz`, `/readyz`, `/metrics`. |
| `10d` Phase 55 `linux/arm64` binary runtime execution | `DEFERRED_NON_BLOCKER` | Single-VM pilot targets `x86_64` unless ARM64 host is selected. |
| `10e` Phase 55 multi-node split-brain HA failover (`InMemoryLeaseStore`) | `DEFERRED_NON_BLOCKER` | Single-collector pilot uses `local_only` fencing. |
| `10f` Phase 55 live WAN outage soak test (`sitebuf`) | `HOSTED_LITE_BLOCKER` | Live `sitebuf` quota eviction, hysteresis backpressure, and replay recovery. |
| `#3c` N-1/N-2 mixed agent fleet | `DEFERRED_NON_BLOCKER` | First pilot runs a single matched agent/collector version. |
| `#3d` `ADR-012` full cold/hot TTL policy | `DEFERRED_NON_BLOCKER` (partial) | Backup/restore drill is in Stage 1; SeaweedFS cold tiering is Standard-profile only. |
| `#3e` `ADR-015` full production arch gate | `DEFERRED_NON_BLOCKER` | Controlled pilot is not a production-ready certification. |
| `#5` Live Vault KVv2 / storage RBAC | `DEFERRED_NON_BLOCKER` | Pilot uses host-managed `0600` secret files; re-classify if pilot uses Vault. |
| `#7` Linux `-race`, `buf`, Helm, WiX MSI | `DEFERRED_NON_BLOCKER` | Not required for single-VM Compose Lite; remains tracked for release CI. |
| `#8` Live ServiceNow/Dynatrace/ManageEngine | `DEFERRED_NON_BLOCKER` | Outside Stage 2 pilot scope (Linux host + SNMP/Brocade target). |
| `#9` K8s/OpenShift, 500k MPS, 24h soak, HA | `DEFERRED_NON_BLOCKER` | Explicitly out of scope for Phase 58 Lite. |

### 3. Stage 1 — Hosted Lite Packaging & Four Surgical Code Fixes

Keep `deploy/compose/compose.yml` untouched for local Windows dev workflows. Add:

*   **Dedicated manifest:** `deploy/compose/compose.hosted-lite.yml` uses fail-closed `${VAR:?required}` references for every secret, `restart: unless-stopped`, persistent named volumes, healthchecks on all services, `QUEUE_BACKEND=lite` + `0.0.0.0` bind overrides on `gateway`, and `ZENVORA_DEPLOYMENT_PROFILE=lite` on `api`. *(Created and validated under `B-2`/`B-5`.)*
*   **Multi-stage Containerfiles** under `deploy/containers/`: `Containerfile.gateway`, `Containerfile.api`, `Containerfile.ui` (builds `/src/ui/dist` and copies into Caddy `/srv/ui`), and `Containerfile.migrate` (builds `storage/cmd/migrate`). All built from repo-root context `.`. *(Created and built locally under `B-3`.)*
*   **Reverse proxy config:** `deploy/compose/reverse-proxy/Caddyfile` serves static `/srv/ui` on `:443`, proxies `/api/*` to `http://api:8000`, sets `flush_interval -1` on `/api/v1/metrics/stream`, sets `ZENVORA_CORS_ORIGINS=https://<hosted-fqdn>`, and keeps `/readyz` internal. **`OQ-2` browser TLS override gap:** `compose.hosted-lite.yml` publishes only `443:443` and `Caddyfile` omits a `tls` directive; neither the HTTP-01 ACME `:80:80` override nor a private-CA cert mount is wired yet — see [hosted-lite-deployment-guide.md](../operations/hosted-lite-deployment-guide.md#browser-tls-oq-2). *(Created and validated under `B-2`.)*
*   **Bootstrap & secret management scripts:** `scripts/bootstrap-hosted-lite.sh` generates random high-entropy passwords into `/etc/zenvora/secrets/` (`0600`, dir `0700`), creates `.env.hosted` (`0600`, never committed), generates fresh deployment PKI, starts backing stores (with `deploy/compose/postgres/01-init-roles.sh` pre-creating `zenvora_app` before migration `00001` runs), runs `migrate up`, and mints a single random pilot admin token (written to a `0600` file) **without ever running `migrate seed`**.

#### Four Surgical Code Fixes Required for Stage 1

1. **Valkey `AUTH` support in `api/` *(completed under `B-1`, `UNIT_TESTED`)*:**
   *   `api/app/config.py:94-105`: `_parse_valkey_endpoint()` returns `(host, port, password)` from `ZENVORA_VALKEY_URL` (falling back to `ZENVORA_VALKEY_PASSWORD`) and exposes `valkey_password` on `Settings`.
   *   `api/app/services/health_probe.py` & `api/app/main.py`: Both `probe_system_health()` (with truncated SHA-256 `valkey_password` cache key fingerprint) and internal `/readyz` share `check_valkey_sync()`.
   *   Unit tests in `api/tests/test_health_probe_valkey.py` cover unauthenticated, authenticated, `-NOAUTH`, and `-WRONGPASS` paths without leaking secrets.
2. **Hosted PKI issuance in `gateway/cmd/pki/main.go`:**
   *   Current `main.go:88-106` hardcodes `localhost`/`gateway`/`127.0.0.1`/`::1`, emits a single `agent.crt`, and overwrites `ca.key`.
   *   Add flags: `--mode all|init|gateway|client` (default `all` preserves legacy dev behavior), `--ca-dir` (defaults to `--out-dir`, reuses existing CA without overwriting `ca.key`), `--dns-names` / `--ip-addrs` for gateway SANs, `--days` (defaults: `365d` CA / `90d` leaf), and `--client-name` + `--tenant-id` + `--host-id` to issue distinct `0600` client certificates for the pilot Linux host and pilot Site Collector (`collector-<site-id>`).
3. **Non-seed hosted bootstrap in `storage/cmd/migrate/main.go`:**
   *   Make `seed` fail-closed: refuse to run unless `ZENVORA_ENV` is explicitly `dev` or `local` (or explicit dev flag).
   *   Add idempotent `bootstrap-hosted` subcommand reading non-default `ZENVORA_APP_DB_PASSWORD` (rejecting empty and `dev_app_pw`), safely rotating `zenvora_app` (and optionally `zenvora_migrator`) with proper SQL literal quoting, upserting the pilot tenant and admin role (`["*"]`), populating `token_prefix` (`00001_init_core.sql:57`), storing only the SHA-256 hash of a `crypto/rand` token in `api_tokens`, and writing the plaintext token once to `--token-out` (`0600`).
4. **Linux agent systemd unit and default port:**
   *   `deploy/agent/zenvora-agent.service:12`: Remove the ignored `--config /etc/zenvora/agent.yaml` argument; load native `ZENVORA_*` env vars (`agent/crates/agent-core/src/lib.rs:92-102`) from required `EnvironmentFile=/etc/zenvora/agent.env` (`0600`, no `-` prefix) with plain `ExecStart=/usr/bin/zenvora-agent` so secrets/config stay out of `/proc/<pid>/cmdline`. Document `ZENVORA_DOMAIN_NAME` (TLS SNI server name matching gateway cert SAN) in `deploy/agent/agent.env.example`.
   *   `agent/crates/agent-core/src/lib.rs:92`: Change default `gateway_addr` from `https://127.0.0.1:4317` (OTLP) to `https://127.0.0.1:9443` (native mTLS).

### 4. Backup, Restore, Upgrade & Rollback Design

*   **Backup scope (all three required together):**
    1. Postgres logical dump (`pg_dump -U zenvora_migrator -d zenvora -Fc --no-owner`) — **never** `zenvora_app` (`NOBYPASSRLS` exports zero rows from RLS tables).
    2. ClickHouse full database backup (`BACKUP DATABASE zenvora TO Disk('backups', ...)` using `deploy/compose/clickhouse/backups.xml`), which covers `metrics_series`, `metrics_samples`, `logs`, `events`, `flows_raw`, `otel_traces`, rollups, MVs, and `goose_db_version`.
    3. Restricted archive (`0600`) of `/etc/zenvora/pki/` and `/etc/zenvora/secrets/` so restored instances preserve agent mTLS trust and credentials.
*   **Rollback reality:** Rollback across **all** Hosted Lite upgrades is **snapshot-based** (restore pre-upgrade Postgres dump + ClickHouse snapshot + previous image tags), never `goose down` (for example, `00017_u20_saas_completeness.sql` has no `-- +goose Down` migration).
*   **Verification drill (Stage 1):** Restore into a clean volume set or second scratch instance, verify row/metric counts match pre-backup values, and confirm an existing client certificate still passes mTLS handshake.

### 5. Stage 2 — Outbound-First Real-Server Pilot & Two-Tier SNMP Strategy

*   **Stage 2a (Real Linux Host):** Deploy `zenvora-agent` (Linux binary built for the target arch) with its own SPIFFE client certificate and the fixed `zenvora-agent.service`. Verify: (1) negative test with expired or wrong-CA cert is rejected, (2) live host metrics land in ClickHouse and render in UI, (3) blocking outbound `:9443` causes SQLite `agent-buffer` growth without crash or RSS breach, (4) restoring `:9443` replays buffered points without series corruption.
*   **Stage 2b (Real SNMP / Brocade SAN Target — Two-Tier Gate):** Reuse existing packaging and docs (`scripts/build-site-collector.sh`, `deploy/storage-collector/zenvora-site-collector.service`, and `docs/implementation/phase-49/site-collector-design-and-operations.md`). Transfer built pilot binaries and `0600` client certs via `scp` (or artifact store) onto the remote pilot hosts — never commit certs or keys. Deploy `zenvora-site-collector` inside the target network with its own SPIFFE client certificate (`collector-<site-id>`) and outbound mTLS `:9443` + gzip.
    *   **Tier 0 (REST Preset Check):** If the target is a Brocade Fabric OS 8.2+ switch with REST enabled, evaluate the built-in `brocade-fos-rest` preset (`api/app/telemetry_presets.py:183-188`) first.
    *   **Tier 1 (Zero Engine Change):** Poll scalar SNMP OIDs (`sysUpTime`, `sysDescr`, `swOperStatus`, sensor scalars) using existing `collectors/internal/snmp/collector.go`.
    *   **Tier 2 (Bounded Patch Only If Live Switch Demands It):** Wire existing `collectors/internal/snmp/bulk.go` table walk for indexed FC port counters and make SNMPv3 USM auth/priv configurable (adding `SHA1` alongside `SHA256`).
    *   Verify outbound-only connectivity, `sitebuf` (`ZSB1`) disk buffering during a WAN disconnect, gzip replay on reconnect, and zero unverified claims about Brocade readiness if no physical switch is available (`DEFERRED_TO_REAL_SERVER_VALIDATION`).
*   **Stage 2c (Operator Workflow):** Open `https://<hosted-fqdn>/login`, expand **Advanced**, authenticate using the pilot **API Bearer Token** (from `--token-out`, per `LoginPage.tsx` and `api/app/auth.py:100-115`), verify dashboards, metrics, alerts, and `/api/v1/metrics/stream` SSE live updates without CORS/mixed-content errors, and exercise one controlled alert fire-and-clear cycle.

### 6. Final Outcome Reporting

Phase 58 emits two strictly separated verdicts mapped to one final status:

| Stage 1 Verdict | Stage 2 Verdict | Final Phase 58 Status |
|---|---|---|
| `BLOCKED` | Any | `BLOCKED` |
| `DEFERRED_TO_REAL_SERVER_VALIDATION` | Any | `DEFERRED_TO_REAL_SERVER_VALIDATION` |
| `HOSTED_READY` | `BLOCKED` | `HOSTED_READY` *(Stage 2 reported `BLOCKED` with named blocker)* |
| `HOSTED_READY` | `DEFERRED_TO_REAL_SERVER_VALIDATION` | `HOSTED_READY` *(Stage 2 reported `DEFERRED_TO_REAL_SERVER_VALIDATION`)* |
| `HOSTED_READY` | `PILOT_VALIDATED` | `PILOT_VALIDATED` |

*   **Stage 1 Verdict:** `HOSTED_READY` (all Stage 1 deployment, TLS, secrets, RLS, persistence, and backup/restore checks executed on a real Linux VM), `BLOCKED` (named missing VM/blocker), or `DEFERRED_TO_REAL_SERVER_VALIDATION`.
*   **Stage 2 Verdict:** `PILOT_VALIDATED` (Stage 1 `HOSTED_READY` + agreed Stage 2a/2b pilot scenarios executed on real infrastructure with `LIVE_SYSTEM_TESTED` evidence), `BLOCKED`, or `DEFERRED_TO_REAL_SERVER_VALIDATION`.

## Alternatives Considered

### Alternative A: Hybrid Host Systemd + Backing-Store Compose

*   **Pros:** Fewer Containerfiles to write initially; reuses host Go/Python/Node toolchains if already present.
*   **Cons:** Introduces OS-level runtime drift across Debian/Ubuntu/RHEL VMs (Python `3.11.9`, Go `1.26.1`, Node `24` versions), forces backing stores to expose localhost ports on the host network namespace, and makes repeatable upgrades and rollbacks harder.
*   **Reason for Rejection:** Full Compose Lite keeps all application runtimes pinned inside containers, removes database/Valkey host port bindings, and gives operators one reproducible `compose.hosted-lite.yml` unit.

### Alternative B: Exposing `uvicorn` (`:8000`) and Vite Preview Directly

*   **Pros:** Eliminates a reverse-proxy container from the Lite stack.
*   **Cons:** No TLS termination on `:443`, Vite preview is not intended for hosted traffic, browser requests hit cross-origin CORS configuration, and SSE live endpoints lose explicit buffering control.
*   **Reason for Rejection:** A single Caddy container (`flush_interval -1` on `/api/v1/metrics/stream`) serves static `/srv/ui` and proxies `/api/*` on the same `https://<hosted-fqdn>` origin with clean TLS termination.

### Alternative C: Reusing `gateway/cmd/pki` As-Is for Hosted Certificates

*   **Pros:** Zero Go code changes before deployment.
*   **Cons:** `gateway/cmd/pki/main.go:88-106` hardcodes gateway SANs to `localhost`/`gateway`/`127.0.0.1`/`::1`, emits only one `agent.crt`, and overwrites `ca.key` on every run. Remote pilot hosts fail TLS hostname/IP verification and cannot hold distinct client identities.
*   **Reason for Rejection:** Extending `gateway/cmd/pki` with `--mode init|gateway|client`, custom SANs, and non-destructive CA reuse is small and eliminates a Day-1 mTLS blocker.

### Alternative D: Adding a YAML Parser to Rust `agent-core` for `--config`

*   **Pros:** Matches the existing `--config /etc/zenvora/agent.yaml` line in `deploy/agent/zenvora-agent.service:12`.
*   **Cons:** Adds new Rust crate dependencies, increases the release binary and idle RSS footprint (hard-capped at `<= 7 MiB` binary / `<= 10 MiB` RSS per `AGENTS.md`), and duplicates configuration parsing already covered by `ZENVORA_*` env vars.
*   **Reason for Rejection:** Fixing `zenvora-agent.service` to load `EnvironmentFile=/etc/zenvora/agent.env` (`0600`) with plain `ExecStart=/usr/bin/zenvora-agent` and fixing the default port to `:9443` requires zero new dependencies and preserves the Rust footprint budget.

### Alternative E: Building a Full `storagepacks/brocade` Engine Before Switch Access

*   **Pros:** Would provide richer FC port tables and health rules if a compatible Brocade switch is connected.
*   **Cons:** High risk of speculative engineering against unverified Fabric OS MIB versions and SNMPv3 parameters, violates the constraint against new monitoring engines in Phase 58, and cannot be claimed pilot-ready without a live switch.
*   **Reason for Rejection:** Stage 2b checks `brocade-fos-rest` / scalar SNMP OIDs on the real switch first and only wires `collectors/internal/snmp/bulk.go` + configurable USM auth/priv if the live switch requires them.

### Alternative F: Standard Profile (Kafka + SeaweedFS) or Kubernetes/Helm First

*   **Pros:** Validates the full distributed architecture earlier.
*   **Cons:** Pulls Kafka, SeaweedFS (including the unfixed unsigned `FlowsColdArchiver` S3 `PUT` defect), Kubernetes/k3s cluster provisioning, and multi-node HA prerequisites into the first pilot, delaying a working hosted deployment.
*   **Reason for Rejection:** Single-VM Compose Lite validates the smallest operationally useful deployment first; Standard profile and Helm remain explicitly deferred future targets.

### Alternative G: Mandatory Inbound VPN Polling from Hosted Control Plane

*   **Pros:** Allows centralized polling without deploying a Site Collector inside the customer network.
*   **Cons:** Requires site-to-site VPN setup, inbound firewall rules into customer infrastructure, and introduces polling loss whenever the VPN drops.
*   **Reason for Rejection:** Outbound-first connectivity via `zenvora-agent` and `zenvora-site-collector` avoids exposing customer networks and provides local disk buffering (`agent-buffer` / `sitebuf`) across WAN outages.

--------------------------------------------------------------------------------

## Risks & Mitigations

| Risk | Affected Components | Severity | Detection | Mitigation |
|---|---|---|---|---|
| **Single-VM disk exhaustion** | ClickHouse data/backups, `gateway` Lite WAL spool, DLQ, container logs | High | `df -h`, ClickHouse `system.parts`, `gateway` spool bytes | ClickHouse TTL policies (`00001..00004`), bounded Lite WAL spool, Docker/Podman `json-file` log limits (`max-size: 20m`, `max-file: 3` in `compose.hosted-lite.yml`), scheduled backup pruning. |
| **90-day certificate expiry** | `gateway/cmd/pki/main.go:93`, `gateway:9443`, `zenvora-agent`, `zenvora-site-collector` | High | `openssl x509 -checkend 1209600`, mTLS handshake errors | Track certificate `NotAfter` dates in deployment runbook; rotate gateway/client certs under the same CA before expiry (`>= 14 days` lead time). |
| **ClickHouse `default` user hygiene** | `deploy/compose/compose.hosted-lite.yml`, ClickHouse | Medium | Compose env inspection (`CLICKHOUSE_USER`) | Hosted Lite uses a dedicated non-`default` user (`CLICKHOUSE_USER=zenvora`) with host-managed random password and zero public port bindings. |
| **Valkey password exposure in `ps`** | `valkey` container, `compose.hosted-lite.yml` | Medium | `ps aux` / `podman inspect` | Pass Valkey `requirepass` via a `0600` mounted config file (`/etc/valkey/valkey.conf`), never as a `--requirepass` CLI argument; healthcheck passes password via `REDISCLI_AUTH` env. |
| **Silent zero-row `pg_dump` under RLS** | `deploy/airgap/backup-restore.md`, `scripts/backup-hosted-lite.sh` | High | Post-restore table/row count check | Always run `pg_dump` / `pg_restore` as `zenvora_migrator` (`BYPASSRLS`), never `zenvora_app` (`NOBYPASSRLS`). Verify row counts on RLS tables after restore. |
| **Duplicate unauthenticated `/readyz` probe** | `api/app/main.py:151-200`, `api/app/services/health_probe.py:92-106` | High | Automated test `api/tests/test_health_probe_valkey.py` | Both `/readyz` and `probe_system_health()` share `check_valkey_sync()` using RESP2 `AUTH` when `valkey_password` is set. `/readyz` stays internal-only (not exposed by Caddy). |
| **Container `127.0.0.1` bind & SSE auth failure** | `gateway/cmd/gateway/main.go:58-60`, `api/app/config.py:162-165` | High | Container healthchecks + `api/tests/test_gateway_sse_relay.py` | `compose.hosted-lite.yml` explicitly overrides gateway listens to `0.0.0.0`, wires `ZENVORA_GATEWAY_LIVE_URL=http://gateway:4318`, shared `ZENVORA_LIVE_INTERNAL_KEY`, `ZENVORA_LITE_SPOOL_DIR`, and `ZENVORA_DEPLOYMENT_PROFILE=lite` on `api`. |

--------------------------------------------------------------------------------

## Non-Functional Requirements

*   **Security & Privacy:**
    *   Zero checked-in dev keys (`deploy/certs/`), zero default DB/Valkey passwords, and zero dev admin tokens (`hb_dev_token_local_only_00000001`) in hosted environments.
    *   Host-managed secret files and private keys use mode `0600` inside `0700` directories; never committed to Git, baked into container images, or logged.
    *   Public/LAN firewall exposes `:443` (HTTPS) and `:9443` (mTLS) — plus `:80` **only** if public HTTP-01 ACME is chosen under Open Question 2. `postgres`, `clickhouse`, `valkey`, `api:8000` (including `/readyz`), and `gateway:8081` stay internal to the Compose network.
    *   `zenvora_app` runs without superuser privileges and is verified against negative cross-tenant RLS queries on live Postgres.
    *   No `HOSTED_LITE_BLOCKER` item in `real-server-validation-register.md` or Phase 55 `T-55-01..10` may be silently waived.
*   **Performance & Footprint:**
    *   Target hosted VM sizing: minimum `>= 4 GiB` RAM (exact CPU/memory/disk recorded during Stage 1 verification, no unmeasured claims).
    *   Rust `zenvora-agent` preserves existing footprint limits (`<= 7 MiB` release binary, `<= 10 MiB` idle RSS).
    *   Caddy streams SSE endpoint `/api/v1/metrics/stream` with `flush_interval -1` (first event visible in browser `<= 2s` after gateway emit under normal connectivity).
*   **Reliability, Rollout & Rollback:**
    *   All Compose Lite services use persistent volumes and restart policies; restarting the stack must preserve all tenant metadata and historical metrics.
    *   Outbound agent/collector connections validate server certificates against the deployment CA, retry with backoff, and buffer to disk (`agent-buffer` SQLite / `sitebuf` ZSB1) during WAN disconnects.
    *   All Hosted Lite upgrades require a pre-upgrade snapshot (Postgres `pg_dump -U zenvora_migrator -Fc`, ClickHouse `BACKUP DATABASE zenvora`, and `/etc/zenvora/pki` + secrets archive) and snapshot-based rollback plus prior image tags (`00017_u20_saas_completeness.sql` is one example with no `-- +goose Down`).
*   **Evidence Honesty:**
    *   Every check carries one label from the existing taxonomy defined in [real-server-validation-register.md](../validation/real-server-validation-register.md) and the Phase 58 scope (`UNIT_TESTED`, `CONTRACT_TESTED`, `LOCAL_INTEGRATION_TESTED`, `SIMULATED`, `LOAD_TESTED`, `SECURITY_REVIEWED`, `LIVE_SYSTEM_TESTED`, `DEFERRED_TO_REAL_SERVER_VALIDATION`).
    *   Local Windows Podman checks never substitute for Linux VM or real-device pilot evidence.

--------------------------------------------------------------------------------

## Detailed Implementation Plan

No implementation code is included here; each entry specifies the exact file path, action, rationale, and contract needed to execute without further architectural decisions.

### Target Files to Create / Modify

#### Gate 0 — Pre-Entry Prerequisite (Verify Before Stage 1 Changes)

##### 1. `docs/validation/real-server-validation-register.md` (Done — `58-01`, `LOCAL_INTEGRATION_TESTED`)
*   **Type / Scope**: Validation & Security Governance Document
*   **Proposed Changes**: Merge the 6 `[HUMAN REVIEW]` items in `55-VERIFICATION.md` (covering threat controls `T-55-01..10`) into the register table, split `#2` into `#2a` (`HOSTED_LITE_BLOCKER`) and `#2b` (`DEFERRED_NON_BLOCKER`), add a `Phase 58 Lite Classification` column, and record Gate 0 status for `S1`, `S6`, and `S8` plus `.planning/STATE.md` reconciliation.

##### 2. `api/requirements.txt` & `api/requirements-dev.txt` (Done under `B-3`; `S6` install pending approval)
*   **Type / Scope**: Python API Dependency Manifests
*   **Proposed Changes**: Runtime deps separated in `api/requirements.txt` (no `pytest`/`ruff`); `api/requirements-dev.txt` adds `pytest`, `ruff`, `jsonschema`, and `PyYAML`. Installing `jsonschema` + `PyYAML` into local `api/.venv` for `S6` remains a Gate 0 approval step.

#### Stage 1 — Four Surgical Pre-Deployment Fixes

##### 3. `api/app/config.py` (Done — `B-1`, `UNIT_TESTED`)
*   **Type / Scope**: Python API Configuration (`Settings`)
*   **Proposed Changes**: `_parse_valkey_endpoint()` returns `(host, port, password)` reading `ZENVORA_VALKEY_URL` password or `ZENVORA_VALKEY_PASSWORD`, exposing `valkey_password` on `Settings`.

##### 4. `api/app/services/health_probe.py` & `api/app/main.py` (Done — `B-1`, `UNIT_TESTED`)
*   **Type / Scope**: Python Health Probe Service & `/readyz`
*   **Proposed Changes**: Added shared `check_valkey_sync()` sending length-prefixed RESP2 `AUTH <password>` (`+OK`) before `PING` (`PONG`) without leaking secrets, added truncated SHA-256 `valkey_password` fingerprint to `_HEALTH_CACHE` key, and delegated `@app.get("/readyz")` to `check_valkey_sync()`.

##### 5. `api/tests/test_health_probe_valkey.py` (Done — `B-1`, `UNIT_TESTED`)
*   **Type / Scope**: Python Unit Test
*   **Proposed Changes**: Loopback RESP2 server tests covering unauthenticated `PING`, authenticated `AUTH`+`PING`, `-WRONGPASS` without secret leak, `-NOAUTH`, and `/readyz` `200`/`503` payloads.

##### 6. `gateway/cmd/pki/main.go` (Done — `58-02`, `UNIT_TESTED`)
*   **Type / Scope**: Go PKI CLI (`[HUMAN REVIEW]` — touches `ADR-002` cert issuance)
*   **Proposed Changes**: Replaced single-shot hardcoded generation with explicit modes (`main.go:40-163`) keeping legacy defaults backwards-compatible:
    *   `--mode all|init|gateway|client` (default `all` preserves legacy dev behavior).
    *   `--ca-dir` (defaults to `--out-dir`) and `--days` (defaults: `365d` CA / `90d` leaf).
    *   `--mode init`: Generates a fresh CA (`ca.crt` `0644`, `ca.key` `0600`) only if `--ca-dir/ca.key` does not exist (refuses overwrite unless `--force`, `main.go:219-225`).
    *   `--mode gateway`: Reuses existing CA in `--ca-dir`, accepts comma-separated `--dns-names` and `--ip-addrs` for gateway SANs (`main.go:183-186`), sets `ExtKeyUsageServerAuth`, writes `gateway.crt` (`0644`) and `gateway.key` (`0600`).
    *   `--mode client`: Reuses existing CA in `--ca-dir`, requires `--client-name`, `--tenant-id` (UUID), and `--host-id` (Site Collector convention: `collector-<site-id>`), embeds `spiffe://zenvora/tenant/<tenant-id>/host/<host-id>` URI SAN, sets `ExtKeyUsageClientAuth`, writes `<client-name>.crt` (`0644`) and `<client-name>.key` (`0600`).

##### 7. `gateway/cmd/pki/main_test.go` (Done — `58-02`, `UNIT_TESTED`)
*   **Type / Scope**: Go Unit Test
*   **Proposed Changes**: Verified: `init` refuses to overwrite existing `ca.key`; `gateway` includes custom FQDN/IP SANs; `client` issues two distinct certs under the same CA with matching SPIFFE URIs and mode `0600` private keys (POSIX mode assertions skipped on Windows); cert chain verification passes against `ca.crt`.

##### 8. `storage/cmd/migrate/main.go` (Done — `58-03`, `UNIT_TESTED`)
*   **Type / Scope**: Go Migration & Bootstrap CLI (`[HUMAN REVIEW]` — touches DB roles & API tokens)
*   **Proposed Changes**:
    *   Guarded the existing `seed` subcommand (`checkSeedAllowed`, `main.go:130,165-174`) so it fails closed unless `ZENVORA_ENV` is explicitly `dev` or `local` (or `--allow-dev-seed` is passed).
    *   Added idempotent `bootstrap-hosted` subcommand (`main.go:138-163,338-496`) accepting `--tenant-name`, `--tenant-slug`, `--token-name` (default `"hosted-pilot-admin"`), and `--token-out` (path written with mode `0600`), reading mandatory non-default `ZENVORA_APP_DB_PASSWORD` (rejecting empty and `dev_app_pw`) from env or `ZENVORA_APP_DB_PASSWORD_FILE` (plus optional `ZENVORA_MIGRATOR_DB_PASSWORD` / `ZENVORA_MIGRATOR_DB_PASSWORD_FILE` rotation). Uses safe SQL literal quoting (`quoteSQLLiteral`, `main.go:258-276`, rejecting control characters) for `ALTER ROLE`, upserts the pilot tenant and admin role (`["*"]`), generates a random bearer token (`zv_<8-hex>_<base64url-32-bytes>` prefix + 32-byte random secret), populates `token_prefix` (`00001_init_core.sql:57`), stores only the SHA-256 hex digest in `api_tokens`, and writes the plaintext token once to `--token-out` (`0600`). Never logs the password or token.

##### 9. `storage/cmd/migrate/bootstrap_test.go` (Done — `58-03`, `UNIT_TESTED`)
*   **Type / Scope**: Go Unit Test
*   **Proposed Changes**: Verified `seed` refuses to run when `ZENVORA_ENV` is unset or `hosted`; `bootstrap-hosted` rejects empty/`dev_app_pw` passwords; idempotency, `token_prefix`, SHA-256 digest match, and `--token-out` file mode check on POSIX (skipped on Windows).

##### 10. `deploy/agent/zenvora-agent.service` & `deploy/agent/agent.env.example` (Done — `58-02`, `UNIT_TESTED`)
*   **Type / Scope**: Linux systemd Unit & Environment Template
*   **Proposed Changes**: Replaced line `12` (`ExecStart=/usr/bin/zenvora-agent --config /etc/zenvora/agent.yaml`) with plain `ExecStart=/usr/bin/zenvora-agent` and required `EnvironmentFile=/etc/zenvora/agent.env` (`0600`, no `-` prefix) so `agent-core` reads native `ZENVORA_*` env vars (`lib.rs:92-102`) without duplicating flags or exposing config in `/proc/<pid>/cmdline`. Shipped `deploy/agent/agent.env.example` documenting `ZENVORA_DOMAIN_NAME` (TLS SNI verification name matching gateway cert SAN).

##### 11. `agent/crates/agent-core/src/lib.rs` (Done — `58-02`, `UNIT_TESTED`)
*   **Type / Scope**: Rust Agent Config Defaults
*   **Proposed Changes**: Change default `gateway_addr` at line `92` from `"https://127.0.0.1:4317"` to `"https://127.0.0.1:9443"` (matching native mTLS listener). Update any unit test asserting the old default if present.

#### Stage 1 — Hosted Lite Packaging, Reverse Proxy & Operations Scripts

##### 12. `deploy/containers/Containerfile.gateway` (Done — `B-3`, `LOCAL_INTEGRATION_TESTED`)
*   **Type / Scope**: Multi-stage Container Build (repo-root context `.`)
*   **Proposed Changes**: Copies `proto/gen/go`, `mapper`, `storage`, `gateway`; builds `gateway` and `pki` statically (`CGO_ENABLED=0`); runs as non-root `uid 10001` with writable `/var/lib/zenvora/spool`.

##### 13. `deploy/containers/Containerfile.api` (Done — `B-3`, `LOCAL_INTEGRATION_TESTED`)
*   **Type / Scope**: Multi-stage Container Build (repo-root context `.`)
*   **Proposed Changes**: Installs runtime-only `api/requirements.txt`; copies `api/`, `ai/`, `connectors/` with `PYTHONPATH=/app:/app/api`; runs `uvicorn app.main:app --host 0.0.0.0 --port 8000` as non-root user.

##### 14. `deploy/containers/Containerfile.migrate` (Done — `B-3`, `LOCAL_INTEGRATION_TESTED`)
*   **Type / Scope**: Multi-stage Container Build (repo-root context `.`)
*   **Proposed Changes**: Copies `proto/gen/go`, `storage`; builds `storage/cmd/migrate` statically (`CGO_ENABLED=0`) for one-shot schema upgrade and `bootstrap-hosted`. Note future alignment with `deploy/airgap/build-bundle.sh` (which still assumes per-subdir build contexts).

##### 15. `deploy/containers/Containerfile.ui` (Done — `B-3`, `LOCAL_INTEGRATION_TESTED`)
*   **Type / Scope**: Multi-stage Container Build (`node:24-alpine` -> `caddy:2-alpine`)
*   **Proposed Changes**: Runs `npm ci` + `npm run build` in `ui/` and copies `/src/ui/dist` into Caddy `/srv/ui` alongside `Caddyfile`.

##### 16. `deploy/compose/reverse-proxy/Caddyfile` (Done — `B-2`, `LOCAL_INTEGRATION_TESTED`)
*   **Type / Scope**: Caddy Reverse Proxy Configuration
*   **Proposed Changes**: Serves static `/srv/ui` with SPA fallback (`index.html`), proxies `/api/*` to `http://api:8000`, sets `flush_interval -1` on `/api/v1/metrics/stream`, sets security headers, keeps `/readyz` internal, and validates clean via `caddy validate`.

##### 17. `deploy/compose/compose.hosted-lite.yml` (Done — `B-2`/`B-4`/`B-5`, `LOCAL_INTEGRATION_TESTED`)
*   **Type / Scope**: Hosted Single-VM Compose Manifest (Lite Profile)
*   **Proposed Changes**: Defines `postgres` (with `01-init-roles.sh` pre-creating `zenvora_app`), `clickhouse` (non-`default` `CLICKHOUSE_USER=zenvora` + `backups.xml` + `chbackups` volume), `valkey` (mounted `0600` `valkey.conf`, no CLI `--requirepass`), `migrate` (one-shot `depends_on: service_completed_successfully`), `gateway` (`0.0.0.0` binds, `QUEUE_BACKEND=lite`, `ZENVORA_LITE_SPOOL_DIR`, `ZENVORA_TLS_*`, `ZENVORA_LIVE_INTERNAL_KEY`, `:9443` published only), `api` (`ZENVORA_DEPLOYMENT_PROFILE=lite`, `ZENVORA_GATEWAY_LIVE_URL=http://gateway:4318`, shared `ZENVORA_LIVE_INTERNAL_KEY`), and `reverse-proxy` (`:443`). Fail-closed `${VAR:?required}` vars, log rotation (`max-size: 20m`, `max-file: 3`), zero host `ports:` on backing stores/`api`/`gateway:8081`.

##### 18. `deploy/compose/.env.hosted.example` (Done — `B-2`, `LOCAL_INTEGRATION_TESTED`)
*   **Type / Scope**: Documented Environment Template
*   **Proposed Changes**: Lists every required variable with placeholder values and inline instructions (zero usable passwords or tokens committed).

##### 19. `scripts/bootstrap-hosted-lite.sh` (Done — `58-04`, `UNIT_TESTED`)
*   **Type / Scope**: Host Bootstrap & Verification Shell Script (POSIX `sh`/`bash`)
*   **Proposed Changes**: Idempotently creates `/etc/zenvora/secrets/` (`0700`) and `/etc/zenvora/pki/` (`0750 root:${GATEWAY_GID}` after runtime lookup of `GATEWAY_UID`/`GATEWAY_GID`, Alpine default `10001:101`, with `ca.key` `root:root 0600` and `gateway.key` `${GATEWAY_UID}:${GATEWAY_GID} 0600`), generates random DB/ClickHouse/Valkey/live-internal-key secrets into `0600` files (including `valkey.conf`), generates `/etc/zenvora/.env.hosted` (`0600`), invokes `pki` via container image (`podman/docker run --rm --entrypoint /usr/local/bin/pki ... zenvora/gateway:0.1.0 --mode ...`), supports flags (`--tenant-name`, `--tenant-slug`, `--public-host`, `--site-address`, `--gateway-dns`, `--gateway-ips`, `--compose-file`, `--secrets-dir`, `--pki-dir`, `--env-file`, `--token-out`, `--valkey-uid`, `--no-build`, `--regenerate-env`), starts backing stores, runs `migrate up` + `--user 0:0` `migrate bootstrap-hosted`, brings up `gateway`, `api`, and `reverse-proxy`, and verifies internal `http://127.0.0.1:8000/readyz` returns `{"status": "ready"}`.

##### 20. `scripts/backup-hosted-lite.sh` & `scripts/restore-hosted-lite.sh` (Done — `B-4`, `LOCAL_INTEGRATION_TESTED`)
*   **Type / Scope**: Backup & Disaster Recovery Scripts
*   **Proposed Changes**: Coordinates (1) Postgres `pg_dump -U zenvora_migrator -Fc` (never `zenvora_app`), (2) ClickHouse full `BACKUP DATABASE zenvora` via `deploy/compose/clickhouse/backups.xml` (`metrics_series`, `metrics_samples`, `logs`, `events`, `flows_raw`, `otel_traces`, rollups, MVs, and `goose_db_version`), and (3) `0600` tarball of `/etc/zenvora/pki/` and `/etc/zenvora/secrets/` with `SHA256SUMS`. Restore verifies checksums, restores DBs and PKI/secrets, restarts Compose Lite, and prints row/table counts for comparison.

#### Stage 2 — Conditional Tier 2 SNMP Patch (ONLY If Live Switch Requires It)

##### 21. `collectors/internal/snmp/collector.go` (Conditionally Modify)
*   **Type / Scope**: Go SNMP Collector (Deferred unless Stage 2b switch demands it)
*   **Proposed Changes**: Check `brocade-fos-rest` (`api/app/telemetry_presets.py:183-188`) and scalar SNMP first. Only if the real pilot switch requires indexed FC port tables or SNMPv3 `SHA1`, wire existing `collectors/internal/snmp/bulk.go` table walk into `Collect()` and allow configurable USM auth/priv algorithms (`SHA1`/`SHA256`, `AES`/`AES256`) with unit tests.

#### Operations & Pilot Runbooks

##### 22. `docs/operations/hosted-lite-deployment-guide.md` (Done — `58-04`, `DOC_SYNC`)
*   **Type / Scope**: Operational Runbook (Hosted Lite only)
*   **Proposed Changes**: Document VM sizing prerequisites, conditional firewall rules (`:443`/`:9443`, `:80` only for HTTP-01 ACME), bootstrap steps, pilot binary/cert delivery (`scp` + `0600`), secret rotation procedure, snapshot-based upgrade/rollback, backup/restore verification steps, troubleshooting checklist, and known Standard-profile deferred defects (`FlowsColdArchiver` unsigned S3 `PUT`). Link existing `docs/implementation/phase-49/upgrade-and-rollback-guide.md` and `docs/implementation/phase-49/site-collector-design-and-operations.md` rather than duplicating them.

##### 23. `docs/validation/phase-58-pilot-report.md` (Done — `58-05`, `DEFERRED_TO_REAL_SERVER_VALIDATION`)
*   **Type / Scope**: Stage 1 & Stage 2 Evidence Report
*   **Proposed Changes**: Record strictly separated Stage 1 (`HOSTED_READY` / `BLOCKED`) and Stage 2 (`PILOT_VALIDATED` / `BLOCKED` / `DEFERRED_TO_REAL_SERVER_VALIDATION`) results, exact commands/outputs, evidence taxonomy labels per check, and resource usage observed on real hardware.

### Verification Plan

*   **Gate 0 (Pre-Entry):**
    *   `powershell -ExecutionPolicy Bypass -File scripts\verify-vertical-slice.ps1` (`S1` clean exit `0`)
    *   `api\.venv\Scripts\python.exe -m pytest tests\contracts\test_phase48_conformance.py` (`S6` pass)
    *   `powershell -ExecutionPolicy Bypass -File scripts\verify-api-e2e.ps1` (`S8` pass within timeout)
*   **Unit & Static Checks (Local before VM deploy):**
    *   `api\.venv\Scripts\python.exe -m pytest api\tests\test_health_probe_valkey.py api\tests\test_gateway_sse_relay.py api\tests\test_workspace_status_u15.py` *(includes `test_workspace_status_u15.py` as regression coverage for shared `health_probe.py`)*
    *   `go -C gateway test -v ./cmd/pki/...`
    *   `go -C storage test -v ./cmd/migrate/...`
    *   `cargo test --manifest-path agent\Cargo.toml -p agent-core`
    *   `powershell -ExecutionPolicy Bypass -File scripts\check-agent-footprint.ps1` (release binary `<= 7 MiB`, idle RSS `<= 10 MiB`)
    *   Negative fail-closed check: `podman compose -f deploy/compose/compose.hosted-lite.yml config` (must exit non-zero when required vars are unset)
    *   Positive render check: `podman compose -f deploy/compose/compose.hosted-lite.yml --env-file <complete-temp-env> config` (must exit `0` and publish only `443` and `9443`)
*   **Stage 1 Live VM Verification (`HOSTED_READY`):**
    *   Run `scripts/bootstrap-hosted-lite.sh` on the Linux VM.
    *   Verify listening sockets (`ss -tlnp`) expose only `:443` and `:9443` (plus `:80` only if HTTP-01 ACME is enabled; zero `:5432`, `:6379`, `:8123`, `:9000`, `:8000`, `:8081`).
    *   Verify internal `podman exec <api> python -c ... http://127.0.0.1:8000/readyz` returns `200 {"status": "ready"}` (authenticated Valkey, Postgres, ClickHouse); verify `/readyz` is not exposed through Caddy.
    *   Verify non-superuser `zenvora_app` role (`\du` shows no `SUPERUSER` / `BYPASSRLS`) and negative cross-tenant SQL query returns zero rows.
    *   Restart stack (`compose down && compose up -d`) and confirm persisted tenant/metric counts survive.
    *   Execute `scripts/backup-hosted-lite.sh` -> clean restore via `scripts/restore-hosted-lite.sh` -> verify counts match and existing client cert still completes mTLS handshake.
*   **Stage 2 Live Pilot Verification (`PILOT_VALIDATED`):**
    *   **2a (Linux Host):** Start `zenvora-agent.service`, confirm negative expired/wrong-CA cert rejection, confirm live metrics in UI/ClickHouse, block outbound `:9443` to prove SQLite `agent-buffer` growth within RSS cap, unblock and confirm replay without series duplication.
    *   **2b (SNMP/Brocade Target):** Start `zenvora-site-collector` against real switch/device, confirm outbound-only `:9443` mTLS, confirm `sitebuf` buffering during WAN disconnect and gzip replay on reconnect, confirm live device metrics in UI. If target hardware is unavailable, record `DEFERRED_TO_REAL_SERVER_VALIDATION` explicitly.
    *   **2c (Operator UI):** Verify HTTPS login, SSE live updates without buffering stalls, and one controlled alert fire-and-clear cycle.

### Post-Implementation Caveats & Deferred Follow-Ups

*   **Windows-skipped POSIX mode tests:** `0600`/`0644` file-mode assertions in `gateway/cmd/pki/main_test.go` and `storage/cmd/migrate/bootstrap_test.go` are skipped on Windows and must be re-run on Linux/CI.
*   **Air-gap build context mismatch (`deploy/airgap/build-bundle.sh:102,112`):** Still expects per-subdir `${ctx_dir}/Containerfile` or `Dockerfile` instead of repo-root `deploy/containers/Containerfile.*` (deferred to Phase 49 alignment).
*   **UI lockfile audit:** `npm ci` inside `Containerfile.ui` reported `2 high severity vulnerabilities` in the existing lockfile (no packages modified).
*   **`Caddyfile` browser TLS (`OQ-2`):** Neither HTTP-01 ACME `:80:80` override nor private-CA cert mount is wired yet; see [hosted-lite-deployment-guide.md](../operations/hosted-lite-deployment-guide.md).

## EGM Review Changelog

### 2026-12-24 — Post-Execution EGM Review & Drift Reconciliation (`58-01..58-05`)
- **Doc sync & status:** Updated header status to `Implemented Locally — DEFERRED_TO_REAL_SERVER_VALIDATION`; updated `#1`, `#6–#11`, `#19`, `#22`, and `#23` from `(Modify)`/`(Create)` to `(Done — 58-0x, <evidence label>)`; added italicized post-remediation notes to `## The Problem` items `3`, `4`, `5`, and `7`.
- **Gate 0 & Register alignment:** Recorded `S1` `PASS`, `S6` `EXCEPTION_PENDING_PACKAGE_APPROVAL`, `S8` `FAIL` (`661ms` vs `<500ms`), `.planning/STATE.md` reconciled to `06ef7ba`, PG migrations `28`, and split Phase 55 triage row into `10a..10f` (`10a`/`10c`/`10f` `HOSTED_LITE_BLOCKER`, `10b`/`10d`/`10e` `DEFERRED_NON_BLOCKER`).
- **Implementation details & citations:** Fixed stale line citations across `api/app/config.py`, `api/app/main.py`, `api/app/services/health_probe.py`, `collectors/internal/snmp/collector.go`, `api/app/telemetry_presets.py`, `gateway/cmd/gateway/main.go`, `storage/cmd/migrate/main.go`, and `gateway/cmd/pki/main.go`. Documented `bootstrap-hosted-lite.sh` runtime UID/GID (`10001:101`) & flags, `migrate` extra flags, `zv_<8-hex>` token format, and `Caddyfile` `OQ-2` TLS gap.
- **Companion fixes applied:** `scripts/export-release.ps1:240` (`--allow-dev-seed`), `gateway/cmd/pki/README.md`, `scripts/verify-api-e2e.sh` (CRLF → LF), and `docs/validation/phase-58-pilot-report.md` checklist bugs; recorded full Round 1 findings in [goldfish_review_report.md](../../goldfish_review_report.md).
- **Deferred / escalated:** `Caddyfile`/`compose.hosted-lite.yml` (`OQ-2`), `deploy/airgap/build-bundle.sh:102,112`, `collectors/internal/snmp/collector.go` (conditional Stage 2b hardware), and all `[HUMAN REVIEW]` / `DEFERRED_TO_REAL_SERVER_VALIDATION` gates remain unapproved/unexecuted.

### 2026-12-24 — Goldfish Review (`egm-review` + `egm-resolve`)
- **Changed / locked:**
  - Committed reverse proxy to **Caddy** (`Caddyfile`, `flush_interval -1` on `/api/v1/metrics/stream`, `/readyz` internal-only) and made `:80` firewall rule explicitly conditional on Open Question 2 (`M-3`).
  - Locked `gateway/cmd/pki` CLI contract (`--mode all|init|gateway|client`, `--ca-dir`, `--days`, container invocation, `collector-<site-id>` naming) (`M-9`).
  - Locked `migrate seed` fail-closed guard and idempotent `bootstrap-hosted` contract (`token_prefix`, safe SQL quoting, `01-init-roles.sh` pre-creation) (`M-2`).
  - Switched `zenvora-agent.service` to required `EnvironmentFile=/etc/zenvora/agent.env` (`0600`) + plain `ExecStart=/usr/bin/zenvora-agent` reusing native `ZENVORA_*` env vars (`M-5`).
  - Split register item `#2` into `#2a` (`HOSTED_LITE_BLOCKER` single-node `live.Hub` + bearer auth) and `#2b` (`DEFERRED_NON_BLOCKER` multi-pod Valkey relay / 500+ SSE / OTLP trace path) (`M-7`).
  - Added `(Stage 1, Stage 2) -> Final Phase 58 Status` truth table (`M-8`), split `podman compose config` into negative/positive checks (`M-12`), and removed `"Rejected by author:"` prefixes in Alternatives Considered (`M-10`).
- **Resolved gaps:**
  - Synced design doc with remediated and locally verified blockers `B-1..B-5` (see [phase-58-blocker-remediation-report.md](../validation/phase-58-blocker-remediation-report.md)): unified `check_valkey_sync()` + internal `/readyz` (`B-1`), `0.0.0.0` gateway binds + SSE relay wiring + `ZENVORA_DEPLOYMENT_PROFILE=lite` on `api` (`B-2`), repo-root multi-stage Containerfiles + split `requirements.txt`/`requirements-dev.txt` (`B-3`), `zenvora_migrator` `pg_dump` + ClickHouse `backups.xml` full `BACKUP DATABASE zenvora` (`B-4`), and consolidated `## Risks & Mitigations` (`B-5`).
  - Documented existing UI bearer-token login (`LoginPage.tsx -> Advanced -> API Bearer Token`, `M-4`), existing Site Collector artifacts + `brocade-fos-rest` preset (`M-6`), corrected `ZENVORA_VALKEY_URL` & `lib.rs:92` citations + `.planning/STATE.md` Gate 0 reconciliation (`M-11`), inline glosses (`N-1`), all-upgrades snapshot rollback scope (`N-2`), Phase 49 runbook links (`N-3`), naming/readability (`N-5`), and `<= 2s` SSE target (`N-6`).
- **Contested / declined:**
  - `N-4` (contract altitude of `#4-#9`): declined to preserve explicit test-case clarity for GSD execution.
- **Open for GSD / human:**
  - **`M-1` (ESCALATED — Valkey in Hosted Lite):** Currently **kept** with `0600` mounted `valkey.conf` + RESP2 `AUTH` (`B-1` / `compose.hosted-lite.yml`). Author may choose to drop Valkey from Lite later if minimalism outweighs topology parity.
  - Open Questions 1–4 (target Linux VM provisioning, ACME vs private CA on `:443`, pilot switch/SNMP access, human security sign-off on `HOSTED_LITE_BLOCKER` items).
  - Pre-Entry Gate 0 items (`S1`, `S6` `jsonschema` install approval, `S8`, `real-server-validation-register.md` merge, `.planning/STATE.md` sync).

--------------------------------------------------------------------------------

*Drafted with EGM*

