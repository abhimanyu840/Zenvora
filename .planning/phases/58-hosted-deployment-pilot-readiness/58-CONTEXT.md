# Phase 58: Hosted Deployment & Real-Server Pilot Readiness - Context

**Gathered:** 2026-12-24
**Status:** Ready for planning
**Source:** PRD Express Path (`docs/designs/phase-58-hosted-deployment-pilot-readiness.md`, EGM-reviewed with `## EGM Review Changelog` and `B-1..B-5` remediated)

<domain>
## Phase Boundary

Close the gap between a locally validated Windows Podman/WSL2 developer stack and a reproducibly deployed, operationally usable single-VM Linux Hosted Lite Zenvora instance connected outbound-only to real pilot infrastructure. Phase 58 runs in three sequential gates:
1. **Pre-Entry Gate 0 (`P58-G0`):** Close Phase 57 Stage 1 verification failures (`S1`, `S6`, `S8` — hard prerequisite, not absorbed into Phase 58 implementation), record baseline commit/working tree, reconcile `.planning/STATE.md` (currently `e4cd2d8`), confirm target Linux VM availability, and merge/classify Phase 55's 6 `[HUMAN REVIEW]` items (`T-55-01..10`) plus register item `#2a`/`#2b` in `docs/validation/real-server-validation-register.md`.
2. **Stage 1 — Hosted Deployment Readiness (`P58-S1` -> `HOSTED_READY`):** Complete remaining Stage 1 code fixes (`gateway/cmd/pki`, `storage/cmd/migrate`, `deploy/agent/zenvora-agent.service`, `agent/crates/agent-core`), `scripts/bootstrap-hosted-lite.sh`, `docs/operations/hosted-lite-deployment-guide.md`, and live Linux VM verification (sockets, internal `/readyz`, non-superuser `zenvora_app` RLS, restart persistence, `backup-hosted-lite.sh` -> `restore-hosted-lite.sh` drill with live mTLS reconnect).
3. **Stage 2 — Real-Server Pilot Validation (`P58-S2` -> `PILOT_VALIDATED`):** Connect one real Linux host (`zenvora-agent`, outbound mTLS `:9443`) and one real SNMP/Brocade target (`zenvora-site-collector`, outbound mTLS `:9443` + gzip; checking `brocade-fos-rest` and scalar SNMP before conditional Tier 2 `bulk.go` / USM patch), verify WAN disconnect/replay, and verify operator UI HTTPS login + SSE live updates + controlled alert cycle.

**Already remediated & locally verified prior to planning (`B-1..B-5`):**
See `docs/validation/phase-58-blocker-remediation-report.md` (`UNIT_TESTED` / `LOCAL_INTEGRATION_TESTED`). Do not re-implement completed blockers; only verify/build on top of them.

</domain>

<decisions>
## Implementation Decisions

### Gate 0 — Pre-Entry Prerequisite (`P58-G0`)
- **D-58-01:** Phase 57 Stage 1 (`S1` clean `verify-vertical-slice.ps1`, `S6` `jsonschema` in `api/.venv` + `test_phase48_conformance.py`, `S8` clean `verify-api-e2e.ps1`) is a hard entry prerequisite — never silently absorbed into Phase 58 implementation.
- **D-58-02:** Merge Phase 55's 6 `[HUMAN REVIEW]` items from `55-VERIFICATION.md` (covering `T-55-01..10`) into `docs/validation/real-server-validation-register.md`, split item `#2` into `#2a` (`HOSTED_LITE_BLOCKER`: single-node `live.Hub` + bearer auth) and `#2b` (`DEFERRED_NON_BLOCKER`: multi-pod Valkey relay / 500+ SSE / OTLP trace path), add `Phase 58 Lite Classification` column, and record Gate 0 status + baseline commit.
- **D-58-03:** Reconcile `.planning/STATE.md` baseline commit from `e4cd2d8` to current `HEAD` (`06ef7ba` or later) and verify whether a genuine Linux VM (`>= 4 GiB` RAM, Podman/Docker Compose) and pilot hardware exist. If unavailable, complete local prep only and report live stages as `BLOCKED` or `DEFERRED_TO_REAL_SERVER_VALIDATION`.

