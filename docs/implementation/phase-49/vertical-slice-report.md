# Phase 54 Vertical-Slice Verification Report (`P54-05` / `P54-06`)

**Date:** 2026-12-20  
**Plan:** `.planning/phases/54-handoff-envelope-lite-spool-vertical-slice/54-05-PLAN.md` (Wave 4, Requirements `P54-05`, `P54-06`)  
**Workspace:** `c:/Users/abhim/code_playground/Zenvora`  
**Preservation Rule (`D-54-04`):** Zero `git commit`, `git reset`, `git stash`, `git checkout`, or `STATE.md`/`ROADMAP.md` edits performed. Zero new Python or Go dependencies added.

---

## 1. Canonical Labels (`D-54-05`)

- **Status labels (6):** `VERIFIED_EXISTING`, `PARTIAL`, `UNVERIFIED`, `MISSING`, `CONFLICTING`, `NOT_APPLICABLE`
- **Evidence labels (9):** `CODE_PRESENT`, `UNIT_TESTED`, `CONTRACT_TESTED`, `INTEGRATION_TESTED`, `SIMULATED`, `REAL_SYSTEM_TESTED`, `LOAD_TESTED`, `SECURITY_REVIEWED`, `PRODUCTION_VALIDATED`

---

## 2. Summary of Changes Delivered in Plan `54-05`

| Artifact | Change Summary |
|---|---|
| `api/app/routers/topology.py` | Added `is_inferred: bool = False`, `evidence_type: str = "observed"`, and `freshness_state: str = "fresh"` to `TopologyEdge`. Added `_classify_edge_evidence()` for inferred/heuristic source tokens (`inferred`, `heuristic`, `correlated`, `ml`, `ai`, `flow_inferred`, `ebpf_inferred`, plus substring match on `inferred`/`heuristic`) without misclassifying observed connectors with `confidence < 1.0` (e.g. `connectors/manageengine/mapper.py:135` uses `confidence=0.95`). Added `_filter_edges()` and query parameters `source`, `min_confidence` (`[0.0, 1.0]`), `freshness`, and `relationship_type` on `GET /api/v1/topology`, executing strictly against rows returned inside the tenant RLS (`app.tenant_id`) transaction. |
| `api/tests/test_topology.py` | Added `test_get_topology_distinguishes_observed_vs_inferred_and_filters_edges` (covering observed vs inferred/heuristic classification, each individual filter, combined filters, RLS tenant scoping, and `422` validation on `min_confidence=1.5`) and `test_get_topology_freshness_filter_keeps_stale_edges`. |
| `storage/writer/writer.go` | Added `enrichEnvelopeAttributes()` and UTF-8 safe `truncateUTF8Bytes()` attaching non-empty additive canonical `Envelope` provenance fields (`source_id`, `source_instance_id`, `collection_method`, `idempotency_key`, `mapping_profile_version`) to `LogRow.Attributes` and `EventRow.Attributes` (including heartbeat events). Enforces `<= 16` labels (`maxEnvelopeAttributes = 16`) and `<= 128` bytes/value (`maxEnvelopeAttrValueByte = 128`), preserves record-level keys, leaves `SeriesRow.Labels` untouched (avoiding cardinality explosion), and leaves `schema_version = 1` envelopes without additive fields unchanged. |
| `storage/writer/writer_test.go` | Added `TestEnrichEnvelopeAttributesPropagatesProvenanceWithCaps` covering logs, events, record-level override preservation, `128`-byte truncation, UTF-8 multibyte boundary safety, `16`-label cap, and legacy `schema_version = 1` compatibility. |
| `scripts/verify-vertical-slice.ps1` | Extended with `-Profile` (`standard` or `lite`) and `-IncludeConnectorSlice`. Adds `/api/v1/workspace-status` profile assertion, `POST /api/v1/ingest/json` agentless target payload + duplicate `Idempotency-Key` replay, `MockServiceNowServer` initial + incremental watermark sync (`connectors/servicenow/sync.py`), and simulated source outage checking local-first `GET /api/v1/topology` and `GET /api/v1/sources/freshness` reads for `stale`/`unavailable` markers. |

---

## 3. Verification Matrix & Evidence Classification

