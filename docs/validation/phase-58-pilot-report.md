# Phase 58 Pilot Readiness & Validation Report

* **Date:** 2026-12-24
* **Baseline Commit:** `06ef7ba` (`06ef7bab6c5b0ba1b784afdbec28da7e9c2578c0`, `main`)
* **Execution Environment:** Windows 11 workstation (Podman `6.2.0` / WSL2, Python `3.11.9` in `api\.venv`, Go `1.26`, Rust `1.94.0`). **No live Linux VM, browser TLS certificate source, physical SNMP/Brocade switch, or human security reviewer was available during this session.**
* **Companion Reports:**
  * [phase-58-blocker-remediation-report.md](phase-58-blocker-remediation-report.md) (`B-1`–`B-5`)
  * [real-server-validation-register.md](real-server-validation-register.md) (Gate 0 & `[HUMAN REVIEW]` register)
  * [phase-58-hosted-deployment-pilot-readiness.md](../designs/phase-58-hosted-deployment-pilot-readiness.md) (architecture & truth table)
  * [hosted-lite-deployment-guide.md](../operations/hosted-lite-deployment-guide.md) (operations runbook)

---

## Verdicts & Truth-Table Rollup

* **Stage 1 Verdict:** `DEFERRED_TO_REAL_SERVER_VALIDATION` — Local packaging, surgical pre-deployment fixes (`B-1`–`B-5`, `58-02`, `58-03`, `58-04`), unit tests, and local Podman config/build/backup-primitive checks passed. Live Linux VM deployment (`ss -tlnp`, external `/readyz` block, `zenvora_app` RLS query, restart persistence, and live `backup-hosted-lite.sh` → `restore-hosted-lite.sh` drill with mTLS reconnect) and human security review (`OQ-4`) remain unexecuted.
* **Stage 2 Verdict:** `DEFERRED_TO_REAL_SERVER_VALIDATION` — Stage 2a (real Linux host `zenvora-agent` outbound mTLS + outage buffer/replay), Stage 2b (real SNMP/Brocade switch `zenvora-site-collector` Tier 0/1/2 check + `sitebuf` replay), and Stage 2c (operator HTTPS UI login, SSE `<= 2s`, alert fire/clear cycle) remain unexecuted pending provisioned pilot hardware and Stage 1 `HOSTED_READY`.
* **Final Phase 58 Status:** `DEFERRED_TO_REAL_SERVER_VALIDATION`

### Exact Truth Table Mapping

Per [phase-58-hosted-deployment-pilot-readiness.md](../designs/phase-58-hosted-deployment-pilot-readiness.md) (`## 6. Final Outcome Reporting`):

| Stage 1 Verdict | Stage 2 Verdict | Final Phase 58 Status | Active Row |
|---|---|---|---|
| `BLOCKED` | Any | `BLOCKED` | — |
| `DEFERRED_TO_REAL_SERVER_VALIDATION` | Any | `DEFERRED_TO_REAL_SERVER_VALIDATION` | **Current (`DEFERRED_TO_REAL_SERVER_VALIDATION` + `DEFERRED_TO_REAL_SERVER_VALIDATION`)** |
| `HOSTED_READY` | `BLOCKED` | `HOSTED_READY` | — |
| `HOSTED_READY` | `DEFERRED_TO_REAL_SERVER_VALIDATION` | `HOSTED_READY` | — |
| `HOSTED_READY` | `PILOT_VALIDATED` | `PILOT_VALIDATED` | — |

### Resource Footprint Observed

* **Hosted Linux VM (CPU / RAM / disk):** `not measured (no live host)`
* **Pilot Linux Host `zenvora-agent` live RSS:** `not measured (no live host)` *(local Windows release build & idle check only: `2.82 MB <= 7.00 MB` binary, `7.98 MB <= 10.00 MB` idle RSS in `58-02`, `7.97 MB` in `S1`)*
* **Stage 2b SNMP / Brocade Tier Finding:** `DEFERRED_TO_REAL_SERVER_VALIDATION` — Tier 0 (`brocade-fos-rest`), Tier 1 (scalar SNMP OIDs in `collectors/internal/snmp/collector.go`), and conditional Tier 2 (`collectors/internal/snmp/bulk.go` / SNMPv3 `SHA1`) were not executed against live hardware. No speculative Tier 2 code change was made.