### Hosted Target, Profile & Security Bar (`P58-S1`)
- **D-58-04:** Single Linux VM using Podman/Docker Compose **Lite** profile (`deploy/compose/compose.hosted-lite.yml`). Leave `deploy/compose/compose.yml` untouched for local Windows dev.
- **D-58-05:** Dual-plane network boundaries: Caddy reverse proxy terminates HTTPS on `:443` (`/*` -> `/srv/ui`, `/api/*` -> `api:8000`, `flush_interval -1` on `/api/v1/metrics/stream`, `/readyz` internal-only); `:80` opened ONLY for HTTP-01 ACME; raw mTLS terminates on `gateway:9443`. Zero host port bindings on `postgres`, `clickhouse`, `valkey`, `api:8000`, and `gateway:8081`.
- **D-58-06:** Zero dev credentials or checked-in `deploy/certs/` keys in hosted environments. Fresh per-deployment CA, separate gateway/agent/collector certs, `0600` secret files in `0700` dirs, fail-closed `${VAR:?required}`, non-`default` `CLICKHOUSE_USER=zenvora`, container log limits (`max-size: 20m`, `max-file: 3`), and non-superuser `zenvora_app` RLS verified live.
- **D-58-07:** Valkey in Hosted Lite is **kept as currently implemented** in `compose.hosted-lite.yml` (`0600` mounted `valkey.conf`, RESP2 `AUTH`, `REDISCLI_AUTH` healthcheck, `check_valkey_sync()`). *(Note: EGM escalated `M-1` for optional removal; until the author explicitly flips it, retain parity as implemented.)*

### Remaining Stage 1 Surgical Code Fixes (`P58-S1`)
- **D-58-08 (`gateway/cmd/pki/main.go` — `[HUMAN REVIEW]`):** Add `--mode all|init|gateway|client` (default `all` legacy), `--ca-dir` (defaults to `--out-dir`), `--days` (defaults: `365d` CA / `90d` leaf), `--dns-names`, `--ip-addrs`, `--client-name`, `--tenant-id`, `--host-id` (Site Collector convention `collector-<site-id>`). Refuse to overwrite existing `ca.key` unless `--force`; write private keys `0600`. Add `gateway/cmd/pki/main_test.go`.
- **D-58-09 (`storage/cmd/migrate/main.go` — `[HUMAN REVIEW]`):** Make `seed` fail-closed (refuse unless `ZENVORA_ENV` is explicitly `dev` or `local`, or explicit dev override flag). Add idempotent `bootstrap-hosted` (`--tenant-name`, `--tenant-slug`, `--token-out` `0600`), reading non-default `ZENVORA_APP_DB_PASSWORD` (reject empty / `dev_app_pw`), safe SQL literal quoting (reject control chars) for `ALTER ROLE`, upserting tenant & admin role (`["*"]`), populating `token_prefix`, storing SHA-256 hash in `api_tokens`, writing plaintext token once to `--token-out` (`0600`). Never log password or token. Add `storage/cmd/migrate/bootstrap_test.go`.
- **D-58-10 (`deploy/agent/zenvora-agent.service` & `agent/crates/agent-core/src/lib.rs`):** Remove ignored `--config /etc/zenvora/agent.yaml`; use plain `ExecStart=/usr/bin/zenvora-agent` with required `EnvironmentFile=/etc/zenvora/agent.env` (`0600`, no `-` prefix) reading native `ZENVORA_*` env vars (`lib.rs:92-102`). Ship `deploy/agent/agent.env.example` documenting `ZENVORA_DOMAIN_NAME` (TLS SNI verification name). Change default `gateway_addr` at `lib.rs:92` from `https://127.0.0.1:4317` to `https://127.0.0.1:9443`.
- **D-58-11 (`scripts/bootstrap-hosted-lite.sh`):** Idempotently create `/etc/zenvora/secrets/` (`0700`) and `/etc/zenvora/pki/` (`0700`), generate random secrets & `0600` `valkey.conf` + `.env.hosted`, invoke `pki` via container image (`podman/docker run --rm ... zenvora/gateway:0.1.0 pki --mode ...`), start backing stores (`01-init-roles.sh` pre-creates `zenvora_app`), run `migrate up` + `migrate bootstrap-hosted`, bring up stack, and verify internal `http://127.0.0.1:8000/readyz` returns `{"status": "ready"}`.

