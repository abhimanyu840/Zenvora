# Phase 48 Handoff Reconciliation & Decision Authority (`49-01` / `P54-01`)

**Date:** 2026-12-21  
**Plan:** `.planning/phases/54-handoff-envelope-lite-spool-vertical-slice/54-01-PLAN.md` (Wave 1, Requirement `P54-01`)  
**Workspace:** `c:/Users/abhim/code_playground/Zenvora`  
**Historical Phase 48 / Phase 54 Planning Baseline:** `ad2a0f71b74470ecef59950d228b67ee1bd5d10f` (`ad2a0f7`)  
**Observed `HEAD` on Disk:** `b2fa4e1c8d8929ab291484caa9494f05fb93c216` (`b2fa4e1`, 9 commits ahead of `ad2a0f7`; `git status --short` shows only `?? test-results/`)  
**Phase 48 Sign-Off Authority:** `docs/architecture/phase-48/verification-report.md:8,121-137` — **APPROVED** (`2026-12-16T01:49:09+05:30`)  
**Scope Rule (`D-54-05`):** Zero new AI/LLM, predictive analytics, AI-based RCA, or autonomous remediation scope.

---

## 1. Handoff Source Artifacts & Baseline Reconciliation

| Artifact | Path | Verified State | Evidence Labels |
|---|---|---|---|
| Phase 48 Verification & Human Sign-Off | `docs/architecture/phase-48/verification-report.md:1-137` | `VERIFIED_EXISTING` (records `ad2a0f7`, `55/55` conformance pass, and Task 3 sign-off `APPROVED` at `:8,123,137`) | `CODE_PRESENT`, `CONTRACT_TESTED` |
| Phase 48 Decision Log (`ADR-001`..`ADR-016`) | `docs/architecture/phase-48/decision-log.md:1-39` | `VERIFIED_EXISTING` (`16` ADRs: `2` pre-existing + `14` Phase 48; `5` marked `[HUMAN REVIEW]`) | `CODE_PRESENT` |
| Phase 48 Architecture Corpus | `docs/architecture/phase-48/*.md` | `VERIFIED_EXISTING` (`24` markdown documents present on disk) | `CODE_PRESENT` |
| Phase 48 Repository Baseline (historical) | `docs/architecture/phase-48/repository-baseline.md:1-40` | `VERIFIED_EXISTING` (captured `ad2a0f7`, `464` dirty entries at `2026-12-16`; superseded by commits `a8ffb86..b2fa4e1`) | `CODE_PRESENT` |
| Phase 49 Execution Spec | `ai-workspace/prompts/specs/07-HUMMINGBIRD-PHASE-49-IMPLEMENTATION-AND-TCO.md:1-1023` | `VERIFIED_EXISTING` (defines `49-01`..`49-34`, 8 TCO-first rules at `:88-97`, gates `G0`..`G7` at `:105-114`) | `CODE_PRESENT` |
| Contract Schema Corpus | `contracts/v1/*.schema.json` | `VERIFIED_EXISTING` (`17` Draft 2020-12 JSON Schemas) | `CODE_PRESENT`, `CONTRACT_TESTED` |
| Contract Conformance Suite | `tests/contracts/test_phase48_conformance.py:1-459` | `VERIFIED_EXISTING` (`55 passed in 0.77s` re-run on `b2fa4e1`) | `CODE_PRESENT`, `CONTRACT_TESTED` |

### Baseline Divergence Disclosure (`ad2a0f7` vs. `b2fa4e1`)

- Phase 48 (`docs/architecture/phase-48/verification-report.md:6`) and Phase 54 planning docs (`.planning/phases/54-handoff-envelope-lite-spool-vertical-slice/54-CONTEXT.md:5,26`) reference baseline commit `ad2a0f7` (with `464` dirty entries recorded in `docs/architecture/phase-48/repository-baseline.md:17` and `529` noted in `54-CONTEXT.md:26`).
- On disk today, `HEAD` is `b2fa4e1` (9 commits ahead of `ad2a0f7`: `a8ffb86`, `5df9d94`, `9a00feb`, `52a6d9e`, `ef96687`, `63ad116`, `074a5c0`, `37293af`, `b2fa4e1`), committing Phases 42–53 artifacts (939 files changed, +100,751 / -4,242 lines vs. `ad2a0f7`). Only `?? test-results/` is untracked.
- Per `D-54-04`, this plan does **not** run `git commit`, `git reset`, `git stash`, or `git checkout`, and does not modify `STATE.md`, `ROADMAP.md`, or unrelated files.