---

## Gate 0 Summary (`58-01`)

| Check | Command | Exit | Duration | Verdict | Exact Outcome | Evidence Label |
|---|---|---|---|---|---|---|
| **`S1`** | `powershell -NoProfile -ExecutionPolicy Bypass -File scripts\verify-vertical-slice.ps1` | `0` | `117168 ms` | **`PASS`** | Podman `standard` healthy; PG `28`, CH `4`; CH `metrics_samples=966`; spoofed `X-Tenant-ID` → `401`; `/query` `9` points; `/workspace-status` `profile=standard`; `/api/v1/ingest/json` idempotency replay `202/202`; SSE `: connected \| event: sample`; agent footprint `2.82 MB <= 7.00 MB` binary / `7.97 MB <= 10.00 MB` idle RSS; UI build `1440` modules in `13.97s`. | `LOCAL_INTEGRATION_TESTED` |
| **`S6`** | `api\.venv\Scripts\python.exe -m pytest tests\contracts\test_phase48_conformance.py -q` | N/A *(not run)* | N/A | **`EXCEPTION_PENDING_PACKAGE_APPROVAL`** | `jsonschema` is not installed in `api/.venv` (`jsonschema= False yaml= True`). Pinned in `api/requirements-dev.txt:4` (`jsonschema>=4.23.0`); not installed per `AGENTS.md` rule requiring explicit user approval before `pip install`. | `DEFERRED_TO_REAL_SERVER_VALIDATION` *(pending local package approval)* |
| **`S8`** | `powershell -NoProfile -ExecutionPolicy Bypass -File scripts\verify-api-e2e.ps1` | `1` | `124477 ms` | **`FAIL`** | Did **not** hang/timeout at 180s. Pytest: **`95 passed, 2 warnings in 36.91s`**. Newman: `67` requests (`0` failed requests), `264` assertions (`1` failed assertion): `AssertionError: Response time is below 500ms (expected 661 to be below 500)` in `"03 Hosts / Agents / Fleet / List Hosts (Tenant A)"` (avg `83ms`, min `1ms`, max `661ms`). | `LOCAL_INTEGRATION_TESTED` *(with 1 latency assertion failure)* |

---

## Evidence Matrix (8-Label Taxonomy)

Allowed taxonomy labels: `UNIT_TESTED`, `CONTRACT_TESTED`, `LOCAL_INTEGRATION_TESTED`, `SIMULATED`, `LOAD_TESTED`, `SECURITY_REVIEWED`, `LIVE_SYSTEM_TESTED`, `DEFERRED_TO_REAL_SERVER_VALIDATION`.

### Executed Checks (`B-1`–`B-5` & Plans `58-01`–`58-04`)

