# Phase 54: Phase 48 Handoff Baseline, Proto Envelope Completion, Durable Lite Spool & Vertical Slice Parity - Context

**Gathered:** 2026-12-18  
**Status:** Ready for planning  
**Baseline Commit:** `ad2a0f7`

<domain>
## Phase Boundary

Deliver Workstreams A, B, C, and E (`49-01`..`49-12`, `49-19`..`49-21`) from [07-HUMMINGBIRD-PHASE-49-IMPLEMENTATION-AND-TCO.md](file:///c:/Users/abhim/code_playground/Zenvora/ai-workspace/prompts/specs/07-HUMMINGBIRD-PHASE-49-IMPLEMENTATION-AND-TCO.md):
- Reconcile Phase 48 handoff (`ADR-001`..`ADR-016`, `verification-report.md`, `decision-log.md`) and the 8 TCO-first rules; inventory `ad2a0f7` + dirty working tree; build the contract-to-code traceability matrix and prioritized backlog (`docs/implementation/phase-49/{phase-48-handoff.md,repository-baseline.md,contract-to-code-matrix.md,implementation-backlog.md}`).
- Sync `proto/gen/go/zenvora/ingest/v1/ingest.pb.go` with additive `Envelope` fields `5..9` and `16..17` from `proto/zenvora/ingest/v1/ingest.proto:16-29`, wire getters in `gateway/internal/ingest/envelope_adapter.go:107-119`, and add bounded DLQ/quarantine & audited dry-run replay (`[HUMAN REVIEW]` on `tenant_id` derivation).
- Upgrade `LiteSink` (`gateway/internal/sink/sink.go:143-167`) with a bounded durable local WAL/spool, batching, jittered retry, and replay across ClickHouse outages, and add a Lite `writer.FlowsWriter` persistence path to `gateway/internal/ingest/flows_handler.go:49-114` so flows work without Kafka.
- Add validated `lite`/`standard`/`distributed` profile config & capability reporting to `GET /api/v1/workspace-status` (`api/app/routers/overview.py:419`) and CI contract-parity tests running identical fixtures through `LiteSink` and `KafkaSink` (`docs/implementation/phase-49/lite-profile-validation.md`).
- Verify and close wiring gaps across canonical entity identity (`00021`), observed-vs-inferred topology edges (`api/app/routers/topology.py`), attribute-level authority (`api/app/routers/authority.py`, `00025`), 4-timestamp freshness (`api/app/routers/sources_freshness.py`), and metric/log/event/alert normalization.
- Execute and verify the representative narrow vertical slice (1 Rust host agent + 1 Go agentless target + `connectors/servicenow/` initial/incremental sync, duplicate-delivery idempotency, and simulated source outage preserving local reads with `stale`/`unavailable` markers) in `docs/implementation/phase-49/vertical-slice-report.md`.

</domain>

<decisions>
## Implementation Decisions

- **D-54-01 (`events.pb.go` Panic Already Resolved; Sync `ingest.pb.go`):** `ai-workspace/fix_proto.py:111-125` already repaired `proto/gen/go/zenvora/ingest/v1/events.pb.go:231`, and uncached `go test -count=1 ./internal/sink/... ./internal/ingest/...` passes. The actual proto gap is that `ingest.proto:16-29` fields `5..9` and `16..17` are missing from `ingest.pb.go:25-40` and stubbed behind `// TODO(buf-gen)` in `envelope_adapter.go:107-119`. Regenerate via `buf generate` (or containerised `buf`) and wire getters without breaking `schema_version = 1` agents. — **Reversibility:** `costly` (published `proto3` field numbers `5..9`, `16..17` are locked per `ADR-014`).
- **D-54-02 (Durable Local WAL/Spool for `LiteSink` & Lite `FlowsHandler`):** `LiteSink` (`gateway/internal/sink/sink.go:143-167`) currently writes synchronously with no local spool/WAL, and `FlowsHandler` (`gateway/internal/ingest/flows_handler.go:49-114`) is Kafka-only while `storage/cmd/writer/main.go:26-29` exits on `QUEUE_BACKEND=lite`. Add a bounded local WAL/spool + jittered replay to `LiteSink` and a direct `writer.FlowsWriter` path to `FlowsHandler` when Kafka is absent, reusing `sitebuf` or a shared bounded disk spool pattern.
- **D-54-03 (Profile Capability Reporting via Existing `/api/v1/workspace-status`):** Reuse `GET /api/v1/workspace-status` (`api/app/routers/overview.py:419`) rather than inventing a new parallel status endpoint to report `lite`/`standard`/`distributed` profile, enabled/disabled capabilities, and topology limits.
- **D-54-04 (Preserve Uncommitted Phases 42–53 & No Auto-Commit):** Working tree has `529` modified/untracked entries on top of `ad2a0f7`. Never reset, stash, reformat unrelated code, or run `git commit` without explicit human approval.
- **D-54-05 (No New AI/LLM & Strict Evidence Labeling):** Zero new AI/LLM features. Classify every capability as `VERIFIED_EXISTING`, `PARTIAL`, `UNVERIFIED`, `MISSING`, `CONFLICTING`, or `NOT_APPLICABLE`, and use the 9 evidence labels (`CODE_PRESENT`, `UNIT_TESTED`, `CONTRACT_TESTED`, `INTEGRATION_TESTED`, `SIMULATED`, `REAL_SYSTEM_TESTED`, `LOAD_TESTED`, `SECURITY_REVIEWED`, `PRODUCTION_VALIDATED`) without substitution.

### Agent Discretion
- Exact file layout of the gateway Lite WAL/spool package (e.g., `gateway/internal/sink/spool.go`) and DLQ/replay helper.
- Exact structure of `docs/implementation/phase-49/*.md` deliverables within the spec's required sections.

</decisions>

<canonical_refs>
## Canonical References

- `AGENTS.md` — Multi-tenancy, `SEC-11`, `SEC-15`, bounded resources, `[HUMAN REVIEW]` gates.
- `ai-workspace/prompts/specs/07-HUMMINGBIRD-PHASE-49-IMPLEMENTATION-AND-TCO.md` — Work packages `49-01`..`49-12`, `49-19`..`49-21`.
- `docs/architecture/phase-48/verification-report.md` & `docs/architecture/phase-48/decision-log.md` — Phase 48 sign-off and `ADR-001`..`ADR-016`.
- `proto/zenvora/ingest/v1/ingest.proto` & `gateway/internal/ingest/envelope_adapter.go` — Additive `Envelope` fields and N-2 adapter.
- `gateway/internal/sink/sink.go` & `gateway/internal/ingest/flows_handler.go` — `LiteSink` and `FlowsHandler`.
- `api/app/routers/overview.py`, `topology.py`, `authority.py`, `sources_freshness.py` — Local-first control plane routers.

</canonical_refs>

<code_context>
## Existing Code Insights

- `gateway/internal/sink/sink.go:66-78`: `QUEUE_BACKEND=lite` already maps to `NewLiteSink`, matching `deploy/helm/zenvora/values-lite.yaml:12,25`.
- `storage/cmd/writer/main.go:25-29`: Exits cleanly when `QUEUE_BACKEND` is `lite` or `none`.
- `tests/contracts/test_phase48_conformance.py`: `55` conformance tests across `17` JSON Schemas in `contracts/v1/` and `47` fixtures in `tests/contracts/fixtures/v1/`.

</code_context>

<specifics>
## Specific Ideas

- Run identical contract fixtures through `LiteSink` and `KafkaSink` in CI to enforce Lite/Distributed parity (`49-21`).

</specifics>

<deferred>
## Deferred Ideas

- Shared agentless runtime consolidation, Site Collector packaging/WAN spool, NetFlow/trap edge reduction, and fenced HA → **Phase 55**.
- ClickHouse codec/TTL benchmarks, archive restore, query budgets, security tests, and ops runbooks → **Phase 56**.
- TCO benchmark harness, competitive comparison, 17-scenario E2E matrix, and final Phase 49 completion report → **Phase 57**.

</deferred>