| Slice / Requirement | Surface Tested | Status | Evidence Labels | Honest Notes / Observed Gaps |
|---|---|---|---|---|
| Topology observed vs inferred distinction (`P54-05`) | `api/app/routers/topology.py`, `api/tests/test_topology.py` | `VERIFIED_EXISTING` | `CODE_PRESENT`, `UNIT_TESTED` | Uses source-system classification (`_classify_edge_evidence`); `entity_relationships` DDL (`storage/postgres/migrations/00001_init_core.sql:83-93`) does not yet store `is_inferred`, `evidence_type`, or `source_instance_id` columns. |
| Topology edge filters under RLS (`P54-05`, `T-54-12`) | `GET /api/v1/topology?source&min_confidence&freshness&relationship_type` | `PARTIAL` | `CODE_PRESENT`, `UNIT_TESTED` | Filters execute strictly on the tenant RLS-fetched `TopologyResponse.edges`. Live join from `entity_relationships` to `freshness_states` is not yet wired because `entity_relationships` lacks a `source_instance_id` FK (`00001_init_core.sql:83-93`), so `PostgresTopologyStore.get_topology` defaults `freshness_state="fresh"`. |
| Envelope provenance propagation (`P54-05`) | `storage/writer/writer.go`, `storage/writer/writer_test.go`, `gateway/internal/sink/parity_test.go` | `VERIFIED_EXISTING` | `CODE_PRESENT`, `UNIT_TESTED`, `CONTRACT_TESTED` | Propagates 5 additive provenance fields to `LogRow.Attributes` and `EventRow.Attributes` with `<= 16` labels and `<= 128` byte UTF-8 truncation; `LiteSink` vs `KafkaSink` parity suite passes with zero regressions. |
| Authority & local-first freshness APIs (`P54-05`) | `api/tests/test_authority.py`, `api/tests/test_sources_freshness.py` | `VERIFIED_EXISTING` | `CODE_PRESENT`, `UNIT_TESTED`, `CONTRACT_TESTED` | Existing unit/contract tests pass under the same `pytest` run. |
| Phase 48 contract conformance | `tests/contracts/test_phase48_conformance.py` | `VERIFIED_EXISTING` | `CODE_PRESENT`, `CONTRACT_TESTED` | `55 passed in 1.14s`. |
| `MockServiceNowServer` initial + incremental sync + simulated outage (`P54-06`) | `connectors/servicenow/mock_server.py`, `connectors/servicenow/sync.py`, `connectors/tests/test_servicenow.py` | `VERIFIED_EXISTING` | `CODE_PRESENT`, `UNIT_TESTED`, `SIMULATED` | Standalone execution with in-memory RLS fake conn passed: initial sync (`3` CIs, `2` rels, watermark `2026-12-05 11:15:00`), incremental sync (`1` CI, `1` rel, `3` cached entities / `2` cached rels unchanged), stopped server raised `ServiceNowClientError`. Real ServiceNow instance not tested. |
| `scripts/verify-vertical-slice.ps1` harness (`P54-06`) | PowerShell 5.1 syntax & required checks | `PARTIAL` | `CODE_PRESENT`, `UNIT_TESTED` | `PSParser::Tokenize` returned `1696` tokens, `0` errors; `Select-String` returned `15` matches for `workspace-status`, `mock_server`, `idempotency`, `stale`. Full end-to-end execution against live containers was **skipped** because Podman socket is down (`PODMAN_EXIT=125`) and no local stack ports are listening. |
| Go agentless `POST /api/v1/ingest/json` + duplicate `idempotency_key` replay (`P54-06`) | `gateway/internal/jsoningest/handler.go:185-193`, `storage/writer/writer.go` | `PARTIAL` | `CODE_PRESENT`, `CONTRACT_TESTED` | Code inspection found `jsoningest.Handler` does not yet copy an HTTP `Idempotency-Key` header into `ingestv1.Envelope.IdempotencyKey`, and `BatchWriter` deduplicates `metrics_series` by `series_id` but does not drop duplicate `metrics_samples` by `idempotency_key` (matching `docs/implementation/phase-49/lite-profile-validation.md:47`). Live HTTP push was not run because the gateway is not running. |
| Live stack vertical slice (`agent-core` -> `gateway` -> Kafka/`LiteSink` -> ClickHouse/Postgres -> `api`) | `deploy/compose/compose.yml`, `scripts/verify-vertical-slice.ps1` | `UNVERIFIED` | `CODE_PRESENT` | **Skipped:** Podman socket refused connection (`127.0.0.1:52521`, exit code `125`), and zero services listening on ports `5432`, `8000`, `8123`, `9092`, `9443`, `4317`, `4318`, `6379`. |
| Scale / throughput / HA benchmarks (`10k` hosts / `500k` mps) | N/A | `UNVERIFIED` | `CODE_PRESENT` | Not run in Phase 54. |
| Human security review of `topology.py` RLS filters & `writer.go` provenance | `T-54-12`, `AGENTS.md` | `UNVERIFIED` | `CODE_PRESENT` | Pending human security review before merge. |
| Production deployment validation | N/A | `UNVERIFIED` | `CODE_PRESENT` | Not run in Phase 54. |