| Source | Area / Check | Exact Command | Result | Evidence Label |
|---|---|---|---|---|
| `B-1`, `B-2`, `58-04` | Valkey RESP2 `AUTH`, `/readyz`, SSE relay auth, workspace regression | `api\.venv\Scripts\python.exe -m pytest -v api\tests\test_health_probe_valkey.py api\tests\test_gateway_sse_relay.py api\tests\test_workspace_status_u15.py` | `37 passed, 2 warnings in 8.41s` (`B-1`/`B-2`); `37 passed, 2 warnings in 9.09s` (`58-04`, exit `0`) | `UNIT_TESTED` |
| `B-1` | Python lint on modified API/test files | `api\.venv\Scripts\ruff.exe check api\app\config.py api\app\main.py api\app\services\health_probe.py api\tests\test_health_probe_valkey.py api\tests\test_gateway_sse_relay.py` | `All checks passed!` | `UNIT_TESTED` |
| `B-2`, `58-04` | Gateway `live.Hub` tests | `go -C gateway test -count=1 ./internal/live/...` | `ok github.com/abhimanyu840/Zenvora/gateway/internal/live 2.550s` (`B-2`); `2.472s` (`58-04`, exit `0`) | `UNIT_TESTED` |
| `B-2`, `58-04` | Hosted Lite Compose fail-closed negative check | `podman compose -f deploy/compose/compose.hosted-lite.yml config` | `NEG_EXIT=1` (fails closed when required vars unset) | `LOCAL_INTEGRATION_TESTED` |
| `B-2`, `58-04` | Hosted Lite Compose positive render & port boundary | `podman compose -f deploy/compose/compose.hosted-lite.yml --env-file <temp-env> config` | `POS_EXIT=0`; only `published: "9443"` and `published: "443"` | `LOCAL_INTEGRATION_TESTED` |
| `B-2`, `B-3` | Caddyfile validation inside built UI image | `podman run --rm localhost/zenvora/ui:b3-check caddy validate --config /etc/caddy/Caddyfile` | `Valid configuration`, `UI_VALIDATE_EXIT=0` | `LOCAL_INTEGRATION_TESTED` |
| `B-3` | Multi-stage Containerfiles (`migrate`, `gateway`, `api`, `ui`) | `podman build -t zenvora/{migrate,gateway,api,ui}:b3-check -f deploy/containers/Containerfile.<svc> .` | All 4 exited `0`; `api` image verified `IMPORTS_OK`, `HAS_PYTEST=False`, `HAS_RUFF=False` | `LOCAL_INTEGRATION_TESTED` |
| `B-4` | Postgres RLS negative check (`zenvora_app` dump trap) | `podman exec compose-postgres-1 sh -c 'PGPASSWORD=dev_app_pw pg_dump -U zenvora_app -d zenvora --data-only -t tenants'` | `APP_DUMP_EXIT=1`: `ERROR: query would be affected by row-level security policy for table "tenants"` | `LOCAL_INTEGRATION_TESTED` |
| `B-4` | Postgres positive dump/restore (`zenvora_migrator`) | `pg_dump -U zenvora_migrator` → scratch DB `zenvora_b4_restore_test` | `ORIG_TABLES=89 RESTORED_TABLES=89 RESTORED_TENANTS=7` | `LOCAL_INTEGRATION_TESTED` |
| `B-4` | ClickHouse `BACKUP DATABASE` / `RESTORE DATABASE` (`backups.xml`) | Scratch `clickhouse-server:26.8.55-alpine` with `backups.xml` | `BACKUP_CREATED` → `DROP` → `RESTORED`; `CH_PRE_TABLES=4 CH_POST_TABLES=4 PRE_SERIES=1 POST_SERIES=1 PRE_SAMPLES=1 POST_SAMPLES=1` | `LOCAL_INTEGRATION_TESTED` |
| `B-5` | `Risks & Mitigations` register & config hygiene | `compose.hosted-lite.yml` (`CLICKHOUSE_USER=zenvora`, mounted `valkey.conf`, log rotation `max-size: 20m` / `max-file: 3`) + design doc review | Verified locally; human security review still deferred | `LOCAL_INTEGRATION_TESTED` |
| `58-02` | Hosted PKI CLI (`--mode init\|gateway\|client\|all`) & vet | `go -C gateway test -v -count=1 ./cmd/pki/...; go -C gateway vet ./cmd/pki/...` | Exit `0`, 5/5 tests PASS (`1.837s`); POSIX `0600`/`0644` mode checks skipped on Windows | `UNIT_TESTED` |
| `58-02` | Rust `agent-core` unit tests (`:9443` default) | `cargo test --manifest-path agent\Cargo.toml -p agent-core` | Exit `0`, `13 passed; 0 failed` (`4.17s`) | `UNIT_TESTED` |
| `58-02` | Rust agent binary & idle RSS footprint check | `powershell -NoProfile -ExecutionPolicy Bypass -File scripts\check-agent-footprint.ps1` | Exit `0`: binary `2.82 MB <= 7.00 MB`, idle RSS `7.98 MB <= 10.00 MB`, private `1.41 MB` | `LOCAL_INTEGRATION_TESTED` |
| `58-03` | Fail-closed `migrate seed` & `bootstrap-hosted` CLI | `go -C storage test -v -count=1 ./cmd/migrate/...; go -C storage vet ./cmd/migrate/...` | Exit `0`, `0.251s`, `GO_OK`; POSIX `0600` mode check skipped on Windows | `UNIT_TESTED` |
| `58-03` | Caller guard audit (13 executable `migrate seed` lines across 12 files) | `git grep -n "go run ./cmd/migrate seed" -- .github scripts` | `CALLERS_OK count=13` (zero unguarded callers) | `CONTRACT_TESTED` |
| `58-03` | Shell syntax check (`.sh` verify scripts) | `C:\Program Files\Git\bin\bash.exe -n <5 scripts>` | `GIT_BASH_SYNTAX_OK` *(note: WSL `sh -n` exited 2 on pre-existing CRLF in `scripts/verify-api-e2e.sh:18`)* | `UNIT_TESTED` |
| `58-04` | `scripts/bootstrap-hosted-lite.sh` LF, invariants & POSIX syntax | `wsl sh -n scripts/bootstrap-hosted-lite.sh` + invariant checks | `LF_OK`, `BOOTSTRAP_INV_OK`, `SH_SYNTAX_OK` (exit `0`), `GUIDE_INV_OK` | `UNIT_TESTED` |

