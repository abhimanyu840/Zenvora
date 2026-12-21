# Phase 49 Repository Baseline Inventory (`49-02` / `P54-01`)

**Date:** 2026-12-21  
**Plan:** `.planning/phases/54-handoff-envelope-lite-spool-vertical-slice/54-01-PLAN.md` (Wave 1, Requirement `P54-01`)  
**Workspace:** `c:/Users/abhim/code_playground/Zenvora`  
**Preservation Rule (`D-54-04`):** Zero `git commit`, `git reset`, `git stash`, `git checkout`, or unrelated file edits performed.

---

## 1. Git State (Verified on Disk)

| Field | Value | Notes |
|---|---|---|
| Branch | `main` | Verified via `git rev-parse --abbrev-ref HEAD` |
| Observed `HEAD` | `b2fa4e1c8d8929ab291484caa9494f05fb93c216` (`b2fa4e1`) | `docs: update architecture, sizing, runbooks, and phase planning artifacts` |
| Historical Phase 54 planning baseline | `ad2a0f71b74470ecef59950d228b67ee1bd5d10f` (`ad2a0f7`) | Cited by `54-CONTEXT.md:5`, `54-01-PLAN.md:25,47`, and `docs/architecture/phase-48/verification-report.md:6` |
| Commits `ad2a0f7..HEAD` | `9` commits | `939 files changed, 100751 insertions(+), 4242 deletions(-)` |
| Latest tag | `v1.0` | Verified via `git tag --sort=-creatordate` |
| Working tree (`git status --short`) | `1` entry: `?? test-results/` (`.last-run.json`) | Prior `464` (`docs/architecture/phase-48/repository-baseline.md:17`) / `529` (`54-CONTEXT.md:26`) uncommitted Phases 42–53 entries are already committed in `a8ffb86..b2fa4e1` |

### Commit Progression (`ad2a0f7..b2fa4e1`)

```text
b2fa4e1 2026-12-20 docs: update architecture, sizing, runbooks, and phase planning artifacts
37293af 2026-12-20 chore(deploy,scripts,tests): migrate helm chart to zenvora and add benchmark/verify tooling
074a5c0 2026-12-20 feat(ui,e2e): rebrand to Zenvora and add storage and traces MFEs
63ad116 2026-12-20 feat(api,ai,connectors): add traces, flows, storage, correlation, and connector APIs
ef96687 2026-12-20 feat(collectors): add autodiscovery, netflow, syslog, snmptrap, and storage collectors
52a6d9e 2026-12-20 feat(gateway,mapper): split profiles, add valkey live relay, budgets, and otlp traces
9a00feb 2026-12-20 feat(storage): add clickhouse flows/traces, postgres migrations 00018-00026, and profiles
5df9d94 2026-12-20 feat(agent): enforce gateway-only transport, rebrand to zenvora, and add wix packaging
a8ffb86 2026-12-20 feat(contracts,proto): add v1 contracts, zenvora protos, and schemas
```

### Committed Changes by Top-Level Path (`ad2a0f7..b2fa4e1`)

| Path | Files Changed |
|---|---|
| `ui/` | `219` |
| `.planning/` | `215` |
| `tests/` | `76` |
| `collectors/` | `61` |
| `api/` | `60` |
| `docs/` | `59` |
| `storage/` | `48` |
| `deploy/` | `34` |
| `gateway/` | `33` |
| `scripts/` | `26` |
| `connectors/` | `26` |
| `e2e/` | `18` |
| `agent/` | `17` |
| `contracts/` | `17` |
| `proto/` | `13` |
| `ai/` | `7` |
| `mapper/` | `6` |
| Root (`AGENTS.md`, `.github`, `README.md`, `CONTRIBUTING.md`) | `4` (`1` each) |

---

## 2. Subsystem File & Test Counts (Verified on Disk)

Counts exclude `node_modules`, `target`, `.git`, `__pycache__`, `dist`, `build`, `.venv`, `.pytest_cache`, `coverage`, and `playwright-report`.

