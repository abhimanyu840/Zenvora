# Phase 58: Hosted Deployment & Real-Server Pilot Readiness - Research

**Researched:** 2026-12-24
**Domain:** Single-VM Linux Hosted Lite packaging, PKI/credential bootstrap, systemd agent/collector onboarding, backup/restore, and outbound-first pilot validation
**Baseline Commit:** `06ef7ba` (`06ef7bab6c5b0ba1b784afdbec28da7e9c2578c0`, `main`)
**Confidence:** HIGH (all unbuilt code paths, callers, scripts, and configs read directly on disk this session; live Linux VM and pilot hardware checks remain `DEFERRED_TO_REAL_SERVER_VALIDATION`)

<user_constraints>
## User Constraints (from CONTEXT.md)

### Locked Decisions
- **D-58-01:** Phase 57 Stage 1 (`S1` clean `verify-vertical-slice.ps1`, `S6` `jsonschema` in `api/.venv` + `test_phase48_conformance.py`, `S8` clean `verify-api-e2e.ps1`) is a hard entry prerequisite — never silently absorbed into Phase 58 implementation.
- **D-58-02:** Merge Phase 55's 6 `[HUMAN REVIEW]` items from `55-VERIFICATION.md` (covering `T-55-01..10`) into `docs/validation/real-server-validation-register.md`, split item `#2` into `#2a` (`HOSTED_LITE_BLOCKER`: single-node `live.Hub` + bearer auth) and `#2b` (`DEFERRED_NON_BLOCKER`: multi-pod Valkey relay / 500+ SSE / OTLP trace path), add `Phase 58 Lite Classification` column, and record Gate 0 status + baseline commit.
- **D-58-03:** Reconcile `.planning/STATE.md` baseline commit from `e4cd2d8` to current `HEAD` (`06ef7ba` or later) and verify whether a genuine Linux VM (`>= 4 GiB` RAM, Podman/Docker Compose) and pilot hardware exist. If unavailable, complete local prep only and report live stages as `BLOCKED` or `DEFERRED_TO_REAL_SERVER_VALIDATION`.
- **D-58-04:** Single Linux VM using Podman/Docker Compose **Lite** profile (`deploy/compose/compose.hosted-lite.yml`). Leave `deploy/compose/compose.yml` untouched for local Windows dev.
- **D-58-05:** Dual-plane network boundaries: Caddy reverse proxy terminates HTTPS on `:443` (`/*` -> `/srv/ui`, `/api/*` -> `api:8000`, `flush_interval -1` on `/api/v1/metrics/stream`, `/readyz` internal-only); `:80` opened ONLY for HTTP-01 ACME; raw mTLS terminates on `gateway:9443`. Zero host port bindings on `postgres`, `clickhouse`, `valkey`, `api:8000`, and `gateway:8081`.
- **D-58-06:** Zero dev credentials or checked-in `deploy/certs/` keys in hosted environments. Fresh per-deployment CA, separate gateway/agent/collector certs, `0600` secret files in `0700` dirs, fail-closed `${VAR:?required}`, non-`default` `CLICKHOUSE_USER=zenvora`, container log limits (`max-size: 20m`, `max-file: 3`), and non-superuser `zenvora_app` RLS verified live.
- **D-58-07:** Valkey in Hosted Lite is **kept as currently implemented** in `compose.hosted-lite.yml` (`0600` mounted `valkey.conf`, RESP2 `AUTH`, `REDISCLI_AUTH` healthcheck, `check_valkey_sync()`). *(Note: EGM escalated `M-1` for optional removal; until the author explicitly flips it, retain parity as implemented.)*
- **D-58-08 (`gateway/cmd/pki/main.go` — `[HUMAN REVIEW]`):** Add `--mode all|init|gateway|client` (default `all` legacy), `--ca-dir` (defaults to `--out-dir`), `--days` (defaults: `365d` CA / `90d` leaf), `--dns-names`, `--ip-addrs`, `--client-name`, `--tenant-id`, `--host-id` (Site Collector convention `collector-<site-id>`). Refuse to overwrite existing `ca.key` unless `--force`; write private keys `0600`. Add `gateway/cmd/pki/main_test.go`.
- **D-58-09 (`storage/cmd/migrate/main.go` — `[HUMAN REVIEW]`):** Make `seed` fail-closed (refuse unless `ZENVORA_ENV` is explicitly `dev` or `local`, or explicit dev override flag). Add idempotent `bootstrap-hosted` (`--tenant-name`, `--tenant-slug`, `--token-out` `0600`), reading non-default `ZENVORA_APP_DB_PASSWORD` (reject empty / `dev_app_pw`), safe SQL literal quoting (reject control chars) for `ALTER ROLE`, upserting tenant & admin role (`["*"]`), populating `token_prefix`, storing SHA-256 hash in `api_tokens`, writing plaintext token once to `--token-out` (`0600`). Never log password or token. Add `storage/cmd/migrate/bootstrap_test.go`.
- **D-58-10 (`deploy/agent/zenvora-agent.service` & `agent/crates/agent-core/src/lib.rs`):** Remove ignored `--config /etc/zenvora/agent.yaml`; use plain `ExecStart=/usr/bin/zenvora-agent` with required `EnvironmentFile=/etc/zenvora/agent.env` (`0600`, no `-` prefix) reading native `ZENVORA_*` env vars (`lib.rs:92-102`). Ship `deploy/agent/agent.env.example` documenting `ZENVORA_DOMAIN_NAME` (TLS SNI verification name). Change default `gateway_addr` at `lib.rs:92` from `https://127.0.0.1:4317` to `https://127.0.0.1:9443`.
- **D-58-11 (`scripts/bootstrap-hosted-lite.sh`):** Idempotently create `/etc/zenvora/secrets/` (`0700`) and `/etc/zenvora/pki/` (`0700`), generate random secrets & `0600` `valkey.conf` + `.env.hosted`, invoke `pki` via container image (`podman/docker run --rm ... zenvora/gateway:0.1.0 pki --mode ...`), start backing stores (`01-init-roles.sh` pre-creates `zenvora_app`), run `migrate up` + `migrate bootstrap-hosted`, bring up stack, and verify internal `http://127.0.0.1:8000/readyz` returns `{"status": "ready"}`.
- **D-58-12:** Backup scope covers all three together: (1) Postgres `pg_dump -U zenvora_migrator -Fc` (never `zenvora_app`), (2) ClickHouse full `BACKUP DATABASE zenvora` via `deploy/compose/clickhouse/backups.xml`, (3) `0600` archive of `/etc/zenvora/pki/` and `/etc/zenvora/secrets/` with `SHA256SUMS`. Rollback across **all** upgrades is snapshot-based, never `goose down`.
- **D-58-13:** Create `docs/operations/hosted-lite-deployment-guide.md` scoped strictly to Hosted Lite (VM sizing, conditional firewall rules, bootstrap, `scp` + `0600` binary/cert delivery, secret rotation, snapshot upgrade/rollback, backup/restore, troubleshooting, Standard-profile deferred `FlowsColdArchiver` defect), linking existing Phase 49 upgrade/rollback and Site Collector runbooks rather than duplicating them.
- **D-58-14:** Stage 2a connects 1 real Linux host via `zenvora-agent` strictly outbound over mTLS `:9443`: verify negative expired/wrong-CA rejection, live metrics, SQLite `agent-buffer` outage retention within `<= 10 MiB` idle RSS cap, and replay without series duplication.
- **D-58-15:** Stage 2b reuses `scripts/build-site-collector.sh`, `deploy/storage-collector/zenvora-site-collector.service`, and `docs/implementation/phase-49/site-collector-design-and-operations.md`. Evaluate `brocade-fos-rest` (`api/app/telemetry_presets.py:183-188`) first for FOS 8.2+ switches, then Tier 1 scalar SNMP OIDs (`collectors/internal/snmp/collector.go`), and ONLY apply Tier 2 patch (wire `bulk.go` + configurable SNMPv3 USM auth/priv) if the live switch requires it.
- **D-58-16:** Stage 2c operator login documents `https://<hosted-fqdn>/login` -> **Advanced** -> **API Bearer Token** (`LoginPage.tsx`, `api/app/auth.py:100-115`), SSE live updates (`<= 2s` from emit to browser under normal connectivity), and one controlled alert fire-and-clear cycle.
- **D-58-17:** Report strictly separated Stage 1 and Stage 2 verdicts mapped via the truth table in `docs/designs/phase-58-hosted-deployment-pilot-readiness.md` to one final status (`HOSTED_READY`, `PILOT_VALIDATED`, `BLOCKED`, or `DEFERRED_TO_REAL_SERVER_VALIDATION`) and record evidence in `docs/validation/phase-58-pilot-report.md` using the 8-label taxonomy. Never promote local/simulated evidence to `LIVE_SYSTEM_TESTED`.