### Unexecuted Stage 1 & Stage 2 Checks (Honesty Guarantee)

| Stage | Check | Status | Evidence Label | Reason |
|---|---|---|---|---|
| **Stage 1** | `scripts/bootstrap-hosted-lite.sh` on real Linux VM (`valkey.conf` container permissions, all services healthy) | Not run | `DEFERRED_TO_REAL_SERVER_VALIDATION` | No Linux VM provisioned (`OQ-1`) |
| **Stage 1** | `ss -tlnp` firewall boundary (`:443`/`:9443`, optional `:80` only) | Not run | `DEFERRED_TO_REAL_SERVER_VALIDATION` | No Linux VM provisioned (`OQ-1`) |
| **Stage 1** | Internal `http://127.0.0.1:8000/readyz` `200 {"status": "ready"}` + external `https://<fqdn>/readyz` blocked | Not run | `DEFERRED_TO_REAL_SERVER_VALIDATION` | No Linux VM / TLS cert source (`OQ-1`, `OQ-2`) |
| **Stage 1** | Live `zenvora_app` `\du` (no `SUPERUSER`/`BYPASSRLS`) + negative cross-tenant RLS query returning `0` rows | Not run | `DEFERRED_TO_REAL_SERVER_VALIDATION` | No Linux VM provisioned (`OQ-1`) |
| **Stage 1** | `compose down && compose up -d` restart persistence check | Not run | `DEFERRED_TO_REAL_SERVER_VALIDATION` | No Linux VM provisioned (`OQ-1`) |
| **Stage 1** | Live `scripts/backup-hosted-lite.sh` → clean restore `scripts/restore-hosted-lite.sh` + live mTLS reconnect | Not run | `DEFERRED_TO_REAL_SERVER_VALIDATION` | No Linux VM provisioned (`OQ-1`) |
| **Stage 1** | Human security sign-off (`OQ-4`) on `HOSTED_LITE_BLOCKER` items | Not run | `DEFERRED_TO_REAL_SERVER_VALIDATION` | No human reviewer assigned (`OQ-4`) |
| **Stage 2a** | Real Linux host `zenvora-agent` mTLS `:9443`, expired/wrong-CA rejection, live metrics, outage buffer & replay | Not run | `DEFERRED_TO_REAL_SERVER_VALIDATION` | Stage 1 not `HOSTED_READY`; no pilot Linux host |
| **Stage 2b** | Real SNMP/Brocade switch `zenvora-site-collector` (Tier 0/1/2), `sitebuf` WAN disconnect & gzip replay | Not run | `DEFERRED_TO_REAL_SERVER_VALIDATION` | Stage 1 not `HOSTED_READY`; no pilot switch (`OQ-3`) |
| **Stage 2c** | Operator HTTPS login (`/login` → **Advanced** → **API Bearer Token**), SSE `<= 2s`, alert fire & clear | Not run | `DEFERRED_TO_REAL_SERVER_VALIDATION` | Stage 1 not `HOSTED_READY`; no live pilot host |

Zero items in this report are falsely labeled `LIVE_SYSTEM_TESTED` or `SECURITY_REVIEWED`.

---

## Explicitly Deferred Items & Follow-Up Notes