| Subsystem | Total Files | Dedicated Test Files | Test Functions / Attributes | Classification | Evidence Labels |
|---|---|---|---|---|---|
| `agent/` (Rust) | `23` | `0` (inline `#[cfg(test)]`) | `30` (`lib.rs`: 16, `updater.rs`: 7, `checks.rs`: 3, `local_json.rs`: 3, `kafka.rs`: 1) | `VERIFIED_EXISTING` | `CODE_PRESENT` (not re-run in `54-01`) |
| `gateway/` (Go) | `34` | `13` (`*_test.go`) | `73` (`^func Test`) | `VERIFIED_EXISTING` | `CODE_PRESENT` (not re-run in `54-01`) |
| `collectors/` (Go) | `69` | `26` (`*_test.go`) | `89` (`^func Test`) | `VERIFIED_EXISTING` | `CODE_PRESENT` (not re-run in `54-01`) |
| `storage/` (Go + SQL + profiles) | `54` | `6` (`*_test.go`) | `20` (`^func Test`) | `VERIFIED_EXISTING` | `CODE_PRESENT` (not re-run in `54-01`) |
| `mapper/` (Go) | `7` | `2` (`*_test.go`) | `3` (`^func Test`) | `VERIFIED_EXISTING` | `CODE_PRESENT` (not re-run in `54-01`) |
| `api/` (Python FastAPI) | `95` | `32` (`test_*.py`) | `222` (`^(async )?def test_`) | `VERIFIED_EXISTING` | `CODE_PRESENT` (not re-run in `54-01`) |
| `connectors/` (Python) | `50` | `6` (`test_*.py`) | `37` (`^(async )?def test_`) | `VERIFIED_EXISTING` | `CODE_PRESENT` (not re-run in `54-01`) |
| `ui/` (React + Vite) | `293` | `41` (`*.test.ts(x)`) | Not counted in `54-01` | `VERIFIED_EXISTING` | `CODE_PRESENT` (not re-run in `54-01`) |
| `contracts/v1/` (JSON Schema) | `17` | `0` | N/A (validated by `tests/contracts/`) | `VERIFIED_EXISTING` | `CODE_PRESENT`, `CONTRACT_TESTED` |
| `tests/contracts/` (Python) | `56` (`2` suites + `47` fixtures + dirs/other) | `2` (`test_phase48_conformance.py`, `test_vendor_contracts.py`) | `16` `def test_` (`55` parametrized pytest items in `test_phase48_conformance.py`; `6` `def test_` in `test_vendor_contracts.py`) | `VERIFIED_EXISTING` | `CODE_PRESENT`, `CONTRACT_TESTED` |

> **Honest reporting note:** Only `tests/contracts/test_phase48_conformance.py` was executed in Plan `54-01` (output in §5). Rust, Go, API, connector, UI, and E2E test suites were **not** run in this documentation-only plan.

---

## 3. Structural Inventory of Key Packages, Migrations & Endpoints

### 3.1 `agent/` Crates (`agent/crates/`)
- `agent-buffer/src/lib.rs` (bounded SQLite buffer)
- `agent-core/src/{checks.rs,lib.rs,main.rs,updater.rs}` + `wix/main.wxs` (MSI packaging)
- `agent-logs/src/lib.rs`
- `agent-metrics/src/{lib.rs,local_json.rs}` (`LocalJsonSource` at `local_json.rs:440`, loopback puller)
- `agent-transport/src/{kafka.rs,lib.rs,otlp.rs,prom_remote_write.rs,sink.rs}` (`NativeGrpcSink` at `sink.rs:21`, `FileSink` at `sink.rs:114`)
- Note: `agent/agent-buffer.db` is present in the tracked directory listing.