---

## 2. Reconciled Status Update: `QUEUE_BACKEND=lite` (Phase 48 Bug Flag vs. `b2fa4e1` Reality)

| Source | Claim / Observed Behavior | Classification | Evidence Labels |
|---|---|---|---|
| `docs/architecture/phase-48/verification-report.md:104-109` & `decision-log.md:18,26` | As of `ad2a0f7`, claimed `gateway/internal/sink/sink.go:39-79` rejected `"lite"` with `unsupported QUEUE_BACKEND "lite" (expected kafka or none)`. | Historical (`ad2a0f7`) | `CODE_PRESENT` |
| `deploy/helm/zenvora/values-lite.yaml:13,26` & `templates/_helpers.tpl:117-123` | Emits `queueBackend: lite` when `global.profile == "lite"`; sets `storageWriter.enabled: false` (`values-lite.yaml:24`). | `VERIFIED_EXISTING` | `CODE_PRESENT` |
| `gateway/internal/sink/sink.go:74-88` (committed in `52a6d9e`) | Accepts `case "none", "lite":` and instantiates `NewLiteSinkWithTraces(bw, tw, conn)`. `gateway/internal/sink/sink_test.go:52-66,206-225` verifies `" Lite "` selection and `PublishSpans`. | `PARTIAL` | `CODE_PRESENT`, `UNIT_TESTED` |
| `storage/cmd/writer/main.go:27-31` | Exits cleanly when `QUEUE_BACKEND` is `"lite"` or `"none"` (`storage writer disabled`). | `VERIFIED_EXISTING` | `CODE_PRESENT` |
| `gateway/internal/sink/sink.go:188-228` | `LiteSink` writes **synchronously** to `writer.BatchWriter` / `writer.TracesWriter` with **0** hits for `spool|wal|retry|backoff` — lacks bounded durable local WAL/spool, jittered retry, and replay across ClickHouse outages. | `PARTIAL` | `CODE_PRESENT` |
| `gateway/internal/ingest/flows_handler.go:49-114` | Kafka-only `FlowProducer` interface; **0** hits for `FlowsWriter|LiteSink` — flows cannot persist without Kafka. | `PARTIAL` | `CODE_PRESENT` |

**Reconciled Disposition:** Reclassify `QUEUE_BACKEND=lite` from the Phase 48 "config mismatch bug" to **`PARTIAL`** — backend selection is fixed on `b2fa4e1`, while durable local WAL/spool + replay (`49-19`) and Lite `FlowsHandler` persistence (`P54-03`) remain required in Phase 54.

---

## 3. ADR Reconciliation Matrix (`ADR-001`..`ADR-016`)

All 16 ADRs in `docs/adr/` are reconciled below against `docs/architecture/phase-48/decision-log.md:12-30`, current code on `b2fa4e1`, and the 8 TCO-first rules (`07-HUMMINGBIRD-PHASE-49-IMPLEMENTATION-AND-TCO.md:88-97`).