1. **Open Questions (`OQ-1`–`OQ-4`):**
   * `OQ-1`: Target Linux VM (`>= 4 GiB` RAM, distro, runtime, FQDN/IP) — `DEFERRED_TO_REAL_SERVER_VALIDATION`.
   * `OQ-2`: Browser TLS certificate source on `:443` (public ACME vs private CA `tls` mount) — `DEFERRED_TO_REAL_SERVER_VALIDATION`.
   * `OQ-3`: Stage 2b switch access & SNMP capabilities (model, Fabric OS, SNMPv2c/v3) — `DEFERRED_TO_REAL_SERVER_VALIDATION`.
   * `OQ-4`: Named human security reviewer for `HOSTED_LITE_BLOCKER` sign-offs — `DEFERRED_TO_REAL_SERVER_VALIDATION`.
2. **`HOSTED_LITE_BLOCKER` `[HUMAN REVIEW]` items (all preserved `DEFERRED_TO_REAL_SERVER_VALIDATION` in [real-server-validation-register.md](real-server-validation-register.md)):**
   * Register rows `#1` (`G0-1..G0-7`), `#2a` (single-node `live.Hub` + bearer auth), `#3a` (`ADR-001`), `#3b` (`ADR-002`, incl. `gateway/cmd/pki/main.go`), `#4` (`00017` `zenvora_app` RLS grants), `#6` (Phase 54 topology RLS & DLQ perms), `10a` (Phase 55 `T-55-01, T-55-02, T-55-03, T-55-06, T-55-08, T-55-09, T-55-10`), `10c` (`zenvora-site-collector.service` systemd validation), `10f` (`sitebuf` live WAN outage soak), plus `storage/cmd/migrate/main.go` (`58-03`).
3. **Standard-profile deferred defect:** `FlowsColdArchiver` unsigned S3 `PUT` defect remains out of scope for Hosted Lite and must be fixed before certifying Standard profile (Kafka + SeaweedFS).
4. **POSIX file-permission assertions skipped on Windows:** Re-run `go -C gateway test -v -count=1 ./cmd/pki/...` and `go -C storage test -v -count=1 ./cmd/migrate/...` on Linux/CI to execute the `0600`/`0644` mode assertions.
5. **Minor doc/packaging alignment notes (non-blocking for Hosted Lite):**
   * `gateway/cmd/pki/README.md` still documents the pre-`58-02` flag list (not modified in `58-02`).
   * `deploy/airgap/build-bundle.sh` still assumes per-subdir Dockerfiles rather than `deploy/containers/Containerfile.*` repo-root contexts.
   * `scripts/export-release.ps1:240` README template still references `.\bin\zenvora-migrate.exe seed` without `ZENVORA_ENV=dev` / `--allow-dev-seed`.
   * `npm ci` in `Containerfile.ui` reported `2 high severity vulnerabilities` in the existing lockfile (no packages modified).

---

## Operator Live Verification Checklist (Run Once Hardware Is Provisioned)

Copy-paste these commands on the provisioned Linux VM and pilot hosts, record redacted outputs, and update the verdicts above only after real evidence and `OQ-4` sign-off exist.

### Stage 1 — Hosted Linux VM (`HOSTED_READY`)