### Backup, Recovery & Operational Runbooks (`P58-S1`)
- **D-58-12:** Backup scope covers all three together: (1) Postgres `pg_dump -U zenvora_migrator -Fc` (never `zenvora_app`), (2) ClickHouse full `BACKUP DATABASE zenvora` via `deploy/compose/clickhouse/backups.xml`, (3) `0600` archive of `/etc/zenvora/pki/` and `/etc/zenvora/secrets/` with `SHA256SUMS`. Rollback across **all** upgrades is snapshot-based, never `goose down`.
- **D-58-13:** Create `docs/operations/hosted-lite-deployment-guide.md` scoped strictly to Hosted Lite (VM sizing, conditional firewall rules, bootstrap, `scp` + `0600` binary/cert delivery, secret rotation, snapshot upgrade/rollback, backup/restore, troubleshooting, Standard-profile deferred `FlowsColdArchiver` defect), linking existing Phase 49 upgrade/rollback and Site Collector runbooks rather than duplicating them.

### Outbound-First Real-Server Pilot & Honest Verdict (`P58-S2`)
- **D-58-14:** Stage 2a connects 1 real Linux host via `zenvora-agent` strictly outbound over mTLS `:9443`: verify negative expired/wrong-CA rejection, live metrics, SQLite `agent-buffer` outage retention within `<= 10 MiB` idle RSS cap, and replay without series duplication.
- **D-58-15:** Stage 2b reuses `scripts/build-site-collector.sh`, `deploy/storage-collector/zenvora-site-collector.service`, and `docs/implementation/phase-49/site-collector-design-and-operations.md`. Evaluate `brocade-fos-rest` (`api/app/telemetry_presets.py:183-188`) first for FOS 8.2+ switches, then Tier 1 scalar SNMP OIDs (`collectors/internal/snmp/collector.go`), and ONLY apply Tier 2 patch (wire `bulk.go` + configurable SNMPv3 USM auth/priv) if the live switch requires it.
- **D-58-16:** Stage 2c operator login documents `https://<hosted-fqdn>/login` -> **Advanced** -> **API Bearer Token** (`LoginPage.tsx`, `api/app/auth.py:100-115`), SSE live updates (`<= 2s` from emit to browser under normal connectivity), and one controlled alert fire-and-clear cycle.
- **D-58-17:** Report strictly separated Stage 1 and Stage 2 verdicts mapped via the truth table in `docs/designs/phase-58-hosted-deployment-pilot-readiness.md` to one final status (`HOSTED_READY`, `PILOT_VALIDATED`, `BLOCKED`, or `DEFERRED_TO_REAL_SERVER_VALIDATION`) and record evidence in `docs/validation/phase-58-pilot-report.md` using the 8-label taxonomy. Never promote local/simulated evidence to `LIVE_SYSTEM_TESTED`.

### the agent's Discretion
- Exact shell helper structure inside `scripts/bootstrap-hosted-lite.sh` (POSIX `sh` vs `bash`, `podman` vs `docker` auto-detection).
- Exact Go helper names in `gateway/cmd/pki/main.go` and `storage/cmd/migrate/main.go` while matching all CLI flags and invariants above.
- Whether `bootstrap-hosted` also rotates `zenvora_migrator` password or leaves migrator rotation to `POSTGRES_PASSWORD` / `ALTER ROLE` in `bootstrap-hosted-lite.sh`.
- Exact table/section layout of `docs/operations/hosted-lite-deployment-guide.md` and `docs/validation/phase-58-pilot-report.md`.
- Note on Open Questions 1–4 (Linux VM provisioning, ACME vs private CA on `:443`, pilot switch access/SNMP version, human security reviewer) and `M-1`: live execution tasks must gate on human checkpoints rather than fabricating missing infra or approvals.

</decisions>

<canonical_refs>
## Canonical References

**Downstream agents MUST read these before planning or implementing.**

### Design & Remediation Specs
- `docs/designs/phase-58-hosted-deployment-pilot-readiness.md` — Authoritative EGM-reviewed Phase 58 specification + `## EGM Review Changelog`
- `docs/validation/phase-58-blocker-remediation-report.md` — Verified `B-1..B-5` remediation report (do not re-implement completed items)
- `docs/validation/real-server-validation-register.md` — `[HUMAN REVIEW]` and deferred real-server register
- `docs/validation/gsd-progress-status-2026-12-24.md` — Phase 57 Stage 1 open failures (`S1`, `S6`, `S8`)
- `AGENTS.md` — Repo-wide hard rules (Rust footprint caps, `SEC-11`, `SEC-15`, multi-tenancy, deferred human-review gate)