| ADR | File | Phase 48 Status | `[HUMAN REVIEW]` Gate | Observed State on `b2fa4e1` | Classification | Evidence Labels | TCO-First Rule Mapping & Open Gap |
|---|---|---|---|---|---|---|---|
| **ADR-001** | `docs/adr/ADR-001-saml-disposition.md` | Accepted (pending `VER-01`) | **`[HUMAN REVIEW]` Pending** (`SEC-10`) | Hand-rolled XML-DSig remains gated off (`decision-log.md:14`) | `PARTIAL` | `CODE_PRESENT` | Security gate preserved; replace verifier with vetted library before enabling |
| **ADR-002** | `docs/adr/ADR-002-storage-module-architecture.md` | Accepted (pending S0 review) | **`[HUMAN REVIEW]` Pending** (`ST-01`) | `storage/postgres/migrations/00019_storage_module_s0.sql` + `collectors/internal/{storageengine,storagepacks,storageprofile,storagerules}` + `api/app/routers/{storage_inventory,storage_sources}.py` on disk | `PARTIAL` | `CODE_PRESENT` | Real Hitachi array validation still pending (`decision-log.md:15`); S0 migration human review still open |
| **ADR-003** | `docs/adr/ADR-003-operating-modes-and-migration-wedge.md` | Accepted (locked) | `48-09` Task 3 APPROVED | Mode contracts and `connectors/` coexist on disk | `PARTIAL` | `CODE_PRESENT`, `CONTRACT_TESTED` | Dual-write/shadow validation & vertical slice proof queued in `49-11`, `49-12` (`P54-06`) |
| **ADR-004** | `docs/adr/ADR-004-collection-strategies-profile-packs-autodiscovery.md` | Accepted (locked) | `48-09` Task 3 APPROVED | 3 strategies intact (`agent/`, `collectors/internal/`, `collectors/cmd/collectors/main.go`); `shard/consistent.go:28-100` adds vnode ring; `sitebuf`, `netflow`, `snmptrap`, `syslog`, `universalpack`, `autodiscovery` exist | `CONFLICTING` (extension required for `49-18`) | `CODE_PRESENT`, `UNIT_TESTED` | **Rule 7 gap:** `ADR-004:32-33` upgrades modulo FNV-1a (`shard/ring.go:7-18`) to consistent hashing (`shard/consistent.go:36-82`), but contains **0** lease/epoch/split-brain fencing (`0` hits for `lease|fence|epoch` in `collectors/internal/shard/*.go`). Requires an **ADR-004 extension for `49-18` HA fencing** before Phase 55 (`P55-06`). |
| **ADR-005** | `docs/adr/ADR-005-target-local-first-tco-architecture.md` | Accepted (locked) | `48-09` Task 3 APPROVED | `values-lite.yaml:1-96` disables Kafka/SeaweedFS; `sink.go:74-88` accepts `lite` | `PARTIAL` | `CODE_PRESENT`, `UNIT_TESTED` | Rules 1, 2, 8: needs durable Lite WAL/spool (`49-19`), Lite `FlowsHandler`, profile capability reporting (`49-20`), and measured benchmarks (`49-28`..`49-31`) |
| **ADR-006** | `docs/adr/ADR-006-canonical-entity-and-relationship-contracts.md` | Accepted (locked) | `48-09` Task 3 APPROVED | `contracts/v1/{entity,relationship}.v1.schema.json`, `00021`, `00022` (`discovered_entities_staged`), `api/app/routers/topology.py` | `PARTIAL` | `CODE_PRESENT`, `CONTRACT_TESTED` | End-to-end observed-vs-inferred edge wiring and conflict audit queued in `49-05`, `49-06` (`P54-05`) |
| **ADR-007** | `docs/adr/ADR-007-telemetry-and-network-flow-contracts.md` | Accepted (locked) | `48-09` Task 3 APPROVED | `storage/clickhouse/migrations/00001..00004`, `collectors/internal/{netflow,snmptrap,syslog}`, `storage/writer/flows_writer.go`, `api/app/routers/flows.py` | `PARTIAL` | `CODE_PRESENT`, `CONTRACT_TESTED` | Rule 3: `snmptrap/listener.go` has **0** hits for `dedup|Deduplicat`; `flows_handler.go` lacks Lite writer path; edge reconciliation queued in `49-16`, `49-17` |
| **ADR-008** | `docs/adr/ADR-008-ingestion-envelope-and-delivery-semantics.md` | Accepted (locked) | **`[HUMAN REVIEW]` Pending** (`tenant_id` derivation) | `proto/zenvora/ingest/v1/ingest.proto:16-29` defines additive fields `5..9`, `16..17`, but `proto/gen/go/zenvora/ingest/v1/ingest.pb.go:25-40` lacks them; `gateway/internal/ingest/envelope_adapter.go:107-119` stubs `// TODO(buf-gen)` | `PARTIAL` | `CODE_PRESENT`, `CONTRACT_TESTED` | Sync `ingest.pb.go`, wire getters, add bounded DLQ/quarantine & dry-run replay in `49-04`, `49-09` (`P54-02`). Keep `ENVELOPE_STRICT_MODE=false` until done (`envelope_adapter.go:91-95`). |
| **ADR-009** | `docs/adr/ADR-009-provenance-and-attribute-authority.md` | Accepted (locked) | `48-09` Task 3 APPROVED | `storage/postgres/migrations/00021_canonical_source_instances_provenance.sql` (`source_instances` at `:8`, `ALTER TABLE entity_source_records` at `:91`), `00025` (`attribute_authority_policies` at `:24`, `attribute_conflicts` at `:58`), `api/app/routers/authority.py` | `PARTIAL` | `CODE_PRESENT`, `CONTRACT_TESTED` | `source_instance_id` backfill & cross-source conflict tests queued in `49-07` (`P54-05`) |
| **ADR-010** | `docs/adr/ADR-010-freshness-checkpoints-and-tombstones.md` | Accepted (locked) | `48-09` Task 3 APPROVED | `00021` (`freshness_states` at `:36`, `sync_checkpoints` at `:60`), `api/app/routers/sources_freshness.py:307` | `PARTIAL` | `CODE_PRESENT`, `CONTRACT_TESTED` | 4-timestamp freshness transition & tombstone-ratio live verification queued in `49-08` (`P54-05`, `P54-06`) |
| **ADR-011** | `docs/adr/ADR-011-capability-based-connectors.md` | Accepted (locked) | `48-09` Task 3 APPROVED | `connectors/manifests/registry.py:1-505`, `00025` (`connector_manifests` at `:8`), `api/app/routers/connectors_manifests.py:110,124,143` | `PARTIAL` | `CODE_PRESENT`, `CONTRACT_TESTED` | Representative connector end-to-end sync/outage proof queued in `49-12` (`P54-06`) |
| **ADR-012** | `docs/adr/ADR-012-optional-cmdb-and-generic-inventory.md` | Accepted (locked) | **`[HUMAN REVIEW]` Pending** (read-only SQL allowlist) | `connectors/inventory/adapters.py:1-473`, `00025` (`inventory_adapters` at `:75`, `reconciliation_plans` at `:95`), `api/app/routers/reconciliation.py:429,439,491` | `PARTIAL` | `CODE_PRESENT`, `CONTRACT_TESTED` | Read-only & `arbitrary_sql_forbidden=True` invariants coded (`adapters.py:3-4`); trust-boundary security tests & review queued in `49-25` (`P56-04`) |
| **ADR-013** | `docs/adr/ADR-013-local-first-storage-tiering-and-lite-parity.md` | Accepted (locked) | `48-09` Task 3 APPROVED | `sink.go:74-88` accepts `lite`; `clickhouse/migrations/00001..00003` define `Gorilla`/`Delta`/`ZSTD(1)` + TTLs; `storage/writer/flows_cold_archiver.go:24-45` implements `ObjectUploader` only (**0** hits for `Restore|ListObjects|ObjectReader`) | `PARTIAL` | `CODE_PRESENT`, `UNIT_TESTED` | Rules 1, 2, 5, 6: needs Lite WAL/spool (`49-19`), parity CI (`49-21`), cold-archive restore (`49-23`), SeaweedFS non-paid license check, and codec benchmarks (`49-22`) |
| **ADR-014** | `docs/adr/ADR-014-contract-versioning-and-compatibility.md` | Accepted (locked) | `48-09` Task 3 APPROVED | `contracts/v1/*.schema.json` (17 schemas) + `tests/contracts/test_phase48_conformance.py` (`55/55` passed) | `PARTIAL` | `CODE_PRESENT`, `CONTRACT_TESTED` | Needs `ingest.pb.go` regeneration (`49-04`), schema-drift CI gate, and startup compatibility checks (`49-27`) |
| **ADR-015** | `docs/adr/ADR-015-universal-profile-packs-and-autodiscovery.md` | Accepted (locked) | **`[HUMAN REVIEW]` Pending** (Ed25519 + SSRF) | `collectors/internal/universalpack/loader.go:38-45` (`SEC-15` detached Ed25519 check), `collectors/internal/autodiscovery/engine.go:1-312`, `00022`, `api/app/routers/{profile_packs,autodiscovery}.py` | `PARTIAL` | `CODE_PRESENT`, `CONTRACT_TESTED` | Offline Ed25519 key rotation/revocation for air-gapped sites (`decision-log.md:28`) & SSRF security tests remain pending (`49-25` / `P56-04`) |
| **ADR-016** | `docs/adr/ADR-016-deterministic-open-box-event-correlation.md` | Accepted (locked) | `48-09` Task 3 APPROVED | `api/app/routers/correlation_policies.py:42-45,76-79` hard-enforces `llm_enabled=False` and `require_explanation=True`; `00024` creates `open_box_correlation_policies`, `alert_events`, `storm_circuit_breakers` | `PARTIAL` | `CODE_PRESENT`, `CONTRACT_TESTED` | Zero LLM scope preserved; end-to-end deterministic storm correlation verification queued in `49-32` (`P57-05`) |

