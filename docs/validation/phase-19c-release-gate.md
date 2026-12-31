# Phase 19c Release-Gate Audit & Sign-Off Package (`VER-01`, `SEC-22`)

**Created:** 2026-12-31  
**Baseline HEAD:** `aae43f4` (`main`; Phase 19c changes left uncommitted per execution constraints)  
**Migrations on Disk:** PostgreSQL **`29`** (`00001..00029`, latest `00029_dashboards_v2_schema.sql`), ClickHouse **`4`** (`00001..00004`, latest `00004_otel_traces.sql`)  
**Status:** `PENDING_HUMAN_REVIEW` — No item below is approved or certified for GA release. Human security reviews and external/live validations remain open and unchecked.  
**Validation Register:** [real-server-validation-register.md](real-server-validation-register.md) (open rows `11a`, `11b`, `12a`, `12b`, `12c`)

---

## 1. Shipped / Partial Enterprise Feature Audit

Every claim below cites verified source lines read on disk on 2026-12-31. No duplicate implementations were created in Phase 19c.

| Req ID | Status | Verified Implementation (`path:line`) | Honest Caveats & Open Follow-Ups |
|---|---|---|---|
| **`LIC-01`** | **Shipped (with security caveat)** | `api/app/routers/admin.py:1709-1714` (`get_license`), `admin.py:1717-1740` (`upload_license`), `admin.py:382-403` (`_verify_license_hmac`) | Uses **symmetric HMAC-SHA256** (`settings.license_hmac_secret`), **not** asymmetric Ed25519. `upload_license` (`admin.py:1726-1729`) forwards `sig_valid, warning` fail-open into `store.upload_license(...)` when unconfigured or invalid (`[HUMAN REVIEW]` open). |
| **`SUP-01`** | **Shipped** | `api/app/routers/admin.py:1747-1753` (`get_system_health`), `admin.py:1756-1806` (`create_diagnostics_bundle`) | Redacts secrets/PII via `_redact_value` and caps serialized output with `_bound_diagnostics_bundle(..., MAX_DIAGNOSTICS_BUNDLE_BYTES)`; logs `admin.diagnostics.bundle` audit event. |
| **`ADM-01`** | **Partially shipped** | `api/app/routers/admin.py:1499-1529` (`list_tenants`, `create_tenant`), `admin.py:1532-1556` (`update_tenant`), `admin.py:1868-1887` (`get_tenant_usage`) | Tenant CRUD enforces `_require_platform_admin(auth, settings)`. However, **`get_tenant_usage` hardcodes 5 of 6 meters** (`hosts=0.0/10000.0`, `ingest_gb_per_day=0.0/500.0`, `retention_days=30.0/90.0`, `ai_queries_30d=0.0/10000.0`, `users=1.0/250.0`); only `api_tokens` is queried live via `store.list_api_tokens(auth.tenant_id)`. |
| **`PLAT-13`** | **Shipped (policy + flows cold archive)** | `api/app/routers/connections.py:186-191` (`RetentionPolicyUpsert`), `connections.py:194-197` (`RetentionPolicyResponse`), `connections.py:2729-2734` (`get_retention_policy`), `connections.py:2738-2760` (`upsert_retention_policy`), `storage/writer/flows_cold_archiver.go:23,77,234,316`, `storage/postgres/migrations/00023_phase51_flow_policies.sql:21,33` | Admin-only `PUT /retention` carries `[HUMAN REVIEW]` marker (`connections.py:2737`) and emits `retention.policy.update` audit event. `FlowsColdArchiver` archives zstd-compressed JSONL parts to SeaweedFS S3 with bounded buffers (`storage/writer/README.md:36-38` notes `"unknown"` tenant fallback when `TenantID` is empty). Live TTL compaction and backup/restore drill remain tracked in register row `3d`. |
| **`PLAT-14`** | **Primitive shipped (wiring deferred)** | `gateway/internal/budget/cardinality.go:1-206` (`CardinalityGuard`, `NewCardinalityGuard`, `MaxSeriesFromEnv`, `MaxTotalSeriesFromEnv`) | Bounded single-node per-tenant and global active-series guard (`100_000` per tenant, `1_000_000` total, `10_000` LRU tenants, `1h` tumbling window, FNV-1a `uint64` hashing, zero `tenant_id` metric labels). **Gateway ingest-path wiring is deferred** as a dedicated `[HUMAN REVIEW]` follow-up (`real-server-validation-register.md` row `12a`). |
| **`PLAT-15`** / **`PLAT-16`** | **Partially shipped (follow-up deferred)** | `api/app/routers/alerts.py:1359-1422` (`list_alert_silences`, `create_alert_silence`, `cancel_alert_silence`), `alerts.py:36-38` (`ChannelType`: `webhook`, `email`, `slack`, `teams`, `pagerduty`, `servicenow`, `jira`) | Alert silences and 7 notification channel enums are shipped. Flap detection, escalation persistence + evaluator, `syslog` channel transport, and per-channel formatters are **deferred follow-up implementation** (requires new migration `00030_*` + `api/app/ssrf.py` enforcement). |