### Existing Code & Packaging Artifacts
- `deploy/compose/compose.hosted-lite.yml` — Hosted Lite Compose manifest (`B-2`/`B-4`/`B-5`)
- `deploy/compose/reverse-proxy/Caddyfile` — Caddy TLS/SSE reverse proxy (`B-2`)
- `deploy/compose/.env.hosted.example` — Required env var template (`B-2`)
- `deploy/compose/postgres/01-init-roles.sh` — Pre-migration `zenvora_app` role creation (`B-4`)
- `deploy/compose/clickhouse/backups.xml` — ClickHouse local backup disk config (`B-4`)
- `deploy/containers/Containerfile.{gateway,migrate,api,ui}` — Multi-stage repo-root Containerfiles (`B-3`)
- `scripts/backup-hosted-lite.sh` & `scripts/restore-hosted-lite.sh` — Verified backup/restore scripts (`B-4`)
- `gateway/cmd/pki/main.go` — Existing dev PKI CLI to extend (`D-58-08`)
- `storage/cmd/migrate/main.go` — Existing migration/seed CLI to guard and extend (`D-58-09`)
- `storage/postgres/migrations/00001_init_core.sql` — `zenvora_app` role & `api_tokens.token_prefix` schema
- `deploy/agent/zenvora-agent.service` — Broken systemd unit to fix (`D-58-10`)
- `agent/crates/agent-core/src/lib.rs` — Native `ZENVORA_*` env vars & default `gateway_addr` line `92` (`D-58-10`)
- `scripts/build-site-collector.sh` — Existing Site Collector build script (`D-58-15`)
- `deploy/storage-collector/zenvora-site-collector.service` — Existing Site Collector systemd unit (`D-58-15`)
- `api/app/telemetry_presets.py` — Built-in `brocade-fos-rest` preset (`D-58-15`)
- `api/app/auth.py` — `PostgresTokenVerifier` backing UI bearer-token login (`D-58-16`)
- `collectors/internal/snmp/collector.go` & `collectors/internal/snmp/bulk.go` — Conditional Tier 2 SNMP (`D-58-15`)
- `docs/implementation/phase-49/upgrade-and-rollback-guide.md` — Existing Phase 49 upgrade/rollback runbook (link, do not duplicate)
- `docs/implementation/phase-49/site-collector-design-and-operations.md` — Existing Site Collector runbook (link, do not duplicate)
- `deploy/airgap/backup-restore.md` — Updated to `zenvora_migrator` (`B-4`)

</canonical_refs>

<specifics>
## Specific Ideas

- Reuse existing `api/tests/test_health_probe_valkey.py`, `api/tests/test_gateway_sse_relay.py`, and `api/tests/test_workspace_status_u15.py` in verification.
- Verify `podman compose -f deploy/compose/compose.hosted-lite.yml config` in two separate commands: negative fail-closed check (non-zero exit when vars missing) and positive render check (exit `0`, only `443` and `9443` published).
- Check `scripts/check-agent-footprint.ps1` after changing `agent/crates/agent-core/src/lib.rs` (`<= 7 MiB` release binary, `<= 10 MiB` idle RSS).
- All `[HUMAN REVIEW]` items touching `gateway/cmd/pki`, `storage/cmd/migrate`, `compose.hosted-lite.yml`, and `real-server-validation-register.md` must retain explicit `[HUMAN REVIEW]` markers and never be falsely marked approved.

</specifics>

<deferred>
## Deferred Ideas

- Kubernetes, k3s, Helm chart deployment, and multi-node HA certification.
- Standard profile certification (Kafka, SeaweedFS, and unsigned `FlowsColdArchiver` S3 `PUT` defect).
- Mandatory inbound VPN polling architecture.
- New monitoring engines, speculative `storagepacks/brocade` engine before switch access, AI feature expansion, Rust rewrites, or broad frontend redesign.
- Aligning `deploy/airgap/build-bundle.sh` build contexts with `deploy/containers/` (noted as future follow-up).
- Optional removal of Valkey from Hosted Lite (`M-1`, deferred unless author requests it).

</deferred>

---

*Phase: 58-hosted-deployment-pilot-readiness*
*Context gathered: 2026-12-24 via PRD Express Path*