```sh
# 1. Apply OQ-2 TLS choice (ACME :80:80 override vs private CA mount), then bootstrap
sudo sh scripts/bootstrap-hosted-lite.sh \
  --tenant-name "<tenant-name>" \
  --tenant-slug "<tenant-slug>" \
  --public-host "<hosted-fqdn>"
podman compose -f deploy/compose/compose.hosted-lite.yml --env-file /etc/zenvora/.env.hosted ps

# 2. Verify firewall / listening sockets (only :443, :9443; :80 only if HTTP-01 ACME)
ss -tlnp

# 3. Verify internal /readyz = 200 {"status":"ready"} and external /readyz is NOT exposed
podman compose -f deploy/compose/compose.hosted-lite.yml --env-file /etc/zenvora/.env.hosted exec api \
  python -c "import urllib.request; print(urllib.request.urlopen('http://127.0.0.1:8000/readyz').read().decode())"
curl -sk -i https://<hosted-fqdn>/readyz | head -n 20

# 4. Verify non-superuser zenvora_app role & negative cross-tenant RLS query returns 0 rows
podman compose -f deploy/compose/compose.hosted-lite.yml --env-file /etc/zenvora/.env.hosted exec postgres \
  psql -U zenvora_migrator -d zenvora -c "\du zenvora_app"
podman compose -f deploy/compose/compose.hosted-lite.yml --env-file /etc/zenvora/.env.hosted exec postgres \
  psql -U zenvora_app -d zenvora -c "SET app.current_tenant_id = '00000000-0000-0000-0000-000000000099'; SELECT count(*) FROM hosts;"

# 5. Restart persistence check
podman compose -f deploy/compose/compose.hosted-lite.yml --env-file /etc/zenvora/.env.hosted down
podman compose -f deploy/compose/compose.hosted-lite.yml --env-file /etc/zenvora/.env.hosted up -d

# 6. Full backup -> clean restore drill + checksum verification
sudo sh scripts/backup-hosted-lite.sh
# (restore onto clean volume set or scratch instance, verify row/table counts match & client mTLS succeeds)
sudo sh scripts/restore-hosted-lite.sh <backup-dir>
```

### Stage 2a — Real Linux Host (`zenvora-agent`)

```sh
# On hosted VM: issue distinct SPIFFE client certificate
podman run --rm --user 0:0 --entrypoint /usr/local/bin/pki -v /etc/zenvora/pki:/pki:Z zenvora/gateway:0.1.0 \
  --mode client --ca-dir /pki --out-dir /pki/clients \
  --client-name <pilot-host> --tenant-id <tenant-uuid> --host-id <pilot-host-id>

# On pilot Linux host: install binary, ca.crt, client cert/key (0600, chown zenvora-agent:zenvora-agent),
# /etc/zenvora/agent.env (from deploy/agent/agent.env.example, mode 0600), and zenvora-agent.service.
sudo systemctl enable --now zenvora-agent
sudo systemctl status zenvora-agent --no-pager
ps -o pid,rss,vsz,comm -C zenvora-agent   # Confirm RSS <= 10240 KiB (10 MiB)

# Negative test: confirm expired or wrong-CA cert is rejected by gateway:9443
# Outage test: block outbound tcp/9443 temporarily, verify SQLite agent-buffer grows, unblock & verify replay
```

### Stage 2b — Real SNMP / Brocade Target (`zenvora-site-collector`)

```sh
# Build collector artifacts & SHA256SUMS
bash scripts/build-site-collector.sh

# On hosted VM: issue distinct collector cert (--host-id collector-<site-id>)
podman run --rm --user 0:0 --entrypoint /usr/local/bin/pki -v /etc/zenvora/pki:/pki:Z zenvora/gateway:0.1.0 \
  --mode client --ca-dir /pki --out-dir /pki/clients \
  --client-name collector-<site-id> --tenant-id <tenant-uuid> --host-id collector-<site-id>

# On collector host: install deploy/storage-collector/zenvora-site-collector.service
sudo systemctl enable --now zenvora-site-collector
sudo systemctl status zenvora-site-collector --no-pager
curl -sf http://127.0.0.1:<health-port>/readyz

# Two-tier device check:
# Tier 0: test brocade-fos-rest preset first if Brocade FOS 8.2+ REST is enabled (api/app/telemetry_presets.py:183-204)
# Tier 1: test scalar SNMP OIDs via collectors/internal/snmp/collector.go
# Tier 2: ONLY if live switch requires indexed FC port tables or SNMPv3 SHA1, document gap for bulk.go/USM patch
# WAN test: interrupt outbound :9443, confirm sitebuf (ZSB1) buffers on disk, restore & verify gzip replay
```

### Stage 2c — Operator HTTPS UI Workflow

1. Open `https://<hosted-fqdn>/login`, expand **Advanced**, and paste the pilot **API Bearer Token** from `/etc/zenvora/secrets/pilot-admin-token`.
2. Confirm zero browser console mixed-content or CORS errors.
3. Confirm `/api/v1/metrics/stream` SSE live updates render within `<= 2s` of gateway emit.
4. Trigger one controlled threshold alert and verify both **firing** and **cleared** transitions appear in the UI.