---

## 2. Phase 19a / 19b / 19c Automated Status Rollup

### 2.1 Locally Verified Checks

| Phase / Plan | Scope | Recorded Local Verification Evidence |
|---|---|---|
| **19a** (`19a-01`..`19a-07`) | Scale gateway, split profiles, `live.Hub`, OTLP traces, load harness | `19a-VERIFICATION.md`: `status: human_needed`, `23/23` must-haves verified on disk (verified 2026-12-20). Live 500k MPS / 500+ SSE soak deferred (`real-server-validation-register.md` rows `2b`, `9`). |
| **19b** (`19b-01`..`19b-05`) | HA CNPG/Keeper, DR drills, DB matrix, PromQL compliance | `19b-VERIFICATION.md`: `status: human_needed`, `15/15` tasks implemented; `go test -v -short ./clickhouse/... ./cmd/migrate/...` + `go vet` PASS; `148` PromQL pytest + `10` API/Valkey pytest PASS; `bash -n` + `--mode dry-run` on 3 drill scripts (`chaos-drill.sh`, `dr-backup-restore-drill.sh`, `upgrade-drill.sh`) PASS; `yaml.safe_load` PASS (`YAML_ALL=OK`); ClickHouse Keeper `26.8.55.16` non-root read-only check PASS. |
| **19c-01** | AI/RCA/correlation/LLM/entity-resolution offline evals & `docs/ai-model-ops.md` | `19c-01-SUMMARY.md`: `SYNTHETIC_UNIT_CORPUS` — RCA `12/12` top-1 & top-3 (`1.0`); correlation `34` alerts -> `16` incidents (`noise_reduction_ratio=0.5294`, `over_merge_rate=0.0`, `under_merge_rate=0.0`); `TEMPLATE_GUARD_ONLY` LLM guards `7` PII cases (`0` leaks), `4/4` hallucinations rejected (`1.0`); entity resolution `32` pairs (`tp=16, fp=0, tn=16, fn=0`, `precision=1.0`, `recall=1.0`, `f1=1.0`); `pytest` `9 passed in 0.16s`; `ruff check` PASS. |
| **19c-02** | `CardinalityGuard` primitive & Grafana form-urlencoded PromQL compat | `19c-02-SUMMARY.md`: `go test -v -race ./internal/budget/... && go vet ./internal/budget/...` PASS (`20/20` in `1.293s`); `pytest api/tests/test_promql.py -q` PASS (`41 passed, 2 warnings in 1.42s`); `ruff check api/tests/test_promql.py` PASS. |
| **19c-03** | `.gitleaks.toml`, STRIDE threat model, pen-test scope, `docs/README.md` | `19c-03-SUMMARY.md`: `.gitleaks.toml` `TOML_OK` (`zv_` rule verified); `docs/security/threat-model.md` (10 trust boundaries `TB-01..TB-10`); `docs/security/pen-test-scope.md`; `docs/README.md` `DOCS_LINKS_OK (40 checked)`. |
| **19c-04** | CI `secret-scan` + Go coverage, `release.yml`, `verify-api-ui-load.sh` | `19c-04-SUMMARY.md`: `VERIFY_CI=OK`, `VERIFY_RELEASE=OK` (all action SHAs pinned via `git ls-remote`); `scripts/verify-api-ui-load.sh --mode dry-run` exited `0` (`STATUS=DRY_RUN`). |

### 2.2 `PENDING_CI_RUN`

| Item | Reason | Target CI Job |
|---|---|---|
| `helm lint` / `helm template` (`standard`, `lite`, `ha`) | `helm` CLI not installed locally | `.github/workflows/ci.yml` (`helm-and-airgap`) |
| `storage-integration` 3-entry DB matrix (`pg19`/`18`/`17` + CH `26.8`/`25.8`/`24.8`) | Runs on GitHub Actions upon branch push/PR | `.github/workflows/ci.yml` (`storage-integration`) |
| `gitleaks` secret-scan execution (`.gitleaks.toml`) | `gitleaks` CLI not installed locally; baseline history scan required before making blocking | `.github/workflows/ci.yml` (`secret-scan`) |
| Tagged release build & `cosign` signing (`.github/workflows/release.yml`) | Requires `v*` tag push + OIDC or `COSIGN_PRIVATE_KEY` | `.github/workflows/release.yml` (`sign-and-publish`) |
| Python `pytest-cov` reporting | Deferred pending dependency-pin approval (no package installs) | Deferred CI follow-up |