---

## 4. Exact Commands & Observed Outputs

### 4.1 API Tests, `ruff`, `storage/writer`, and `gateway/internal/sink`

```powershell
$env:PYTHONPATH = ".;api"; api\.venv\Scripts\python.exe -m pytest api\tests\test_topology.py api\tests\test_authority.py api\tests\test_sources_freshness.py -q
api\.venv\Scripts\ruff.exe check api/app/routers/topology.py api/tests/test_topology.py
Push-Location storage; go test -count=1 ./writer/...; Pop-Location
Push-Location gateway; go test -count=1 ./internal/sink/...; Pop-Location
```

Observed output (`EXIT_CODES: pytest=0 ruff=0 storage=0 gateway=0`):
```text
......................                                                   [100%]
22 passed, 5 warnings in 4.69s
All checks passed!
ok  	github.com/abhimanyu840/Zenvora/storage/writer	0.215s
ok  	github.com/abhimanyu840/Zenvora/gateway/internal/sink	0.241s
```

### 4.2 PowerShell Syntax Check, ServiceNow Unit Tests, and Phase 48 Conformance

```powershell
$tokens = [System.Management.Automation.PSParser]::Tokenize((Get-Content "scripts\verify-vertical-slice.ps1" -Raw), [ref]$errors)
Select-String -Path "scripts\verify-vertical-slice.ps1" -Pattern "workspace-status","mock_server","idempotency","stale" -SimpleMatch
$env:PYTHONPATH = ".;api"; api\.venv\Scripts\python.exe -m pytest connectors\tests\test_servicenow.py -q
python -m pytest tests\contracts\test_phase48_conformance.py -q
```

Observed output (`EXIT_CODES: servicenow=0 conformance=0`):
```text
PS_PARSE_OK tokens=1696 errors=0
MATCH_COUNT=15
........                                                                 [100%]
8 passed in 2.24s
.......................................................                  [100%]
55 passed in 1.14s
```

### 4.3 Standalone `MockServiceNowServer` Initial + Incremental Sync + Outage Drill & Container Check

```powershell
# Ran MockServiceNowServer + sync_servicenow_cmdb with in-memory RLS fake conn via api\.venv\Scripts\python.exe
# Checked listening ports 5432, 8000, 8123, 9092, 9443, 4317, 4318, 6379 and ran `podman ps`
```

Observed output:
```text
{"initial_cis": 3, "initial_rels": 2, "incremental_cis": 1, "incremental_rels": 1, "watermark": "2026-12-05 11:15:00", "cached_entities": 3, "cached_rels": 2, "outage_failed": true, "outage_err": "ServiceNowClientError"}
--- PODMAN CHECK ---
Error: unable to connect to Podman socket: failed to connect: dial tcp 127.0.0.1:52521: connectex: No connection could be made because the target machine actively refused it.
PODMAN_EXIT=125
```

Listening TCP ports check (`5432, 8000, 8123, 9092, 9443, 4317, 4318, 6379`): empty output (zero listeners).

---

## 5. Threat Register Follow-Up

- **`T-54-12` (Information Disclosure, `api/app/routers/topology.py`):** All query filters (`source`, `min_confidence`, `freshness`, `relationship_type`) execute strictly after `store.get_topology(auth.tenant_id, ...)` sets `app.tenant_id` under `FORCE ROW LEVEL SECURITY`. Zero direct SQL string interpolation was introduced.
- **`T-54-13` (Repudiation, this report):** Exact commands, outputs, skips (`PODMAN_EXIT=125`), and code-level gaps (`jsoningest` `Idempotency-Key`, `entity_relationships.freshness_state` live join) are reported explicitly using only the 9 canonical evidence labels and 6 status labels.
- **`T-54-SC` (Dependencies):** Zero new Python or Go packages installed.
