# ADR-003: Operating Modes & Coexist-to-Decommission Migration Wedge (`48-04`)

- **Status:** Accepted (architecture contract locked; runtime rollout queued in Phases 49–53)
- **Date:** 2026-12-16
- **Requirements:** `48-04`, `D-01`–`D-05`
- **Baseline:** `ad2a0f7` + Wave 1 audit (`docs/architecture/phase-48/current-architecture.md`, `gap-matrix.md`)

## Context

Zenvora targets replacing five overlapping enterprise monitoring/event tools — **ScienceLogic SL1**, **LogicMonitor**, **IBM SevOne**, **BigPanda**, and **Moogsoft** — at 5×–10× lower TCO. Enterprise operators rarely perform big-bang rip-and-replace cutovers because historical baselines, CMDB ownership, alert routing, and NOC runbooks are tightly coupled to the incumbent platform.

Today on disk, Zenvora already provides partial foundations for both direct collection and external aggregation:
- Direct host agent (`agent/crates/` — 5 crates) and Go agentless/site collectors (`collectors/internal/` — 14 packages, including `sitebuf/buffer.go:15-23` and `storagepacks/`).
- External vendor connectors (`connectors/{servicenow,dynatrace,manageengine}/`) normalizing via `connectors/canonical/models.py:1-60` and merging attributes with `connectors/resolution/precedence.py:8-29`.
- ClickHouse telemetry storage (`storage/clickhouse/migrations/00001_init_telemetry.sql:17-112`) and PostgreSQL RLS core (`storage/postgres/migrations/00001_init_core.sql:5-93`).

However, two gaps prevent safe side-by-side cutover today:
1. `proto/zenvora/ingest/v1/ingest.proto:10-21` lacks `source_instance_id`, `observed_at`, and `idempotency_key`.
2. `storage/postgres/migrations/00005_rca_resolution_enterprise.sql:18-28` keys `entity_source_records` on `(tenant_id, source_system, external_id)` without `source_instance_id`, and `connectors/resolution/precedence.py:8-13` uses hardcoded `DEFAULT_SOURCE_PRECEDENCE = ("servicenow", "dynatrace", "manageengine", "agent")` without freshness decay or migration cutover controls.

## Decision

1. Formalize **three first-class operating modes** selectable per tenant and per domain (compute, network, storage, apps, events):
   - **Standalone Mode:** Zenvora collects all telemetry directly via the Universal Rust Host Agent (`agent/`), Agentless/Site Collectors (`collectors/internal/`), and direct OTLP/PromRW/JSON push (`gateway/cmd/gateway/listeners.go:25-27`). No legacy monitoring vendor is required.
   - **Aggregation Mode:** Zenvora sits above existing platforms (ServiceNow CMDB, Dynatrace, ManageEngine, ScienceLogic SL1, LogicMonitor, IBM SevOne, BigPanda, Moogsoft), ingesting inventory, topology, metrics, and alert/event streams into the local canonical store (`PostgreSQL` + `ClickHouse`) for unified cross-domain views and deterministic correlation (`ai/correlation/engine.py:1-60`).
   - **Coexist Day 1 → Decommission Day 2 Mode (Migration Wedge):** A structured, domain-by-domain transition workflow:
     - **Day 1 (Coexist):** Ingest live signals from the incumbent tool *while* deploying Zenvora native collection (Agent, Universal Profile Packs, Trap/Syslog/Flow listeners) for the same domain.
     - **Parity Verification Gate:** Compare entity coverage, metric continuity, alert firing parity, and noise-reduction ratio over a defined soak window.
     - **Day 2 (Decommission):** Flip attribute-level authority policy from incumbent → Zenvora native, disable the incumbent poller/webhook connector, and retain **100% of locally stored ClickHouse history and PostgreSQL provenance records** after the vendor license/API is retired.
2. Require **dual-source deduplication during cutover**:
   - Canonical entity identity merges incumbent and native records via deterministic keys + `entity_source_records` (to be extended with `source_instance_id` in Phase 49).
   - Ingested alerts/events deduplicate on stable fingerprint keys and preserve both `source_system` and `source_instance_id` provenance so dual-fed alerts during coexistence do not create duplicate incidents.
3. Enforce **zero synchronous vendor API calls on normal UI read paths** in all three modes. All dashboards, topology views, and incident timelines read strictly from local PostgreSQL and ClickHouse.
4. Keep **external vendor integrations declarative and optional**: retiring a connector must never break entity IDs, historical `metrics_samples` / `metrics_1m` / `metrics_5m` / `metrics_1h` series, or closed incident timelines.

## Rejected Alternatives

| Alternative | Why Rejected |
|---|---|
| **Big-bang rip-and-replace only** | Unacceptable operational risk for enterprises running SL1, LogicMonitor, SevOne, BigPanda, or Moogsoft; blocks adoption until 100% feature parity is proven in production. |
| **Thin proxy / federated API query layer (Aggregation-only)** | Creates hard runtime coupling to legacy vendors, adds latency and rate-limit failures to UI reads, loses historical data when vendor licenses end, and fails the 5×–10× TCO reduction wedge. |
| **Separate database schema per operating mode** | Fragments UI, alerting, and correlation code paths; breaks smooth domain-by-domain transition from Aggregation to Standalone. |
| **Silent deletion of incumbent provenance on decommission** | Destroys auditability and breaks historical correlation/incident references (`audit_logs` immutability at `00005_rca_resolution_enterprise.sql:88-100`). |

## Consequences

- **Positive:** One canonical data model (`PostgreSQL` + `ClickHouse`) supports all three modes seamlessly, enabling phased per-domain retirement of SL1, LogicMonitor, SevOne, BigPanda, and Moogsoft.
- **Positive:** Customers retain full metric/event/incident history locally after turning off incumbent licenses, locking in the TCO savings immediately on Day 2.
- **Trade-off:** Requires additive schema evolution in Phase 49 (`source_instance_id`, `observed_at`, `idempotency_key` in `proto/zenvora/ingest/v1/ingest.proto:10-21` and `entity_source_records` in `00005_rca_resolution_enterprise.sql:18-28`).
- **Trade-off:** Attribute-level authority policies and freshness decay must replace the hardcoded `DEFAULT_SOURCE_PRECEDENCE` tuple in `connectors/resolution/precedence.py:8-13` (queued for Phase 53).