### 2.3 `DEFERRED_TO_REAL_SERVER_VALIDATION`

Cross-referenced to [real-server-validation-register.md](real-server-validation-register.md):

- **Row `11a`:** `[HUMAN REVIEW]` Phase 19b CNPG role/secret bootstrap (`postgres-cnpg.yaml`) & `--ch-replicated` (`storage/cmd/migrate/main.go`).
- **Row `11b`:** Live multi-node HA drills (`HA-02..08`), `chaos-drill.sh`, `dr-backup-restore-drill.sh`, `upgrade-drill.sh`, and PromQL `--mode live`.
- **Row `12a`:** `[HUMAN REVIEW]` Phase 19c security changes (`gateway/internal/budget/cardinality.go` + ingest-path wiring follow-up, `.github/workflows/release.yml` cosign/signing permissions & provenance). *`DEFERRED_NON_BLOCKER` applies only to the single-VM Hosted Lite pilot; **GA release blocker**.*
- **Row `12b`:** External penetration test (`SEC-22`) & live `vLLM`/`Ollama` GPU evals (`AI-14`, `AI-15`, `PLAT-19`). *`DEFERRED_NON_BLOCKER` applies only to the single-VM Hosted Lite pilot; **GA release blocker**.*
- **Row `12c`:** Independent non-author human release verification (`VER-01`) & live API/UI load run (`scripts/verify-api-ui-load.sh --mode live`, `TEST-02`, `TEST-03`). *`DEFERRED_NON_BLOCKER` applies only to the single-VM Hosted Lite pilot.*

---

## 3. Independent Non-Author Release Sign-Off Checklist (`VER-01`, `SEC-22`)

> **Policy:** All boxes below must remain unchecked (`[ ]`) until an independent, non-author human reviewer inspects live evidence and signs off. Automated checks do **not** satisfy `VER-01` or `SEC-22`.

- [ ] **Security review — Licensing & Diagnostics (`LIC-01`, `SUP-01`):** Reviewer confirms acceptable disposition of symmetric `_verify_license_hmac` (`admin.py:382-403`) and fail-open `upload_license` (`admin.py:1717-1740`) or gates behind Ed25519 enforcement; confirms diagnostics bundle redaction (`admin.py:1756+`).
- [ ] **Security review — Phase 19b HA (`11a`):** Reviewer approves `deploy/helm/zenvora/templates/postgres-cnpg.yaml` (`<fullname>-postgres-rw` `dsn` Secret contract) and `storage/cmd/migrate/main.go` (`--ch-replicated`).
- [ ] **Security review — Phase 19c (`12a`):** Reviewer approves `gateway/internal/budget/cardinality.go` bounds/isolation and `.github/workflows/release.yml` signing permissions (`id-token: write`, `contents: write`, fail-closed GA `cosign`).
- [ ] **CI Green (`PENDING_CI_RUN`):** `helm-and-airgap`, `storage-integration` (N/N-1/N-2), `secret-scan` (`gitleaks`), and Go coverage jobs pass on the release commit.
- [ ] **External Penetration Test (`SEC-22`, `12b`):** Independent pentest completed per [docs/security/pen-test-scope.md](../security/pen-test-scope.md); zero unresolved Critical/High findings.
- [ ] **Live AI / GPU Evals (`AI-14`, `AI-15`, `PLAT-19`, `12b`):** Live air-gapped `vLLM`/`Ollama` evaluation run completed and recorded per [docs/ai-model-ops.md](../ai-model-ops.md).
- [ ] **Live HA / DR & Load Verification (`11b`, `12c`):** Multi-node HA/DR drills (`HA-02..08`) and `scripts/verify-api-ui-load.sh --mode live` against a built/proxied production UI pass target SLOs.
- [ ] **Product / Release Owner Sign-Off (`VER-01`):** Non-author reviewer accepts known partial items (`ADM-01` 5/6 hardcoded usage meters; `PLAT-14` ingest wiring; `PLAT-15`/`PLAT-16` flap/escalation/`syslog`) or tracks their completion before GA tag.

| Field | Value |
|---|---|
| Reviewer Name / Handle | *(unassigned — pending)* |
| Role (Non-Author) | *(pending)* |
| Date (UTC) | *(pending)* |
| Release Tag / Commit | *(pending)* |
| Decision | `PENDING` |