### 3.2 `gateway/internal/` Packages (`9` packages)
- `auth/` (`bearer.go`, `mtls.go`)
- `budget/` (`limiter.go`)
- `config/` (`server.go`)
- `ingest/` (`envelope_adapter.go`, `flows_handler.go`, `server.go`)
- `jsoningest/` (`handler.go`, `store.go`) — `DefaultMaxJSONBytes = 16 << 20` (`handler.go:22`), `/api/v1/ingest/json` (`:23`)
- `live/` (`hub.go`, `valkey.go`)
- `otlp/` (`server.go`, `traces.go`)
- `promwrite/` (`handler.go`)
- `sink/` (`sink.go`) — `NewSink` accepts `kafka`, `none`, `lite` (`sink.go:47-89`)
- Binaries: `gateway/cmd/gateway/{listeners.go,main.go,metrics.go}`, `gateway/cmd/pki/main.go`

### 3.3 `collectors/internal/` Packages (`19` packages)
- Pre-existing collection adapters: `cloud`, `k8s`, `ratelimit`, `restapi`, `shard` (`ring.go`, `consistent.go`), `sitebuf` (`buffer.go`), `snmp`, `ssh`, `vault`, `winrm`
- Storage modules (Phases 43–47): `storageengine`, `storagepacks`, `storageprofile`, `storagerules`
- Universal/Phase 50–51 packages: `autodiscovery` (`engine.go`, `policy.go`), `netflow` (`decoder_sflow.go`, `decoder_v5.go`, `decoder_v9_ipfix.go`, `flowagg.go`, `listener.go`, `template_cache.go`, `types.go`), `snmptrap` (`listener.go`), `syslog` (`listener.go`, `rfc5424.go`), `universalpack` (`compat.go`, `loader.go`, `match.go`, `spec.go`)
- Binary & deploy unit: `collectors/cmd/collectors/{main.go,metrics.go}`, `deploy/storage-collector/{README.md,zenvora-site-collector.service}`, `deploy/airgap/generate-sbom.py`

### 3.4 `storage/` Migrations & Writers
- **ClickHouse (`4` migrations):** `00001_init_telemetry.sql` (`metrics_series`, `metrics_samples`, `metrics_1m`, `mv_metrics_samples_to_1m`), `00002_logs_events.sql` (`logs`, `events`), `00003_flows.sql` (`flows_raw`, `flows_1m`), `00004_otel_traces.sql`
- **PostgreSQL (`26` migrations):** `00001_init_core.sql` .. `00026_agent_rollout_rings.sql`, including Phase 42–53 migrations:
  - `00018_token_scopes_resolve.sql`
  - `00019_storage_module_s0.sql`
  - `00020_jit_and_team_rbac.sql`
  - `00021_canonical_source_instances_provenance.sql` (`source_instances`, `freshness_states`, `sync_checkpoints`, `ALTER TABLE entity_source_records` — all RLS forced)
  - `00022_phase50_profile_packs_autodiscovery.sql` (`universal_profile_packs`, `autodiscovery_policies`, `autodiscovery_runs`, `discovered_entities_staged` — all RLS forced)
  - `00023_phase51_flow_policies.sql` (`flow_collector_configs`, `flow_tier_policies`, `flow_tier_archives` — all RLS forced)
  - `00024_phase52_event_correlation.sql` (`webhook_endpoints`, `open_box_correlation_policies`, `alert_events`, `alert_flapping_state`, `storm_circuit_breakers` — all RLS forced)
  - `00025_phase53_connector_authority_cmdb.sql` (`connector_manifests`, `attribute_authority_policies`, `attribute_manual_overrides`, `attribute_conflicts`, `inventory_adapters`, `reconciliation_plans` — all RLS forced)
  - `00026_agent_rollout_rings.sql`
- **Go Writers (`storage/writer/`):** `writer.go` (`BatchWriter`), `flows_writer.go` (`FlowsWriter`), `traces_writer.go` (`TracesWriter`), `flows_cold_archiver.go` (`FlowsColdArchiver` with `HTTPObjectUploader.PutObject` only — no restore/list path yet)
- **Writer Binary:** `storage/cmd/writer/main.go:26-31` (exits cleanly on `QUEUE_BACKEND=lite` or `none`)