### ADR Summary Counts
- **Total ADRs:** `16` (`ADR-001`..`ADR-016`)
- **`[HUMAN REVIEW]` Security ADRs:** `5` (`ADR-001`, `ADR-002`, `ADR-008`, `ADR-012`, `ADR-015`) — all 5 remain open pending code-level security review / verification
- **ADR Extension Required:** `1` (`ADR-004` — must be extended with `49-18` lease-backed epoch fencing and split-brain prevention)
- **Superseded / Rejected ADRs:** `0`

---

## 4. Reconciliation Against the 8 TCO-First Rules (`07-HUMMINGBIRD-PHASE-49-IMPLEMENTATION-AND-TCO.md:88-97`)

| # | TCO-First Rule | Captured in Phase 48 ADR? | Current State on `b2fa4e1` | Classification | Evidence Labels | Required Phase 54–57 Action |
|---|---|---|---|---|---|---|
| 1 | **No mandatory Kafka in Lite mode** (durable local spool/WAL, bounded queues, batching, retries, replay) | Yes (`ADR-005`, `ADR-013`) | `values-lite.yaml:4-5,13,24` disables Kafka; `sink.go:74-88` accepts `lite`; `writer/main.go:27-31` exits on `lite`. **Gap:** `LiteSink` (`sink.go:188-228`) has no WAL/spool or retry; `flows_handler.go:49-114` is Kafka-only. | `PARTIAL` | `CODE_PRESENT`, `UNIT_TESTED` | `49-19` (`P54-03`): bounded durable WAL/spool + replay in `LiteSink` and Lite `FlowsWriter` path |
| 2 | **Contract parity across deployment profiles** (`lite` / `standard` / `distributed`) | Yes (`ADR-005`, `ADR-013`, `ADR-014`) | 17 schemas + `55/55` fixture tests pass; `GET /api/v1/workspace-status` (`api/app/routers/overview.py:419-426`) exists. **Gap:** no profile capability report or `LiteSink` vs `KafkaSink` fixture-parity CI test. | `PARTIAL` | `CODE_PRESENT`, `CONTRACT_TESTED` | `49-20`, `49-21` (`P54-04`) |
| 3 | **Edge reduction is configurable and loss-aware** | Yes (`ADR-004`, `ADR-007`) | `collectors/internal/netflow/flowagg.go:9-45` has bounded windowed aggregation (`DefaultMaxActiveFlows = 100000`, `DefaultFlushInterval = 10s`, overflow bucket). **Gap:** `snmptrap/listener.go` has **0** dedup hits; raw-preservation & bytes-saved metrics not yet reconciled. | `PARTIAL` | `CODE_PRESENT`, `UNIT_TESTED` | `49-16` (`P55-04`), `49-17` (`P55-05`), `49-30` (`P57-03`) |
| 4 | **WAN use is measurable and controllable** | Partial (`ADR-004`) | `collectors/internal/sitebuf/buffer.go:15-23` implements `64 MiB` / `4 MiB` `.rec` FIFO disk buffer. **Gap:** **0** hits for `gzip|compress|quota|tenant` in `sitebuf/buffer.go`. | `PARTIAL` | `CODE_PRESENT`, `UNIT_TESTED` | `49-15` (`P55-03`), `49-30` (`P57-03`) |
| 5 | **Storage cost is managed by lifecycle** (hot/warm/cold + benchmarked codecs) | Yes (`ADR-013`) | `00001_init_telemetry.sql:21-28,30-43` uses `Delta(8)+ZSTD(1)`, `Gorilla+ZSTD(1)`, 30d raw / 90d 1m TTL; `00003_flows.sql:29` uses 7d raw TTL; `flows_cold_archiver.go:14-45` writes `zstd` JSONL. **Gap:** **0** restore/read hits in `flows_cold_archiver.go`; no before/after codec benchmark. | `PARTIAL` | `CODE_PRESENT` | `49-22` (`P56-01`), `49-23` (`P56-02`) |
| 6 | **No mandatory paid cold-tier feature** (verify SeaweedFS edition/licensing) | Partial (`ADR-013`) | `values-lite.yaml:7-8` sets `seaweedfs.enabled: false`; `flows_cold_archiver.go:28-45` uses plain HTTP `PUT`. Licensing audit not yet documented in Phase 49 reports. | `UNVERIFIED` | `CODE_PRESENT` | `49-23` (`P56-02`): document Apache-2.0 SeaweedFS non-paid S3/Filer compliance |
| 7 | **Consistent hashing is not, by itself, HA** | **No (`ADR-004` gap)** | `collectors/internal/shard/consistent.go:28-100` adds vnode ring on top of `ring.go:7-27` modulo hash. **0** hits for `lease|fence|epoch` in `collectors/internal/shard/*.go`. | `CONFLICTING` | `CODE_PRESENT`, `UNIT_TESTED` | **Flagged ADR-004 extension (`49-18` / `P55-06`):** add lease-backed ownership, monotonic epoch fencing tokens, abrupt takeover, and partition self-fencing before advertising multi-collector HA |
| 8 | **Measure before optimizing** (no unmeasured `5x-10x` claims) | Yes (`ADR-005`, `ADR-013`) | No Phase 49 TCO harness or competitive comparison report exists yet (`docs/implementation/phase-49/` is newly created here). | `MISSING` | — | `49-28`..`49-31` (`P57-01`..`P57-04`) |