### Agent's Discretion
- Exact shell helper structure inside `scripts/bootstrap-hosted-lite.sh` (POSIX `sh` vs `bash`, `podman` vs `docker` auto-detection).
- Exact Go helper names in `gateway/cmd/pki/main.go` and `storage/cmd/migrate/main.go` while matching all CLI flags and invariants above.
- Whether `bootstrap-hosted` also rotates `zenvora_migrator` password or leaves migrator rotation to `POSTGRES_PASSWORD` / `ALTER ROLE` in `bootstrap-hosted-lite.sh`.
- Exact table/section layout of `docs/operations/hosted-lite-deployment-guide.md` and `docs/validation/phase-58-pilot-report.md`.
- Open Questions 1–4 and `M-1`: live execution tasks must gate on human checkpoints rather than fabricating missing infra or approvals.

### Deferred Ideas (OUT OF SCOPE)
- Kubernetes, k3s, Helm chart deployment, and multi-node HA certification.
- Standard profile certification (Kafka, SeaweedFS, and unsigned `FlowsColdArchiver` S3 `PUT` defect).
- Mandatory inbound VPN polling architecture.
- New monitoring engines, speculative `storagepacks/brocade` engine before switch access, AI feature expansion, Rust rewrites, or broad frontend redesign.
- Aligning `deploy/airgap/build-bundle.sh` build contexts with `deploy/containers/` (noted as future follow-up).
- Optional removal of Valkey from Hosted Lite (`M-1`, deferred unless author requests it).
</user_constraints>

<phase_requirements>
## Phase Requirements

No separate `REQUIREMENTS.md` IDs were assigned in the prompt; Phase 58 maps directly to `D-58-01..D-58-17` from `58-CONTEXT.md`.

| Decision | Scope | Research Support |
|---|---|---|
| `D-58-01..03` | Gate 0 (`S1/S6/S8`, register merge, `STATE.md` sync) | Exact failure logs found in `docs/implementation/phase-49/end-to-end-test-report.md`; `jsonschema` missing (`yaml` present) in `api/.venv`; `55-VERIFICATION.md` 6 items extracted; `STATE.md` stale at `e4cd2d8`. |
| `D-58-04..07` | Hosted Lite stack & Valkey parity | `B-1..B-5` already implemented and verified; do NOT re-implement. Exact env/volume matrix extracted from `compose.hosted-lite.yml` and `.env.hosted.example`. |
| `D-58-08` | `gateway/cmd/pki/main.go` + `main_test.go` | Full file read (`164` lines); all 10 script callers verified to pass only legacy flags. |
| `D-58-09` | `storage/cmd/migrate/main.go` + `bootstrap_test.go` | Full file read (`233` lines); `api_tokens` schema verified in `00001_init_core.sql:51-60`; **critical finding:** 12 scripts/CI lines invoke `migrate seed` without `ZENVORA_ENV`. |
| `D-58-10` | `zenvora-agent.service`, `agent.env.example`, `lib.rs:92` | Zero Rust unit tests reference `4317` or `9443`; `zenvora-agent.service:11-12` confirmed broken (`EnvironmentFile=-...` optional + ignored `--config`). |
| `D-58-11..13` | `scripts/bootstrap-hosted-lite.sh`, runbook, backup/restore | **Critical findings:** `Containerfile.gateway:25` uses `ENTRYPOINT ["/usr/local/bin/gateway"]` (must pass `--entrypoint /usr/local/bin/pki`), and `uid 10001` needs read access to `0600` `gateway.key`. |
| `D-58-14..17` | Stage 2 pilot + report | Existing `build-site-collector.sh`, `zenvora-site-collector.service`, `brocade-fos-rest`, `collector.go`/`bulk.go`, `LoginPage.tsx`, and Phase 49 runbook headings verified. |
</phase_requirements>

## Summary