### 3.5 `api/app/routers/` (`29` router modules, excluding `__init__.py`)
`admin.py`, `alerts.py`, `authority.py` (`421` lines), `autodiscovery.py` (`382` lines), `connections.py`, `connectors_manifests.py` (`207` lines), `correlation_policies.py` (`376` lines), `dashboards.py`, `enterprise.py`, `flows.py` (`207` lines), `hosts.py`, `incidents.py`, `logs.py`, `metrics.py`, `overview.py` (`426` lines), `profile_packs.py` (`296` lines), `promql.py`, `rca.py`, `reconciliation.py` (`710` lines), `resolution.py`, `saas_completeness.py`, `service_health.py`, `sources_freshness.py` (`326` lines), `storage_inventory.py`, `storage_sources.py`, `telemetry_profiles.py`, `topology.py` (`968` lines), `traces.py`, `webhooks_alerts.py`.

### 3.6 `connectors/` Packages (`8` modules)
`canonical/` (`models.py`), `dynatrace/`, `inventory/` (`adapters.py`, `reconciler.py`, `templates.py`), `manageengine/` (`client/mapper/mock_server/sync` + `sdp_*`), `manifests/` (`errors.py`, `registry.py`), `resolution/` (`matcher.py`, `precedence.py`, `service.py`), `servicenow/` (`client.py`, `mapper.py`, `mock_server.py`, `sync.py`), `tests/` (`6` test files).

---

## 4. Known Proto & Generated-Code State

| File | Observed State | Classification | Evidence Labels |
|---|---|---|---|
| `proto/zenvora/ingest/v1/ingest.proto:10-30` | Defines additive `Envelope` fields `source_id=5`, `source_instance_id=6`, `collection_method=7`, `observed_at=8`, `collected_at=9`, `idempotency_key=16`, `mapping_profile_version=17`. | `VERIFIED_EXISTING` | `CODE_PRESENT` |
| `proto/gen/go/zenvora/ingest/v1/ingest.pb.go:25-40` | Contains only fields `1..4` (`TenantId`, `HostId`, `SchemaVersion`, `SentAt`) + `Payload` oneof; missing `5..9`, `16..17`. | `CONFLICTING` | `CODE_PRESENT` |
| `gateway/internal/ingest/envelope_adapter.go:107-119` | `// TODO(buf-gen)` leaves additive getters unset; `ENVELOPE_STRICT_MODE=true` is documented unsafe until regenerated (`:91-95`). | `PARTIAL` | `CODE_PRESENT` |
| `proto/gen/go/zenvora/ingest/v1/events.pb.go:231-250` | `file_zenvora_ingest_v1_events_proto_rawDesc` is repaired (note `ai-workspace/fix_proto.py` exists on disk). | `VERIFIED_EXISTING` | `CODE_PRESENT` |

---

## 5. Baseline Verification Output Executed in `54-01`

**Command:**
```powershell
python -m pytest tests\contracts\test_phase48_conformance.py -q
```

**Output (`EXIT_CODE=0`):**
```text
.......................................................                  [100%]
55 passed in 0.77s
```

**Evidence Scope:** `CONTRACT_TESTED` (fixture-based Draft 2020-12 schema conformance only; **not** `INTEGRATION_TESTED`, `REAL_SYSTEM_TESTED`, `LOAD_TESTED`, `SECURITY_REVIEWED`, or `PRODUCTION_VALIDATED`).

---

## 6. Preservation & Overlap Notes (`D-54-04`)

- All Phase 42–53 files committed in `a8ffb86..b2fa4e1` are preserved intact; **0** runtime files were modified by Plan `54-01`.
- Existing `?? test-results/` directory (containing `.last-run.json`) was left untouched.
- No packages were installed and no `.planning/STATE.md` or `.planning/ROADMAP.md` edits were made by this plan.