---

## 5. Open Decisions, Blockers & `[HUMAN REVIEW]` Gate Register

| ID | Item | Source | Owner / Phase | Status |
|---|---|---|---|---|
| **BLK-01** | **ADR-004 HA Fencing Extension (`49-18`):** Consistent hashing (`shard/consistent.go`) alone is not HA; requires approved ADR extension covering lease store, epoch fencing tokens, stateful `flowagg`/`snmptrap` transfer, and split-brain self-fencing. | `ADR-004:32-33`, Rule 7 | Phase 55 (`P55-06`) | Open — requires ADR extension before claiming HA |
| **BLK-02** | **Proto Envelope Sync (`ADR-008` / `ADR-014`):** `ingest.proto:16-29` fields `5..9`, `16..17` missing from `ingest.pb.go:25-40`; `envelope_adapter.go:107-119` stubbed behind `// TODO(buf-gen)`. Do **not** set `ENVELOPE_STRICT_MODE=true`. | `envelope_adapter.go:91-95` | Phase 54 (`P54-02`) | Open — `[HUMAN REVIEW]` on `tenant_id` derivation |
| **BLK-03** | **Durable `LiteSink` & Lite `FlowsHandler`:** Synchronous `LiteSink` lacks WAL/spool/retry; `FlowsHandler` is Kafka-only. | `sink.go:188-228`, `flows_handler.go:49-114` | Phase 54 (`P54-03`) | Open |
| **HR-01** | `ADR-001` SAML 2.0 XML-DSig replacement (`SEC-10`, remains disabled `503`). | `decision-log.md:14` | Existing / `P56-04` | `[HUMAN REVIEW]` Pending |
| **HR-02** | `ADR-002` Storage module S0 (`00019_storage_module_s0.sql`) & real Hitachi array validation. | `decision-log.md:15` | `P56-04` / external hardware | `[HUMAN REVIEW]` Pending |
| **HR-03** | `ADR-008` Authenticated `tenant_id` derivation & spoof rejection. | `decision-log.md:21`, `envelope_adapter.go:96-105` | `P54-02`, `P56-04` | `[HUMAN REVIEW]` Pending |
| **HR-04** | `ADR-012` Read-only CMDB/inventory SQL allowlist (`arbitrary_sql_forbidden=True`). | `decision-log.md:25`, `adapters.py:3-4` | `P56-04` | `[HUMAN REVIEW]` Pending |
| **HR-05** | `ADR-015` Ed25519 profile pack key rotation/revocation for air-gapped sites & SSRF guards. | `decision-log.md:28`, `loader.go:38-45` | `P55-01`, `P56-04` | `[HUMAN REVIEW]` Pending |
| **DOC-01** | Legacy `Hummingbird` naming remains in `07-HUMMINGBIRD-PHASE-49-IMPLEMENTATION-AND-TCO.md` and `ADR-002` (cosmetic only; codebase is rebranded to `Zenvora` in commits `5df9d94`..`37293af`). | `decision-log.md:15` | Non-blocking | Low |