Blockers `B-1` through `B-5` (Valkey RESP2 `AUTH` in `api/`, `compose.hosted-lite.yml` + `Caddyfile` + `.env.hosted.example`, 4 repo-root `Containerfile.*` + split `api/requirements*.txt`, `01-init-roles.sh` + `backups.xml` + `backup-hosted-lite.sh` / `restore-hosted-lite.sh`, and `Risks & Mitigations`) are **already complete and locally verified** per [docs/validation/phase-58-blocker-remediation-report.md](file:///c:/Users/abhim/code_playground/Zenvora/docs/validation/phase-58-blocker-remediation-report.md) — plans MUST NOT re-implement them.

Four target artifacts remain uncreated (`deploy/agent/agent.env.example`, `scripts/bootstrap-hosted-lite.sh`, `docs/operations/hosted-lite-deployment-guide.md`, `docs/validation/phase-58-pilot-report.md`) and three production files require surgical edits (`gateway/cmd/pki/main.go`, `storage/cmd/migrate/main.go`, `deploy/agent/zenvora-agent.service` + `agent/crates/agent-core/src/lib.rs:92`). Deep reading surfaced **five concrete gotchas** that will break execution if the planner misses them:

1. **12 callers invoke `migrate seed` without `ZENVORA_ENV`:** Making `seed` fail-closed (`D-58-09`) breaks `.github/workflows/ci.yml:144-145` and 11 dev/E2E scripts (including Gate 0 `S1` `verify-vertical-slice.ps1:43` and `S8` `verify-api-e2e.ps1:24`) unless updated to pass `ZENVORA_ENV=dev` (or a dev flag) in the same wave.
2. **`Containerfile.gateway:25` sets `ENTRYPOINT ["/usr/local/bin/gateway"]`:** `scripts/bootstrap-hosted-lite.sh` MUST pass `--entrypoint /usr/local/bin/pki` when running `zenvora/gateway:0.1.0` — passing `pki --mode ...` as args passes them to `gateway`, not `pki`.
3. **Container UID vs `0600` secret file ownership:** `Containerfile.gateway:16` runs as `USER zenvora` (`uid 10001`). A bind-mounted `root:root 0600` `gateway.key` will fail with permission denied on Linux; `bootstrap-hosted-lite.sh` must `chown` `gateway.key` to `10001` (and ensure `valkey.conf` is readable by the Valkey container UID).
4. **PostgreSQL has `28` migrations, not `27`:** `storage/postgres/migrations/00028_grant_goose_db_version_select.sql` exists on disk and grants `SELECT ON TABLE public.goose_db_version TO zenvora_app` (required so `api/app/schema_compat.py` and `gateway` `checkPostgresSchemaVersion` avoid `SQLSTATE 42501`). Docs referencing `00001..00027` are stale by 1 migration.
5. **Stale progress doc vs actual `S1/S6/S8` source:** `docs/validation/gsd-progress-status-2026-12-24.md:4` is an older snapshot from `576ba11` and does NOT mention `S1/S6/S8`. The actual `S1/S6/S8` failure transcripts live in `docs/implementation/phase-49/end-to-end-test-report.md` (`#s1`, `#s6`, `#s8`, baseline `e4cd2d8`).

**Primary recommendation:** Sequence plans strictly as Wave 0 (Gate 0 closeout: `S1/S6/S8`, `real-server-validation-register.md`, `STATE.md`), Wave 1 (3 surgical code fixes + unit tests + `migrate seed` caller updates + `agent.env.example`), Wave 2 (`bootstrap-hosted-lite.sh` + `hosted-lite-deployment-guide.md` + local static/compose/footprint checks), and Wave 3/4 (human-gated Linux VM Stage 1 & real-hardware Stage 2 + `phase-58-pilot-report.md`).

## Architectural Responsibility Map

| Capability | Primary Tier | Secondary Tier | Rationale |
|---|---|---|---|
| TLS termination (`:443`), SPA static files, unbuffered SSE (`/api/v1/metrics/stream`) | Reverse Proxy (`Caddyfile`) | API / Backend (`api:8000`) | Same-origin HTTPS eliminates CORS drift; `flush_interval -1` prevents SSE buffering; `/readyz` stays internal-only. |
| Raw mTLS (`:9443`), SPIFFE SAN extraction, `live.Hub` SSE origin | Ingestion Gateway (`gateway:9443`) | PKI CLI (`gateway/cmd/pki`) | Client certs must reach `gateway` intact; Caddy cannot terminate mTLS on `:9443`. |
| Hosted CA / gateway / client cert issuance | CLI / Host Bootstrap (`gateway/cmd/pki`) | `scripts/bootstrap-hosted-lite.sh` | Per-deployment CA with non-destructive reuse and `0600` private keys. |
| Schema migration, `zenvora_app` password rotation, initial admin token | One-shot CLI (`storage/cmd/migrate`) | Postgres init (`01-init-roles.sh`) | `01-init-roles.sh` prevents `dev_app_pw` window on fresh DBs; `bootstrap-hosted` enforces idempotent non-seed tenant/role/token setup. |
| Host telemetry collection & WAN SQLite buffering | Remote Host (`zenvora-agent` systemd) | Gateway (`:9443` mTLS) | Outbound-only mTLS; `EnvironmentFile=/etc/zenvora/agent.env` avoids YAML deps and keeps config out of `/proc/<pid>/cmdline`. |
| Network/storage polling & `sitebuf` (`ZSB1`) WAN buffering | Remote Customer Site (`zenvora-site-collector`) | Gateway (`:9443` mTLS + gzip) | Outbound-only polling inside customer network; zero inbound ports. |
| Backup/restore & DR | Host Ops (`scripts/backup-hosted-lite.sh`, `restore-hosted-lite.sh`) | Postgres (`zenvora_migrator`), ClickHouse (`backups.xml`) | `zenvora_migrator` (`BYPASSRLS`) avoids silent zero-row RLS dumps; `BACKUP DATABASE zenvora` captures all tables/MVs/versions. |

## Project Constraints (from `AGENTS.md`)

- **Multi-tenancy:** Every table, query, and API endpoint enforces `tenant_id` (`FORCE ROW LEVEL SECURITY` in Postgres) `[VERIFIED: AGENTS.md]`.
- **Agent isolation (`SEC-11`):** Agents talk ONLY to `gateway/` over mTLS (`:9443`); no DB drivers/credentials in `agent/` `[VERIFIED: AGENTS.md]`.
- **Rust footprint:** `[profile.release]` caps release binary `<= 7 MB` and idle RSS `<= 10 MB`; `#![forbid(unsafe_code)]`; no `unwrap()` in production code `[VERIFIED: AGENTS.md]`.
- **Security human-review gate:** `gateway/cmd/pki`, `storage/cmd/migrate`, `compose.hosted-lite.yml`, and `real-server-validation-register.md` MUST preserve `[HUMAN REVIEW]` markers and never be falsely marked approved `[VERIFIED: AGENTS.md]`.
- **Packages:** Never install npm/pip/cargo/go dependencies without explicit approval `[VERIFIED: user global rules]`.
- **Directory contracts:** Read root `README.md` and target directory `README.md` before editing files `[VERIFIED: AGENTS.md]`.
- **Honest reporting:** Never claim Linux VM, pilot hardware, or human-review completion without real execution evidence `[VERIFIED: AGENTS.md]`.

## Already Remediated (`B-1`–`B-5` — Do Not Re-Implement)

Verified against `docs/validation/phase-58-blocker-remediation-report.md` (baseline `06ef7ba`):

| Blocker | Status | Artifacts Already On Disk |
|---|---|---|
| `B-1` Valkey RESP2 `AUTH` + unified `/readyz` | `UNIT_TESTED` (`37 passed`) | `api/app/config.py`, `api/app/services/health_probe.py`, `api/app/main.py`, `api/tests/test_health_probe_valkey.py` |
| `B-2` Gateway↔API SSE auth + `0.0.0.0` binds + Caddy | `UNIT_TESTED`, `LOCAL_INTEGRATION_TESTED` | `deploy/compose/compose.hosted-lite.yml`, `deploy/compose/reverse-proxy/Caddyfile`, `deploy/compose/.env.hosted.example`, `api/tests/test_gateway_sse_relay.py` |
| `B-3` 4 Multi-stage Containerfiles + split Python reqs | `LOCAL_INTEGRATION_TESTED` | `deploy/containers/Containerfile.{gateway,migrate,api,ui}`, `api/requirements.txt`, `api/requirements-dev.txt` |
| `B-4` Backup/restore + `backups.xml` + `01-init-roles.sh` | `LOCAL_INTEGRATION_TESTED` | `deploy/airgap/backup-restore.md`, `deploy/compose/clickhouse/backups.xml`, `deploy/compose/postgres/01-init-roles.sh`, `scripts/{backup,restore}-hosted-lite.sh` |
| `B-5` Risks & Mitigations + config hygiene | `LOCAL_INTEGRATION_TESTED` (human review deferred) | `docs/designs/phase-58-hosted-deployment-pilot-readiness.md`, `deploy/compose/compose.hosted-lite.yml` |

*(Confirmed on disk: `deploy/agent/agent.env.example`, `scripts/bootstrap-hosted-lite.sh`, `docs/operations/hosted-lite-deployment-guide.md`, and `docs/validation/phase-58-pilot-report.md` all return `False` from `Test-Path`.)*

## Gate 0 Exact State (`P58-G0`)

### 1. Phase 57 Stage 1 Open Failures (`S1`, `S6`, `S8`)
- **Doc mismatch note:** `docs/validation/gsd-progress-status-2026-12-24.md:4` records `main at 576ba11` (pre-Phase 56/57) and contains **no** `S1`/`S6`/`S8` entries `[VERIFIED: docs/validation/gsd-progress-status-2026-12-24.md:1-222]`.
- **Actual source:** `docs/implementation/phase-49/end-to-end-test-report.md` (`Baseline Commit: e4cd2d8`, line `4`; summary `13 PASS / 3 FAIL / 0 BLOCKED_ON_PHASE_54_56 / 0 SKIPPED / 2 DEFERRED`, line `8`):
  - **`S1` (`#s1`, lines `48-90`):** `scripts\verify-vertical-slice.ps1` exited `1` (`83079 ms`): `API failed to become ready on http://127.0.0.1:8000/healthz` (at `scripts/verify-vertical-slice.ps1:139`). Compose standard, migrations (`CH=4`, `PG=27` at time of run), seed, PKI, and Rust release build all succeeded before the API probe failed.
  - **`S6` (`#s6`, lines `204-230`):** `api\.venv\Scripts\python.exe -m pytest tests/contracts/test_phase48_conformance.py -q` exited `2` (`938 ms`): `ModuleNotFoundError: No module named 'jsonschema'`.
    - Imports in `tests/contracts/test_phase48_conformance.py:18-20`: `import yaml`, `from jsonschema import Draft202012Validator, FormatChecker`, `from referencing import Registry, Resource`.
    - Local venv probe (this session): `jsonschema= False yaml= True` (`api/requirements-dev.txt:4-5` already pins `jsonschema>=4.23.0` and `PyYAML>=6.0.2`). Installing `jsonschema` into `api/.venv` requires explicit user approval per `AGENTS.md` / global rules.
  - **`S8` (`#s8`, lines `259-275`):** `scripts\verify-api-e2e.ps1` exited `124` (`180023 ms`): `[timeout] Process exceeded 180s and was terminated.` (`verify-api-e2e.ps1:4` uses alternate ports `18000/14318/19443/14317/18089` and runs full pytest + Newman).

### 2. Phase 55's 6 `[HUMAN REVIEW]` / Deferred Items to Merge (`55-VERIFICATION.md:10-28`)
Verbatim items from `.planning/phases/55-site-collector-wan-edge-fenced-ha/55-VERIFICATION.md:10-28`:
1. **Security & architecture `[HUMAN REVIEW]` sign-off (`T-55-01, T-55-02, T-55-03, T-55-06, T-55-08, T-55-09, T-55-10`):** Vault `SecretRefSafeError`/`RedactSecretError`, `sitebuf` bounded decompression/quota isolation, `shard/lease.go` fencing & `local_only` gate, `snmptrap` clear-first bypass/normalization, and `main.go` health/lease wiring. (`[HUMAN REVIEW]` markers preserved at `collectors/cmd/collectors/main.go:55`, `collectors/internal/shard/lease.go:11`, `collectors/internal/snmptrap/listener.go:51,282,530`.)
2. **Linux Go race detector:** `cd collectors && go test -race -count=1 ./...` (NOT RUN on Windows; lacks CGO).
3. **`systemd` unit validation:** Install and validate `deploy/storage-collector/zenvora-site-collector.service` on Linux (`--config /etc/zenvora/site-collector.json`, probes on `ZENVORA_COLLECTORS_HEALTH_LISTEN`).
4. **ARM64 runtime execution:** Execute `dist/site-collector/zenvora-site-collector-linux-arm64` on real ARM64 hardware (cross-compiled only on `windows/amd64`).
5. **Multi-node split-brain HA failover:** Distributed `LeaseStore` (Valkey/Postgres); Phase 55 ships `InMemoryLeaseStore` (`ha_scope=local_only`).
6. **Live WAN outage soak test:** `sitebuf` disk quota eviction, hysteresis backpressure, replay recovery, flow/trap reduction under real gateway + network fault injection.

### 3. `docs/validation/real-server-validation-register.md` Structure
- Header baseline (`line 4`): `8e18c2c` (stale — update to current `HEAD` `06ef7ba` or later).
- Exact 8 columns (`line 18`): `| # | Item | Component / Risk | Classification | Local Automated Coverage | Real-Server Test Required | Evidence Required | Status |` — add `Phase 58 Lite Classification` column per `D-58-02`.
- Exact current row `#2` (`line 22`): `Phase 19a gateway, Valkey relay, bearer authentication, live hub, OTLP trace paths` (`gateway/cmd/gateway`, `gateway/internal/live`, `gateway/internal/auth`, `gateway/internal/otlp`) — split into `#2a` (`HOSTED_LITE_BLOCKER`) and `#2b` (`DEFERRED_NON_BLOCKER`).
- Total existing rows: `13` (`1`, `2`, `3a`–`3e`, `4`–`9`), all `DEFERRED_TO_REAL_SERVER_VALIDATION` (`lines 20-32`).

### 4. `.planning/STATE.md` Baseline Reconciliation
- `.planning/STATE.md:11` has `state_head: e4cd2d8d530a033e4e6669fdec74803b56b761e0` and line `34` states `Baseline HEAD: e4cd2d8`.
- Actual `git rev-parse HEAD`: `06ef7bab6c5b0ba1b784afdbec28da7e9c2578c0` (`06ef7ba feat(phase-57): add benchmarks, WAN proof, TCO CLI, E2E matrix, and EGM drift fixes [HUMAN REVIEW]`).

## Remaining Stage 1 Code Fixes & Packaging Details

### 1. `gateway/cmd/pki/main.go` (`164` lines, `[HUMAN REVIEW]`)
- **Current flags (`lines 24-26`):** `--out-dir` (`"deploy/certs"`), `--tenant-id` (`"00000000-0000-0000-0000-000000000001"`), `--host-id` (`"dev-host-01"`).
- **Current behavior:**
  - CA (`lines 43-75`): ECDSA P-256, `NotAfter: now.Add(365 * 24 * time.Hour)` (`line 58`), `IsCA: true` (`line 61`), `MaxPathLenZero: true` (`line 62`); unconditionally overwrites `ca.crt`/`ca.key` (`line 73`).
  - Gateway cert (`lines 77-105`): `NotAfter: now.Add(90 * 24 * time.Hour)` (`line 92`), `ExtKeyUsageServerAuth` (`line 94`), hardcoded `DNSNames: []string{"localhost", "gateway"}` (`line 95`), `IPAddresses: []net.IP{net.ParseIP("127.0.0.1"), net.IPv6loopback}` (`line 96`). *(Note: `docs/designs/phase-58-hosted-deployment-pilot-readiness.md` cites `88-106`; actual `gwTmpl` is `85-97`.)*
  - Agent cert (`lines 107-137`): `spiffe://zenvora/tenant/%s/host/%s` (`line 108`), `ExtKeyUsageClientAuth` (`line 127`), always written to `agent.crt`/`agent.key` (`line 134`).
  - File writer (`lines 146-163`): `.crt` mode `0o644` (`line 149`), `.key` mode `0o600` (`line 159`).
- **Existing dep (`gateway/go.mod:15`):** `github.com/google/uuid v1.6.0` (zero new deps needed; Go stdlib `crypto/x509`, `encoding/pem`, `net`, `flag`).
- **Callers verified (`git grep cmd/pki`):** 10 script invocations (`scripts/export-release.ps1:93`, `scripts/start-all.ps1:62`, `scripts/verify-api-e2e.{ps1,sh}:29`, `scripts/verify-phase3-scale.{ps1:64,sh:27}`, `scripts/verify-phase4-topology.{ps1:84,sh:31}`, `scripts/verify-vertical-slice.{ps1:53,sh:27}`). Every caller passes only `--out-dir`, `--tenant-id`, `--host-id` — keeping `--mode` default `all` preserves 100% compatibility.
- **No existing tests:** `gateway/cmd/pki/` contains only `main.go` and `README.md`.

### 2. `storage/cmd/migrate/main.go` (`233` lines, `[HUMAN REVIEW]`)
- **Current subcommands & flag (`lines 46-73`):** `up`, `down`, `status`, `seed`; `--target all|clickhouse|postgres` (default `all`).
- **Current `seedPostgres` (`lines 137-185`):** Connects with `pgx` stdlib (`_ "github.com/jackc/pgx/v5/stdlib"` line `19`), inserts into `tenants (id, name, slug)`, `roles (id, tenant_id, name, permissions)` (`'["*"]'::jsonb`), and `api_tokens (id, tenant_id, role_id, name, token_hash, token_prefix)` (`line 172`) using hardcoded `devRawToken = "hb_dev_token_local_only_00000001"` (`line 32`) and `devTokenPrefix = "hb_dev_t"` (`line 33`).
- **Schema verified (`storage/postgres/migrations/00001_init_core.sql:51-60`):**
  ```sql
  CREATE TABLE IF NOT EXISTS api_tokens (
      id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      tenant_id    UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      role_id      UUID REFERENCES roles(id) ON DELETE SET NULL,
      name         TEXT NOT NULL,
      token_hash   TEXT NOT NULL UNIQUE,
      token_prefix TEXT NOT NULL,
      expires_at   TIMESTAMPTZ,
      created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
  );
  ```
- **Role creation verified (`00001_init_core.sql:5-10`):**
  `zenvora_migrator` (`WITH LOGIN BYPASSRLS PASSWORD 'dev_migrator_pw'`), `zenvora_app` (`WITH LOGIN NOBYPASSRLS NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD 'dev_app_pw'`).
- **Migration count correction:** `storage/postgres/migrations/` has **28** `.sql` files (`00001..00028`), not `27`. `00028_grant_goose_db_version_select.sql:1-24` grants `SELECT ON TABLE public.goose_db_version TO zenvora_app`. Compatibility window in `api/app/schema_compat.py:28-29` and `gateway/cmd/gateway/main.go:41-42` is `25..35`, so `28` passes.
- **Existing deps (`storage/go.mod:7-10`):** `github.com/google/uuid v1.6.0`, `github.com/jackc/pgx/v5 v5.13.0`, `github.com/pressly/goose/v3 v3.30.2` (zero new deps needed).
- **No existing tests:** `storage/cmd/migrate/` contains only `main.go` and `README.md`.
- **CRITICAL — 12 existing `migrate seed` callers (none set `ZENVORA_ENV`):**
  - `.github/workflows/ci.yml:144-145`
  - `scripts/start-all.ps1:51`
  - `scripts/verify-api-e2e.ps1:24`, `scripts/verify-api-e2e.sh:28`
  - `scripts/verify-phase3-scale.ps1:54`, `scripts/verify-phase3-scale.sh:24`
  - `scripts/verify-phase4-topology.ps1:72`, `scripts/verify-phase4-topology.sh:26`
  - `scripts/verify-phase5-ai-enterprise.ps1:41`, `scripts/verify-phase5-ai-enterprise.sh:22`
  - `scripts/verify-vertical-slice.ps1:43`, `scripts/verify-vertical-slice.sh:24`
  - *(Plus doc snippets: `deploy/compose/README.md:36`, `docs/onboarding.md:74`.)*
  - `git grep -n "ZENVORA_ENV"` returned **zero** matches across `storage/`, `gateway/`, `api/`, `deploy/`, `scripts/`. Adding the fail-closed guard to `seed` REQUIRES updating those callers to set `ZENVORA_ENV=dev` (or the explicit dev override flag) in the same plan/wave.

### 3. `deploy/agent/zenvora-agent.service` (`52` lines) & `agent/crates/agent-core/src/lib.rs`
- `deploy/agent/zenvora-agent.service:9-12`:
  ```ini
  User=zenvora-agent
  Group=zenvora-agent
  EnvironmentFile=-/etc/zenvora/agent.env
  ExecStart=/usr/bin/zenvora-agent --config /etc/zenvora/agent.yaml
  ```
  Line `11` has the optional `-` prefix (must be removed so missing env file fails fast), and line `12` passes `--config /etc/zenvora/agent.yaml`, which hits the wildcard `_ => {}` arm in `agent/crates/agent-core/src/lib.rs:229`.
- `agent/crates/agent-core/src/lib.rs:92-102` (exact env vars for `deploy/agent/agent.env.example`):
  - `ZENVORA_GATEWAY_ADDR` (line `92`: currently `"https://127.0.0.1:4317"` -> change to `"https://127.0.0.1:9443"`)
  - `ZENVORA_DOMAIN_NAME` (line `93`: default `"localhost"` — TLS SNI server name matching gateway cert SAN)
  - `ZENVORA_TENANT_ID` (line `94`: default `"00000000-0000-0000-0000-000000000001"`)
  - `ZENVORA_HOST_ID` (line `95`: default `"local-host"`)
  - `ZENVORA_CA_CERT` (line `96`: default `"deploy/certs/ca.crt"`)
  - `ZENVORA_CLIENT_CERT` (line `98`: default `"deploy/certs/agent.crt"`)
  - `ZENVORA_CLIENT_KEY` (line `101`: default `"deploy/certs/agent.key"`)
  - `ZENVORA_BUFFER_PATH` (line `102`: default `"agent-buffer.db"`)
  - Optional tuning (`lines 103-119`): `ZENVORA_INTERVAL_SECS` (`10`), `ZENVORA_PROCESS_INTERVAL_TICKS` (`6`), `ZENVORA_MAX_MEM_MB` (`10`), `ZENVORA_MAX_CPU_PCT` (`2.0`), `ZENVORA_LOG_PATHS`, `ZENVORA_ALLOWED_LOG_ROOTS`.
- **Unit test impact:** `git grep -n "4317\|9443" -- agent/` found only `agent/crates/agent-core/src/lib.rs:92` (zero Rust tests assert `4317`).

### 4. `deploy/compose/compose.hosted-lite.yml` (`185` lines) & `.env.hosted.example` (`25` lines)
Exact inputs `scripts/bootstrap-hosted-lite.sh` must generate:

| Env Var (`.env.hosted.example`) | Default in Compose | Fail-Closed? | Notes |
|---|---|---|---|
| `ZENVORA_PUBLIC_HOST` | none | Yes (`:?`) | Used in `api` `ZENVORA_CORS_ORIGINS=https://${ZENVORA_PUBLIC_HOST}` (`line 143`) |
| `ZENVORA_SITE_ADDRESS` | `:443` | No | Caddy site address (`Caddyfile:1`); set to FQDN for ACME or `:443` |
| `POSTGRES_USER` | `zenvora_migrator` | No | Migrator / `pg_dump` user (`BYPASSRLS`) |
| `POSTGRES_DB` | `zenvora` | No | Database name |
| `POSTGRES_PASSWORD` | none | Yes (`:?`) | Random secret |
| `ZENVORA_APP_DB_PASSWORD` | none | Yes (`:?`) | Rejected if empty or `dev_app_pw` (`01-init-roles.sh:4-11`) |
| `CLICKHOUSE_USER` | `zenvora` | No | Non-`default` user (`line 39`) |
| `CLICKHOUSE_DB` | `zenvora` | No | Database name |
| `CLICKHOUSE_PASSWORD` | none | Yes (`:?`) | Random secret |
| `VALKEY_PASSWORD` | none | Yes (`:?`) | Used in `REDISCLI_AUTH` healthcheck (`line 65`) & `api` (`line 140`) |
| `ZENVORA_VALKEY_CONF` | none (`/etc/zenvora/secrets/valkey.conf`) | Yes (`:?`) | `0600` file containing `requirepass <VALKEY_PASSWORD>` (`line 63`) |
| `ZENVORA_LIVE_INTERNAL_KEY` | none | Yes (`:?`) | Shared between `gateway` (`line 111`) and `api` (`line 142`) |
| `ZENVORA_PKI_DIR` | none (`/etc/zenvora/pki`) | Yes (`:?`) | Contains `ca.crt`, `gateway.crt`, `gateway.key` (`line 114`) |

Named volumes (`compose.hosted-lite.yml:176-183`): `pgdata`, `chdata`, `chbackups`, `valkeydata`, `gwspool`, `caddydata`, `caddyconfig`.
Published host ports: ONLY `9443:9443` (`gateway:96`) and `443:443` (`reverse-proxy:163`).
Backup/restore script defaults (`scripts/backup-hosted-lite.sh:12-17`): `ENV_FILE=/etc/zenvora/.env.hosted`, `OUT_DIR=/var/backups/zenvora`, `PKI_DIR=/etc/zenvora/pki`, `SECRETS_DIR=/etc/zenvora/secrets`, `OCI_COMPOSE="podman compose"`.

## Stage 2 Reuse Artifacts (Link / Reuse — Do Not Duplicate)

- **Site Collector build script:** `scripts/build-site-collector.sh` (`43` lines) — builds `linux/amd64`, `linux/arm64`, `windows/amd64` with `CGO_ENABLED=0 -trimpath -ldflags "-s -w"` into `${1:-dist/site-collector}` and writes `SHA256SUMS`.
- **Site Collector systemd unit:** `deploy/storage-collector/zenvora-site-collector.service` (`50` lines) — `User=zenvora`, `ExecStart=/usr/local/bin/zenvora-site-collector --config /etc/zenvora/site-collector.json` (`line 11`), `ReadOnlyPaths=/etc/zenvora`, `ReadWritePaths=/var/lib/zenvora/site-buffer`.
- **Site Collector runbook headings (`docs/implementation/phase-49/site-collector-design-and-operations.md`, `105` lines):**
  1. `1. Architecture & Separation from Rust Host Agent (D-55-02)` (Key Phase 55 Wiring)
  2. `2. Build & Checksum Matrix`
  3. `3. Service Lifecycle` (Linux `systemd` + Windows `ZenvoraSiteCollector`)
  4. `4. Health, Readiness, and Metrics Probes` (`/healthz`, `/readyz`, `/metrics` on `ZENVORA_COLLECTORS_HEALTH_LISTEN`)
  5. `5. Upgrade & Rollback Drain Gate`
- **Upgrade/rollback runbook headings (`docs/implementation/phase-49/upgrade-and-rollback-guide.md`, `153` lines):**
  1. `1. Pre-Upgrade Database Backup Prerequisites` (`1.1 PostgreSQL`, `1.2 ClickHouse Snapshot / Freeze`, `1.3 SeaweedFS Cold Archive Bucket Backup`)
  2. `2. N-2 Backwards-Compatible Migration Rules & Compatibility Matrix` (`2.1 Migration Rules`, `2.2 Startup Compatibility Matrix`)
  3. `3. Staged Rollout Order`
  4. `4. Profile Transitions: lite <-> standard <-> distributed`
  5. `5. Rollback Procedures` (`5.1 Binary Rollback`, `5.2 Full Database Rollback`)
- **Brocade Fabric OS REST preset (`api/app/telemetry_presets.py:183-204`):** `name="brocade-fos-rest"`, `vendor_family="switch_rest"`, `auth_config.type="session_login"`, `login_path="/rest/login"`, `token_gjson_path="Authorization"`, `array_path="Response.fibrechannel-statistics"`, metric `san.fc.rx_frames` (`in-frames`, `labels={"port_name": "name"}`).
- **Conditional Tier 2 SNMP (`collectors/internal/snmp/`):**
  - `collector.go:84-101`: SNMPv3 hardcodes `AuthenticationProtocol: gosnmp.SHA256` and `PrivacyProtocol: gosnmp.AES`.
  - `collector.go:152`: calls scalar `client.Get(target.OIDs)` only.
  - `bulk.go:15-19,70`: `CollectBulk(...)` already exists with `MaxBulkRepetitions = 50`, `MaxBulkPages = 100`, `OIDAllowlist`, and `CounterTracker` delta computation — do NOT hand-roll a second walker if Tier 2 is triggered.
- **UI Bearer Token login (`ui/packages/shell/src/layout/LoginPage.tsx:543-609`):** `Advanced` disclosure button (`line 548`) -> `API Bearer Token` label (`line 592`) -> `Input` (`aria-label="Bearer Token"`, `type="password"`, `line 596`). Backed by `PostgresTokenVerifier` calling `resolve_api_token(%s)` in `api/app/auth.py:102-120`.

## Common Pitfalls

### Pitfall 1: Breaking 12 `migrate seed` Callers (Including Gate 0 & CI)
- **What goes wrong:** Making `migrate seed` fail-closed without updating existing callers breaks `.github/workflows/ci.yml:144-145` and 11 dev/E2E scripts (`start-all.ps1`, `verify-*.{ps1,sh}`).
- **How to avoid:** Update all 12 callers to set `ZENVORA_ENV=dev` (or pass the explicit dev flag) in the same wave as `storage/cmd/migrate/main.go`.

### Pitfall 2: Calling `zenvora/gateway:0.1.0 pki` Without `--entrypoint`
- **What goes wrong:** `deploy/containers/Containerfile.gateway:25` sets `ENTRYPOINT ["/usr/local/bin/gateway"]`, so `podman run --rm zenvora/gateway:0.1.0 pki --mode init` invokes `gateway`, not `/usr/local/bin/pki`.
- **How to avoid:** In `scripts/bootstrap-hosted-lite.sh`, invoke `podman run --rm --entrypoint /usr/local/bin/pki -v /etc/zenvora/pki:/pki:Z zenvora/gateway:0.1.0 --mode ...`.

### Pitfall 3: `0600` Key File Unreadable by Non-Root Container UID
- **What goes wrong:** `Containerfile.gateway:16` runs as `USER zenvora` (`uid 10001`). A `root:root 0600` `gateway.key` bind-mounted read-only into `gateway` causes `load gateway TLS keypair ... permission denied` (`gateway/cmd/gateway/main.go:93`).
- **How to avoid:** In `bootstrap-hosted-lite.sh`, set ownership of `/etc/zenvora/pki/gateway.key` to `10001` (or group-read `0640` with container UID group) and confirm `gateway` starts cleanly; verify `valkey.conf` readability for `valkey:9.2.1-alpine` as well. *(Remember `ReadOnlyPaths=/etc/zenvora` in `zenvora-agent.service:21` requires `zenvora-agent` user read permission on `/etc/zenvora/agent.env` and `agent.key`.)*

### Pitfall 4: Caddy HTTP-01 ACME (`:80`) & Private CA TLS Gap
- **What goes wrong:** `compose.hosted-lite.yml:162-163` publishes only `"443:443"`, and `Caddyfile:1` has no custom `tls <cert> <key>` directive. If Open Question 2 chooses HTTP-01 ACME, `:80` is not mapped; if it chooses a private CA cert, Caddy needs a mounted cert/key + `tls` line (or override file).
- **How to avoid:** Document both paths explicitly in `docs/operations/hosted-lite-deployment-guide.md` and gate live Caddy startup on Open Question 2.

### Pitfall 5: Stale `00001..00027` Assumption & `bootstrap-hosted` `zenvora_migrator` Password
- **What goes wrong:** `storage/postgres/migrations/` contains `28` migrations (`00028_grant_goose_db_version_select.sql`). Also, `bootstrap-hosted` receives `ZENVORA_PG_MIGRATE_DSN`, so ensure `01-init-roles.sh` / `POSTGRES_PASSWORD` keep `zenvora_migrator` in sync and never log DSNs, passwords, or plaintext tokens.

### Pitfall 6: `zenvora-agent` Running as `zenvora-agent` Reading `0600` Files
- **What goes wrong:** `deploy/agent/zenvora-agent.service:9-10` runs as `zenvora-agent:zenvora-agent`. If `/etc/zenvora/agent.env` or `agent.key` is `root:root 0600`, systemd fails or agent fails TLS startup.
- **How to avoid:** Document `chown zenvora-agent:zenvora-agent` + `chmod 0600` (and directory `0750`) in `docs/operations/hosted-lite-deployment-guide.md`.

### Pitfall 7: `bootstrap-hosted-lite.sh` Shell Quoting & `podman` vs `docker`
- **What goes wrong:** Running `compose.hosted-lite.yml` with `docker compose` vs `podman compose` behaves identically only if `OCI_COMPOSE` is auto-detected, and `set -x` would leak secrets into logs.
- **How to avoid:** Auto-detect `podman compose` / `docker compose`, never enable `set -x`, and avoid passing secrets on CLI arguments where `env` / stdin / files work (`openssl rand -hex` or `tr` into `0600` files).

## Environment Availability

Probed locally on Windows 11 PowerShell 5.1 this session:

| Dependency | Required By | Available | Version / Path | Fallback |
|---|---|---|---|---|
| `podman.exe` | Compose checks, container builds | ✓ | `C:\Users\abhim\AppData\Local\Programs\Podman\podman.exe` | — |
| `go.exe` | `pki`, `migrate`, `collectors` tests | ✓ | `C:\Program Files\Go\bin\go.exe` | — |
| `cargo.exe` / `rustc.exe` | `agent-core` tests & footprint | ✓ | `C:\Users\abhim\.cargo\bin\` | — |
| `api\.venv\Scripts\python.exe` | `pytest`, `ruff`, E2E | ✓ | Present (`yaml=True`, `jsonschema=False`) | Install `jsonschema` (needs user approval for `S6`) |
| `jsonschema` in `api/.venv` | Gate 0 `S6` (`test_phase48_conformance.py`) | ✗ | Missing | None — requires user-approved install from `api/requirements-dev.txt:4` |
| Linux VM (`>= 4 GiB` RAM) | Stage 1 (`HOSTED_READY`) | ✗ (not confirmed) | — | Report `BLOCKED` / `DEFERRED_TO_REAL_SERVER_VALIDATION` |
| Real Linux host + SNMP/Brocade target | Stage 2 (`PILOT_VALIDATED`) | ✗ (not confirmed) | — | Report `DEFERRED_TO_REAL_SERVER_VALIDATION` |

## Validation Architecture

### Test Framework
| Property | Value |
|---|---|
| Go tests | `go test` (`gateway/`, `storage/`, `collectors/`) — Windows (no `-race`/CGO) |
| Rust tests | `cargo test --manifest-path agent\Cargo.toml` |
| Python tests | `api\.venv\Scripts\python.exe -m pytest` (note: `jsonschema` missing for `tests/contracts/test_phase48_conformance.py`) |
| Compose validation | `podman compose -f deploy/compose/compose.hosted-lite.yml config` |
| Footprint check | `scripts\check-agent-footprint.ps1` (`<= 7 MiB` binary, `<= 10 MiB` idle RSS) |
| Shell syntax | `sh -n` / `bash -n` (unavailable natively on Windows unless Git Bash/WSL is invoked) |

### Phase Requirements → Test Map (Windows PowerShell 5.1 — No `&&`/`||`, use `;`)

| Decision | Behavior | Test Type | Automated Command (PowerShell 5.1) | File Exists? |
|---|---|---|---|---|
| `D-58-01` (`S1`) | Vertical slice clean pass | integration | `powershell -NoProfile -ExecutionPolicy Bypass -File scripts\verify-vertical-slice.ps1` | ✅ |
| `D-58-01` (`S6`) | Phase 48 contract conformance | contract | `api\.venv\Scripts\python.exe -m pytest tests\contracts\test_phase48_conformance.py -q` | ✅ (needs `jsonschema`) |
| `D-58-01` (`S8`) | API E2E suite within timeout | integration | `powershell -NoProfile -ExecutionPolicy Bypass -File scripts\verify-api-e2e.ps1` | ✅ |
| `D-58-07` (`B-1`/`B-2`) | Valkey AUTH, `/readyz`, SSE relay regression | unit | `api\.venv\Scripts\python.exe -m pytest api\tests\test_health_probe_valkey.py api\tests\test_gateway_sse_relay.py api\tests\test_workspace_status_u15.py -q` | ✅ |
| `D-58-08` | `pki` modes, SANs, no-overwrite, `0600` keys | unit | `go -C gateway test -v -count=1 ./cmd/pki/...` | ❌ Wave 1 (`main_test.go`) |
| `D-58-09` | `migrate seed` fail-closed + `bootstrap-hosted` idempotency/hash/mode | unit | `go -C storage test -v -count=1 ./cmd/migrate/...` | ❌ Wave 1 (`bootstrap_test.go`) |
| `D-58-10` | `agent-core` default `:9443` + tests + footprint | unit / perf | `cargo test --manifest-path agent\Cargo.toml -p agent-core; powershell -ExecutionPolicy Bypass -File scripts\check-agent-footprint.ps1` | ✅ |
| `D-58-04..06` | Compose fail-closed (negative) & ports (positive) | config | `podman compose -f deploy/compose/compose.hosted-lite.yml config` (expect `$LASTEXITCODE -ne 0`); then with temp complete `--env-file` (expect `$LASTEXITCODE -eq 0`, only `443` and `9443` published) | ✅ |
| `D-58-11` | `bootstrap-hosted-lite.sh` syntax check | static | `wsl sh -n scripts/bootstrap-hosted-lite.sh` (or `bash -n` on Linux/Git Bash) | ❌ Wave 2 |
| `D-58-12..13` | Backup/restore & runbook checks | manual / live | Linux VM: `scripts/backup-hosted-lite.sh` -> `scripts/restore-hosted-lite.sh` | ✅ / ❌ doc |
| `D-58-14..17` | Stage 1 Linux VM (`HOSTED_READY`) & Stage 2 real infra (`PILOT_VALIDATED`) | manual / human-gated | `DEFERRED_TO_REAL_SERVER_VALIDATION` until Linux VM + pilot targets exist | ❌ Wave 3/4 |

### Sampling Rate
- **Per task commit:** Run that task's targeted unit/config command above (`go test`, `cargo test`, `pytest`, or `podman compose config`).
- **Per wave merge:** Run `go -C gateway test -count=1 ./cmd/pki/... ./internal/live/...; go -C storage test -short ./...; cargo test --manifest-path agent\Cargo.toml -p agent-core; api\.venv\Scripts\python.exe -m pytest api\tests\test_health_probe_valkey.py api\tests\test_gateway_sse_relay.py api\tests\test_workspace_status_u15.py -q`.
- **Phase gate (local):** All automated commands green + `check-agent-footprint.ps1` pass. Live Linux VM (`HOSTED_READY`) and pilot hardware (`PILOT_VALIDATED`) checks gated on human execution checkpoints — never mocked or falsely promoted to `LIVE_SYSTEM_TESTED`.

### Wave 0 Gaps
- [ ] User approval to install `jsonschema>=4.23.0` (`api/requirements-dev.txt:4`) into `api\.venv` for `S6`.
- [ ] `gateway/cmd/pki/main_test.go` (created in Wave 1 alongside `D-58-08`).
- [ ] `storage/cmd/migrate/bootstrap_test.go` (created in Wave 1 alongside `D-58-09`).

## Package Legitimacy Audit

No new external npm, PyPI, Cargo, or Go dependencies are introduced by Phase 58 (`gateway/go.mod`, `storage/go.mod`, and `agent/Cargo.toml` already contain all needed dependencies). Gate 0 `S6` uses `jsonschema>=4.23.0`, which is already declared in `api/requirements-dev.txt:4` and referenced by `tests/contracts/test_phase48_conformance.py:19`.

## Security Domain

| ASVS Category | Applies | Standard Control |
|---|---|---|
| V2 Authentication | yes | Deployment-unique SHA-256 hashed bearer tokens (`api_tokens`, `crypto/rand`), mTLS SPIFFE SAN (`spiffe://zenvora/tenant/<tid>/host/<hid>`), no `hb_dev_token_local_only_00000001`. |
| V3 Session Management | yes | `LoginPage.tsx` keeps bearer token in Redux memory (no `localStorage` persistence); Caddy enforces HTTPS `:443`. |
| V4 Access Control | yes | Non-superuser `zenvora_app` (`NOBYPASSRLS`) with `FORCE ROW LEVEL SECURITY` on 88 tables; `zenvora_migrator` (`BYPASSRLS`) strictly for migrations and `pg_dump`. |
| V5 Input Validation | yes | `pki`: `uuid.Parse` + non-empty `host-id` / SANs; `migrate bootstrap-hosted`: reject empty/`dev_app_pw`, reject control chars, safe SQL literal quoting. |
| V6 Cryptography | yes | ECDSA P-256 (`crypto/ecdsa`), 128-bit `crypto/rand` serials, 32-byte `crypto/rand` tokens, SHA-256 digests, `0600` private keys in `0700` dirs. |

### Known Threat Patterns
- **Default credential / seed leakage:** Mitigated by fail-closed `migrate seed` (`ZENVORA_ENV=dev|local`) + `01-init-roles.sh` + `${VAR:?required}` in `compose.hosted-lite.yml`.
- **Silent RLS dump corruption:** Mitigated by `backup-hosted-lite.sh` running `pg_dump` as `zenvora_migrator`, never `zenvora_app`.
- **Secret exposure in `ps` / `/proc/<pid>/cmdline`:** Mitigated by `valkey.conf` (`0600`), `EnvironmentFile=/etc/zenvora/agent.env` (`0600`), and `--token-out` (`0600`).
- **Human review gate:** All `[HUMAN REVIEW]` items in `gateway/cmd/pki`, `storage/cmd/migrate`, `compose.hosted-lite.yml`, and `real-server-validation-register.md` remain deferred until signed off by a human reviewer.

## Assumptions Log

| # | Claim | Section | Risk if Wrong |
|---|---|---|---|
| A1 | `valkey:9.2.1-alpine` entrypoint runs as or drops privileges to non-root user and can read a `0600` bind-mounted `valkey.conf` owned by `root` | Pitfall 3 | `valkey` container fails to start on Linux VM; fix by `chown`ing `valkey.conf` to container UID (`999`) or mode `0644` inside `0700` host dir. |
| A2 | `gateway` container UID `10001` needs `chown 10001` (or group read) on `/etc/zenvora/pki/gateway.key` | Pitfall 3 | `gateway` fails startup with `permission denied`; caught immediately on Stage 1 Linux VM start. |
| A3 | `scripts/verify-api-e2e.ps1` timed out at `180s` (`S8`) solely because of runtime duration rather than a hang | Gate 0 | If hung on a bug/port conflict, re-running with a longer timeout will still stall and require targeted diagnosis. |

## Open Questions

1. **Target Linux VM (OQ-1):** OS distro, CPU/RAM (`>= 4 GiB`), container runtime (`podman` vs `docker`), and DNS FQDN/IP for Stage 1.
2. **Browser TLS on `:443` (OQ-2):** Public ACME HTTP-01 (needs `:80:80` port mapping + firewall rule) vs private/enterprise CA cert mounted into Caddy (needs `tls` directive in Caddyfile/override).
3. **Stage 2b switch access (OQ-3):** Exact device model, Fabric OS version (for `brocade-fos-rest`), SNMP version/auth (`v2c`, `v3 SHA1/AES`, or `v3 SHA256/AES`), and whether scalar OIDs suffice vs Tier 2 `CollectBulk` wiring.
4. **Human security reviewer (OQ-4):** Owner for signing off `HOSTED_LITE_BLOCKER` items (`#1`, `#2a`, `#3a`, `#3b`, `#4`, `#6`, and Phase 55's 6 items covering `T-55-01..10`).

## Sources

### Primary (HIGH confidence — read directly this session)
- `.planning/phases/58-hosted-deployment-pilot-readiness/58-CONTEXT.md`
- `docs/designs/phase-58-hosted-deployment-pilot-readiness.md`
- `docs/validation/phase-58-blocker-remediation-report.md`
- `docs/validation/real-server-validation-register.md`
- `docs/validation/gsd-progress-status-2026-12-24.md`
- `docs/implementation/phase-49/end-to-end-test-report.md`
- `docs/implementation/phase-49/site-collector-design-and-operations.md`
- `docs/implementation/phase-49/upgrade-and-rollback-guide.md`
- `.planning/phases/55-site-collector-wan-edge-fenced-ha/55-VERIFICATION.md`
- `.planning/STATE.md`
- `gateway/cmd/pki/main.go`, `gateway/cmd/pki/README.md`, `gateway/go.mod`, `gateway/cmd/gateway/main.go`
- `storage/cmd/migrate/main.go`, `storage/cmd/migrate/README.md`, `storage/go.mod`, `storage/postgres/migrations/00001_init_core.sql`, `storage/postgres/migrations/00028_grant_goose_db_version_select.sql`
- `deploy/agent/zenvora-agent.service`, `agent/crates/agent-core/src/lib.rs`, `agent/crates/agent-core/src/main.rs`
- `deploy/compose/compose.hosted-lite.yml`, `deploy/compose/.env.hosted.example`, `deploy/compose/reverse-proxy/Caddyfile`, `deploy/compose/postgres/01-init-roles.sh`, `deploy/compose/clickhouse/backups.xml`
- `deploy/containers/Containerfile.{gateway,migrate}`
- `scripts/{backup-hosted-lite.sh,restore-hosted-lite.sh,build-site-collector.sh,check-agent-footprint.ps1,verify-vertical-slice.ps1,verify-api-e2e.ps1}`
- `deploy/storage-collector/zenvora-site-collector.service`
- `api/app/{telemetry_presets.py,auth.py}`, `api/requirements.txt`, `api/requirements-dev.txt`
- `collectors/internal/snmp/{collector.go,bulk.go}`
- `ui/packages/shell/src/layout/LoginPage.tsx`
- `tests/contracts/test_phase48_conformance.py`

## Metadata

**Confidence breakdown:**
- Standard stack & existing code paths: HIGH (all files read directly)
- Architecture & blockers (`B-1..B-5`): HIGH (remediation report + files verified)
- Pitfalls (especially 12 `migrate seed` callers, `--entrypoint /usr/local/bin/pki`, `uid 10001` key perms, 28 PG migrations): HIGH
- Live Linux VM / pilot hardware behavior: LOW / DEFERRED (`DEFERRED_TO_REAL_SERVER_VALIDATION`)

**Research date:** 2026-12-24
**Valid until:** 2027-01-23 (or until baseline commit / `compose.hosted-lite.yml` changes)
