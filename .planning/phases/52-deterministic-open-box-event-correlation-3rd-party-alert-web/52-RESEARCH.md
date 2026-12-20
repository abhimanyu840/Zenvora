# Phase 52: Deterministic Open-Box Event Correlation, 3rd-Party Alert Webhook Catalog, Enrichment & Storm Suppression Engine — Research

**Researched:** 2026-12-17
**Domain:** Stateful Alert Ingestion, Webhook Normalization, Deterministic Open-Box Correlation, Storm Suppression (BigPanda & Moogsoft replacement)
**Baseline Commit:** `ad2a0f7`
**Confidence:** HIGH (architecture contracts, schemas, and core Python/Postgres primitives already locked in `ADR-016` and `contracts/v1/`)

---

## Summary

Phase 52 operationalizes `ADR-016` (`48-10b`, `D-03`) to replace BigPanda and Moogsoft workflows with a **deterministic, auditable, open-box event correlation and storm suppression pipeline**. Unlike Phase 48's design-only canon, the repository already contains the exact v1 JSON Schemas (`contracts/v1/alert-event.v1.schema.json` and `contracts/v1/open-box-correlation-policy.v1.schema.json`), positive/negative conformance fixtures (`tests/contracts/fixtures/v1/`), and a working baseline correlation engine (`ai/correlation/engine.py:1-322`) that performs 5-minute window + 2-hop undirected PostgreSQL recursive CTE BFS.

The primary gap is that `ai/correlation/engine.py` is currently **stateless** (`AlertFiring` has no `fingerprint`, `external_alert_id`, `source_instance_id`, `status`, `flapping_state`, `suppression_state`, `original_severity`, or `original_payload_json`), has **no inbound 3rd-party alert webhook catalog** (`alerts.py` `webhook_targets` is outbound-only), performs **no ingest-time entity/CMDB label enrichment**, and lacks **flapping, maintenance-window, parent-down, or storm circuit-breaker suppression**.

**Primary recommendation:** Implement the Phase 52 runtime in `ai/correlation/` + `api/app/routers/` + `storage/postgres/migrations/00024_phase52_event_correlation.sql` as a **6-stage deterministic pipeline** (Normalize -> Deduplicate -> Enrich -> Suppress -> Open-Box Correlate -> Incident + `correlation_explanation`), gated behind `OPEN_BOX_CORRELATION_MODE=shadow|active|off` for safe 14-day shadow comparison against `correlate_alert_firing`, with `audit.llm_enabled = false` hard-enforced.

---

## Project Constraints (from `AGENTS.md`)

- **Multi-tenancy everywhere:** Every new Postgres table (`alert_events`, `webhook_endpoints`, `correlation_policies`, `alert_flapping_state`, `storm_circuit_breakers`), API endpoint, and cache key must enforce `tenant_id` with `ENABLE` + `FORCE ROW LEVEL SECURITY` and `zenvora_app` grants.
- **Strict `tenant_id` derivation:** Derive `tenant_id` solely from verified auth/token/webhook-endpoint credentials (`endpoint_id` + HMAC/bearer lookup under RLS or verified `AuthContext`), never trusting payload `tenant_id` claims.
- **Bounded resources:**
  - `original_payload_json` capped at `<= 16,384` bytes (`alert-event.v1.schema.json:218-222`), with secrets redacted before persistence.
  - Inbound webhook HTTP body capped at `<= 1 MiB` (or `<= 16 MiB` max JSON body per `AGENTS.md` / `gateway/internal/jsoningest/handler.go:22`).
  - Enrichment labels capped at `<= 16` keys and `<= 128` bytes/value (`AGENTS.md`, `alert-event.v1.schema.json:150-158`).
  - `max_alerts_per_incident` bounded (`2..10000`, `open-box-correlation-policy.v1.schema.json:235-239`), plus rate-bounded storm circuit breaker.
- **AI discipline:** Deterministic topology/ML correlation first; `audit.llm_enabled` MUST be `false` (`open-box-correlation-policy.v1.schema.json:166-170`). Downstream PII-masked LLM summarization (`ai/llm/explainer.py`) remains strictly separate.
- **Secret handling:** Webhook signing secrets (`hmac_secret_ref` / `bearer_token_ref`) must be stored as pointer-only `secret_ref` values validated by `api/app/secrets.py:17-64` (`validate_secret_ref`), never inline plaintext secrets.
- **Security human-review gate (`[HUMAN REVIEW]`):** Inbound webhook auth/HMAC verification, Postgres RLS policies + `zenvora_app` grants, RBAC permission additions in `api/app/rbac.py`, and tenant-scoped endpoints require `[HUMAN REVIEW]` gates.
- **Honest reporting:** Run actual `pytest` / `ruff` / `vitest` commands and report exact outputs.

---

## Architectural Responsibility Map

| Capability | Primary Tier | Secondary Tier | Rationale |
|---|---|---|---|
| **3rd-Party Webhook Auth, Replay Guard & Normalization** | API / Backend (`api/app/routers/webhooks_alerts.py`) | Database (`webhook_endpoints`) | External SaaS/on-prem tools (Datadog, PagerDuty, Alertmanager, Dynatrace, SolarWinds, Zabbix, Nagios) push HTTP POSTs to tenant-scoped endpoints; FastAPI verifies HMAC/bearer, derives `tenant_id` from verified endpoint record, bounds body size, and normalizes to `AlertEvent`. |
| **Deduplication, Enrichment & Storm Suppression** | API / Backend (`ai/correlation/pipeline.py`) | Database (`alert_events`, `entities`, `maintenance_windows`, `host_metadata`) | Stateful fingerprint upsert, entity/CMDB label lookup, maintenance window check, flapping state machine, and parent-down BFS require transactional Postgres reads/writes under `app.tenant_id` RLS. |
| **Open-Box Deterministic Correlation** | API / Backend (`ai/correlation/engine.py`) | Database (`incidents`, `incident_alerts`, `entity_relationships`, `correlation_policies`) | Priority-ordered rule evaluation (`tags_only`, `topology_only`, `tags_and_topology`, `tags_or_topology`) with parameterized `K`-hop BFS (`0..4`) and `W`-second window (`30..86400`), producing mandatory `correlation_explanation`. |
| **1st-Party Alert Evaluator Integration** | API / Backend (`api/app/evaluator.py`) | — | Existing `evaluator.py:519` calls `correlate_alert_firing`; routes 1st-party ClickHouse threshold firings into the same unified `AlertEvent` pipeline. |
| **Policy & Catalog Management + Explainability UI** | API / Backend (`api/app/routers/correlation_policies.py`) | Browser / Client (`ui/packages/mfe-incidents`, `mfe-alerts`) | Operator-editable rules, webhook endpoint catalog CRUD, and `correlation_explanation` audit display. |

---

## 1. Existing Codebase State & Reusable Primitives

All claims below are verified from files read in this session:

| Subsystem | File & Line Citation | What Exists Today | How Phase 52 Reuses / Extends It |
|---|---|---|---|
| **Locked Contracts** | `contracts/v1/alert-event.v1.schema.json:1-224` | JSON Schema 2020-12 for `AlertEvent` (`schema_version: "1.0.0"`, `fingerprint`, `external_alert_id`, `status` enum, `severity`/`original_severity`, `flapping_state`, `suppression_state`, `enrichment` `<=16` labels / `<=128B`, `correlation_explanation`, `timestamps`, `original_payload_json <= 16384`). | Use as exact Pydantic v2 validation contract and conformance target. |
| **Locked Policy Schema** | `contracts/v1/open-box-correlation-policy.v1.schema.json:1-243` | JSON Schema 2020-12 for `OpenBoxCorrelationPolicy` (`deduplication`, `enrichment`, `suppression.{flapping, maintenance_window_check, parent_down}`, `correlation_rules[]`, `audit.{require_explanation: true, llm_enabled: false}`). | Use as exact Pydantic v2 schema for policy CRUD & runtime evaluation. |
| **ADR & Design Doc** | `docs/adr/ADR-016-deterministic-open-box-event-correlation.md:1-55`, `docs/architecture/phase-48/open-box-event-correlation.md:1-68` | Locked 6-stage pipeline, lifecycle transitions, storm controls, and upgrade path from `ai/correlation/engine.py`. | Authoritative architectural spec for Phase 52. |
| **Correlation Engine** | `ai/correlation/engine.py:16-322` | `AlertFiring` (`lines 16-28`), `find_two_hop_neighborhood` recursive Postgres CTE (`lines 44-86`), `_resolve_entity_id` (`lines 89-105`), `correlate_alert_firing` (`lines 145-300`, hardcoded `window_seconds=300` and `n.hop < 2`). | Parameterize `find_two_hop_neighborhood` -> `find_k_hop_neighborhood(cur, entity_id, max_hops, min_edge_confidence, preferred_provenance_kinds)`; wrap/upgrade `correlate_alert_firing` with shadow mode. |
| **1st-Party Evaluator** | `api/app/evaluator.py:20,508-526` | Imports `AlertFiring, correlate_alert_firing` and dispatches 1st-party ClickHouse rule firings. | Route `AlertFiring` into the new stateful `AlertEvent` pipeline while preserving `EvaluatedIncident` return contract. |
| **Outbound Webhooks & Silences** | `api/app/routers/alerts.py:170-230,810-1040,1360-1434`, `00003_alerting_extensions.sql:20-39` | `webhook_targets` (outbound Slack/Teams/webhook/email) and `alert_silences` (tenant-scoped manual silences). **Zero** inbound 3rd-party alert webhook ingestion endpoints exist. | Reuse `alert_silences` for `manual_silence` suppression check; add separate `webhook_endpoints` table for **inbound** 3rd-party alert webhooks. |
| **Maintenance Windows & Host Tags** | `storage/postgres/migrations/00010_host_maintenance_and_metadata.sql:2-59` | `maintenance_windows` (`target_type IN ('host','group','tag')`, `starts_at`, `ends_at`, `cancelled_at`) and `host_metadata` (`tags JSONB`, `group_name`, `owner`) with `FORCE ROW LEVEL SECURITY`. | Query active `maintenance_windows` (`cancelled_at IS NULL AND now() BETWEEN starts_at AND ends_at`) for `maintenance_window` suppression; read `host_metadata.tags` + `entities.attributes` for enrichment. |
| **Source Instances & Provenance** | `storage/postgres/migrations/00021_canonical_source_instances_provenance.sql:8-33` | `source_instances` (`id`, `tenant_id`, `instance_key`, `source_type`, `secret_ref`, `health_status`, `labels`) with `FORCE ROW LEVEL SECURITY`. | Link `webhook_endpoints` and `alert_events` to `source_instances(id)` so multi-instance 3rd-party tools (e.g. `dynatrace-eu` vs `dynatrace-us`) are cleanly isolated. |
| **Incidents & Evidence** | `00001_init_core.sql:107-117`, `00004_topology_correlation.sql:2-18`, `00012_problems_u9.sql:4-89` | `incidents`, `incident_alerts` (`hop_distance`, `correlation_reason`), `incident_status_history`. | Extend `incident_alerts` (or join `alert_events`) with `alert_event_id` and `correlation_explanation` JSONB; record correlation decisions in `incident_status_history`. |
| **Dynatrace Mapper & Entity Resolution** | `connectors/dynatrace/mapper.py:37-44`, `connectors/canonical/models.py:12-56`, `connectors/resolution/service.py:44-60` | Severity map (`AVAILABILITY` -> `critical`), `normalize_fqdn`, `normalize_ip`, `EntityResolutionService`. | Reuse `normalize_fqdn` / `normalize_ip` for deterministic host/entity lookup during webhook normalization. |
| **Security & Secrets** | `api/app/secrets.py:17-64`, `api/app/rbac.py:12-89`, `api/app/auth.py:42-50` | `validate_secret_ref`, `require_permission`, `AuthContext`. | Use `validate_secret_ref` for webhook `hmac_secret_ref`/`bearer_token_ref`; add `webhooks:read`/`alerts:write` RBAC checks on management routes. |
| **Gateway JSON Ingest** | `gateway/internal/jsoningest/handler.go:20-95` | Go HTTP JSON push handler (`:4318`, `DefaultMaxJSONBytes = 16 MiB`, `budget.Limiter`). | Reference pattern for body-size caps and per-tenant rate limiting; webhook catalog lives in `api/` (FastAPI) where Postgres RLS + correlation engine reside. |
| **Migration Pattern** | `storage/postgres/migrations/00023_phase51_flow_policies.sql:1-89` | Latest migration (`00023`); additive DDL, `GRANT ... TO zenvora_app`, `ENABLE` + `FORCE ROW LEVEL SECURITY` using `nullif(current_setting('app.tenant_id', true), '')::uuid`. | Next migration is `00024_phase52_event_correlation.sql`. |

---

## 2. 3rd-Party Alert Webhook Catalog

### 2.1 Endpoint & Tenant Derivation Design (`[HUMAN REVIEW]`)

- **Inbound URL pattern:** `POST /api/v1/webhooks/alerts/{source_type}/{endpoint_id}`
  - `endpoint_id` is a UUID referencing `webhook_endpoints(id)`.
  - **Strict `tenant_id` derivation:** Look up `webhook_endpoints` by `id = endpoint_id` (using a `SECURITY DEFINER` lookup function mirroring `00002_auth_token_lookup.sql` or `resolve_webhook_endpoint(endpoint_id)` that returns `(tenant_id, source_instance_id, source_type, auth_mode, secret_ref, enabled)` without trusting any `tenant_id` header or JSON body field). Then immediately `SET LOCAL app.tenant_id = '<verified_tenant_id>'` for all subsequent RLS queries.
  - **Reject payload `tenant_id` spoofing:** If the incoming JSON contains a `tenant_id` field that differs from the verified endpoint `tenant_id`, reject with `403 Forbidden` (or log & reject per strict mode).
- **Authentication & Replay Protection (`auth_mode`):**
  1. `hmac_sha256`: Constant-time `hmac.compare_digest` over raw request bytes (or `<timestamp>.<raw_body>` when timestamp header is present, e.g., PagerDuty `X-PagerDuty-Signature` v1, Datadog `DD-WEBHOOK-SIGNATURE`, or generic `X-Zenvora-Signature-256: sha256=<hex>`). Enforce optional replay window (`<= 300s`) when timestamp header is provided.
  2. `bearer`: Constant-time comparison against resolved `secret_ref` (or SHA-256 token hash) in `Authorization: Bearer <token>`.
  3. `basic`: Constant-time comparison for tools like Prometheus Alertmanager / Nagios / SolarWinds that only support HTTP Basic Auth.
  - **Secret resolution:** `secret_ref` validated via `validate_secret_ref()` (`api/app/secrets.py:17-64`), resolved at runtime from Vault/env (`env:ZENVORA_*` or `vault://*`). Never store plaintext secrets in `webhook_endpoints`.
- **Bounded Payload Size & Redaction:**
  - Read raw body with streaming byte cap **`MAX_WEBHOOK_BODY_BYTES = 1_048_576` (1 MiB)** (return `413 Payload Too Large` before `json.loads` if exceeded).
  - Before storing `original_payload_json` on `alert_events`, redact sensitive keys (`token`, `secret`, `password`, `api_key`, `authorization`) and truncate/serialize deterministically to `<= 16,384` bytes (`alert-event.v1.schema.json:218-222`).

### 2.2 Per-Source Normalizer Catalog (8 Built-in Templates)

Each normalizer is a pure Python function `(payload: dict[str, Any], headers: Mapping[str, str], ctx: WebhookContext) -> list[NormalizedAlertInput]` returning 1..N normalized alerts (e.g., Alertmanager sends `alerts[]` array; PagerDuty v3 sends `event`; Datadog/Dynatrace/SolarWinds/Zabbix/Nagios/Generic JSON send single or batched objects):

| `source_type` | External ID Field | Status Mapping (`firing` / `resolved` / `acknowledged`) | Severity Mapping (`original_severity` -> `info`/`warning`/`minor`/`major`/`critical`/`cleared`) | Host / Entity Extraction |
|---|---|---|---|---|
| `datadog` | `id` or `alert_id` | `alert_transition` (`Triggered`->`firing`, `Recovered`->`resolved`, `No Data`->`firing`) | `priority` / `alert_type` (`error`->`critical`, `warning`->`warning`, `info`->`info`, `success`->`cleared`) | `hostname` / `tags` (`host:*`, `env:*`, `service:*`) |
| `pagerduty` | `event.data.id` (v3) / `messages[].incident.id` (v2) | `event.event_type` (`incident.triggered`->`firing`, `incident.acknowledged`->`acknowledged`, `incident.resolved`->`resolved`) | `event.data.urgency` (`high`->`critical`, `low`->`warning`) + `priority.summary` | `event.data.service.summary`, `custom_details.host` |
| `prometheus_alertmanager` | `fingerprint` (per `alerts[]` item) | `item.status` (`firing`->`firing`, `resolved`->`resolved`) | `item.labels.severity` (`critical`/`page`->`critical`, `warning`->`warning`, `info`->`info`) | `item.labels.instance` (strip `:port` -> `normalize_fqdn`/`normalize_ip`), `item.labels.host` |
| `dynatrace` | `ProblemID` / `PID` | `State` (`OPEN`->`firing`, `RESOLVED`->`resolved`) | `ProblemSeverity` (`AVAILABILITY`/`ERROR`/`RESOURCE_CONTENTION`->`critical`, `PERFORMANCE`->`warning`, `INFO`->`info`) | `ImpactedEntity` / `ImpactedEntities[].name` |
| `solarwinds` | `AlertObjectID` / `IncidentId` | `Status` / `State` (`Active`/`Triggered`->`firing`, `Acknowledged`->`acknowledged`, `Cleared`/`Reset`->`resolved`) | `Severity` (`Critical`->`critical`, `Serious`->`major`, `Warning`->`warning`, `Informational`->`info`) | `NodeName`, `IPAddress` (`normalize_ip`) |
| `zabbix` | `event_id` / `trigger_id` | `event_status` (`PROBLEM`/`1`->`firing`, `OK`/`0`->`resolved`, `ACKNOWLEDGED`->`acknowledged`) | `event_severity` (`Disaster`/`5`->`critical`, `High`/`4`->`major`, `Average`/`3`->`warning`, `Warning`/`2`->`minor`, `Info`/`1`->`info`) | `host_name`, `host_ip` |
| `nagios` | `host_name + ":" + service_desc` or `notification_id` | `state_type` / `state` (`CRITICAL`/`WARNING`/`DOWN`->`firing`, `OK`/`UP`/`RECOVERY`->`resolved`) | `state` (`CRITICAL`/`DOWN`->`critical`, `WARNING`->`warning`, `UNKNOWN`->`minor`, `OK`/`UP`->`cleared`) | `host_name`, `host_address` |
| `generic_json` | `external_alert_id` or `id` or `alert_id` | `status` (`firing`/`open`/`triggered`->`firing`, `acknowledged`/`ack`->`acknowledged`, `resolved`/`ok`/`closed`->`resolved`) | `severity` (`info`/`warning`/`minor`/`major`/`critical`/`cleared`) | `host_id` / `host` / `entity_id` / `labels` |

---

## 3. Deterministic Open-Box Event Correlation Engine

Per `ADR-016` and `open-box-correlation-policy.v1.schema.json`:

### 3.1 Priority-Ordered Rule Evaluation
1. Load active `OpenBoxCorrelationPolicy` for `tenant_id` (falling back to conservative built-in default matching `ai/correlation/engine.py`: `window_seconds=300`, `max_hops=2`, `match_mode="topology_only"`, `min_edge_confidence=0.0`, `max_alerts_per_incident=500`).
2. Sort enabled `correlation_rules` by `priority ASC, rule_id ASC` (deterministic tie-break).
3. For an incoming non-suppressed `AlertEvent` (`status == 'firing'`):
   - **Topology neighborhood (when `match_mode` involves topology):** Execute parameterized recursive Postgres CTE `find_k_hop_neighborhood(cur, entity_id, max_hops, min_edge_confidence, preferred_provenance_kinds)` returning `{entity_id: (hop_distance, entity_path[])}`.
     - Enforces `n.hop < max_hops` (`0..4`), `r.confidence >= min_edge_confidence`, and optional `r.source = ANY(preferred_provenance_kinds)`.
   - **Candidate open incidents:** Query `incidents` where `status = 'open'`, `updated_at >= observed_time - interval 'W seconds'`, and `alert_count < rule.max_alerts_per_incident`:
     - `topology_only`: `root_cause_entity_id` or any `incident_alerts.entity_id` in `neighborhood` (or `host_id` match).
     - `tags_only`: All `rule.equality_tags` keys present and equal between incoming `AlertEvent.enrichment.labels` and candidate incident's `correlation_tags` / root alert labels.
     - `tags_and_topology`: Both `equality_tags` match AND `neighborhood` match.
     - `tags_or_topology`: Either `equality_tags` match OR `neighborhood` match.
   - **First matching rule wins** (deterministic). Attach `AlertEvent` to the matching `incident_id` (updating `incidents.updated_at`, `incidents.severity = _max_severity(...)`, `incidents.alert_count += 1`), or create a new `incident` with `reason = "root_alert"`.
4. **Mandatory `correlation_explanation` JSONB** on every `AlertEvent` and `incident_alerts` row:
   - `rule_id`, `rule_version`, `matched_tags` (`["site=dc-eu-1", "env=prod"]`), `hop_distance` (`0..6`), `window_seconds`, `reason` (`root_alert` | `same_host_window` | `tag_equality_window` | `time_window_k_hop` | `tag_and_topology_window` | `parent_down_grouped`), and `matched_entity_path` (UUID list).
   - `audit.require_explanation = true` and `audit.llm_enabled = false` are **schema-locked constants** (`open-box-correlation-policy.v1.schema.json:165-170`).

### 3.2 Shadow-Mode Migration (`migration-adoption-plan.md:45`)
- Gate cutover via `OPEN_BOX_CORRELATION_MODE` (`off` | `shadow` | `active`, default `active` for new webhook ingestion, `shadow` optional for 1st-party `evaluator.py` during rollout).
- In `shadow` mode, `evaluator.py` still creates incidents via legacy `correlate_alert_firing`, while also running the Open-Box pipeline in dry-run and logging structured diffs (`legacy_incident_id` vs `open_box_incident_id`, `rule_id`, `reason`).

---

## 4. Alert Enrichment & Storm Suppression Engine

### 4.1 Deduplication & Lifecycle Transitions
- **Deterministic fingerprint:** `sha256` over policy `fingerprint_fields` (default `["source_instance_id", "external_alert_id", "entity_id"]`), scoped by `tenant_id`.
- **Upsert behavior:**
  - If an active (`firing` / `acknowledged` / `suppressed`) `alert_events` row exists with `(tenant_id, source_instance_id, fingerprint)`: increment `dedup_count += 1`, update `last_seen_at`, preserve `original_payload_json` (or update latest), and mark transition as `deduplicated` (no new incident created).
  - If incoming `status == 'resolved'`: transition active `alert_events` row to `resolved`, record `resolved_at`, and if all `alert_events` in the linked `incident_id` are `resolved`/`auto_closed`, optionally auto-resolve the incident (configurable, audited in `incident_status_history`).
  - If incoming `status == 'firing'` and a prior `resolved` row exists within `reopen_window_seconds`: reopen or create new `alert_event_id` and record transition for flapping detection.

### 4.2 Ingest-Time Enrichment
- Resolve `entity_id` via `entities` (`external_id`, `name`, or normalized FQDN/IP from `connectors/canonical/models.py:15-56`).
- Merge bounded labels (`<= 16` keys, `<= 128` bytes/value) from:
  1. Incoming webhook/alert labels
  2. `entities.attributes` (`env`, `site`, `owner_team`, `business_service`, `service`)
  3. `host_metadata.tags` + `host_metadata.group_name` + `host_metadata.owner` (`00010_host_maintenance_and_metadata.sql:18-34`)
- Populate `enrichment.enrichment_source_ids` for full provenance.

### 4.3 Storm Suppression Controls (4 Deterministic Gates)
Evaluated in fixed order before correlation:
1. **`maintenance_window`:** Query `maintenance_windows` (`00010_host_maintenance_and_metadata.sql:2-13`) where `tenant_id = :tid`, `cancelled_at IS NULL`, `now() BETWEEN starts_at AND ends_at`, matching `target_type = 'host'` (`target_value = host_id`), `'group'` (`host_metadata.group_name`), or `'tag'` (`key=val` in `enrichment.labels`). Suppress if `severity <= policy.suppression.maintenance_window_check.suppress_severity_max`.
2. **`manual_silence`:** Check active `alert_silences` (`api/app/routers/alerts.py:682`) matching `(rule_id, host_id)`.
3. **`flapping_dampened`:** Track state transitions (`firing <-> resolved`) in `alert_flapping_state` (sliding `window_seconds` `60..3600`). When `transition_count >= enter_transition_count` (`2..50`), set `flapping_state = 'flapping'` and `suppression_state = {suppressed: true, reason: 'flapping_dampened'}` until `exit_stable_seconds` (`60..7200`) elapses with zero transitions (`flapping_state = 'recovered'`).
4. **`parent_down`:** Traverse upstream `entity_relationships` up to `max_parent_hops` (`1..4`) filtered by `confidence >= min_edge_confidence` and `relationship_type = ANY(relationship_types)`. If an ancestor entity has an active `firing` critical/major alert, mark child alert `suppressed` with `reason = 'parent_down'` and `suppressed_by_entity_id = ancestor_id` (and optionally group under parent's incident with `correlation_explanation.reason = 'parent_down_grouped'`).

### 4.4 Rate-Bounded Storm Circuit Breaker
- Per-tenant / per-`source_instance_id` sliding-window counter (in-memory token bucket / Valkey or Postgres `storm_circuit_breakers` state):
  - If raw incoming alert rate exceeds `max_events_per_minute` (e.g., default `5,000/min` per tenant, configurable), trip circuit breaker into `storm_dampening` mode: continue deduplicating/updating counts for known fingerprints, cap new incident creation per minute (`max_incidents_per_minute`), and emit a single platform meta-alert (`"Alert storm circuit breaker active for source_instance_id=..."`) so operators are never blinded or OOM'd.

---

## 5. Postgres Schema (`00024_phase52_event_correlation.sql`), FastAPI Routers & Touchpoints

### 5.1 Additive Migration `00024_phase52_event_correlation.sql` (`[HUMAN REVIEW]`)
Strictly additive (`-- +goose Up` / `-- +goose Down`), zero edits to `00001..00023`:
- **`webhook_endpoints`**: `id`, `tenant_id`, `source_instance_id` (FK `source_instances`), `source_type`, `name`, `auth_mode` (`hmac_sha256` | `bearer` | `basic`), `secret_ref` (pointer-only), `enabled`, `allowed_ips` (`TEXT[]`), `created_at`, `updated_at`.
  - Plus `SECURITY DEFINER` function `resolve_webhook_endpoint(p_endpoint_id UUID)` (granted to `zenvora_app`, mirroring `00002_auth_token_lookup.sql`) so unauthenticated inbound webhook POSTs can verify endpoint existence & derive `tenant_id` before setting `app.tenant_id`.
- **`open_box_correlation_policies`**: `id`, `tenant_id`, `version`, `name`, `enabled`, `policy_json` (`JSONB` validated against `open-box-correlation-policy.v1.schema.json`), `updated_by`, `created_at`, `updated_at`.
- **`alert_events`**: `id` (`alert_event_id`), `tenant_id`, `source_instance_id`, `fingerprint`, `external_alert_id`, `source_type`, `entity_id`, `host_id`, `rule_id`, `metric_name`, `metric_value`, `threshold`, `status`, `severity`, `original_severity`, `title`, `summary`, `dedup_count`, `flapping_state`, `suppression_state` (`JSONB`), `enrichment` (`JSONB`), `incident_id` (FK `incidents`), `correlation_explanation` (`JSONB`), `source_event_time`, `observed_time`, `collected_time`, `ingested_time`, `last_seen_at`, `resolved_at`, `original_payload_json` (`TEXT` check `octet_length <= 16384`).
  - Partial unique index on `(tenant_id, source_instance_id, fingerprint) WHERE status IN ('firing', 'acknowledged', 'suppressed')` for atomic fingerprint deduplication.
- **`alert_flapping_state`**: `tenant_id`, `source_instance_id`, `fingerprint`, `transition_count`, `window_started_at`, `last_transition_at`, `flapping_state`, `stable_since`, `PRIMARY KEY (tenant_id, source_instance_id, fingerprint)`.
- **Additive columns on `incidents` / `incident_alerts`**:
  - `incidents`: `alert_count INTEGER NOT NULL DEFAULT 1`, `correlation_tags JSONB NOT NULL DEFAULT '{}'::jsonb`.
  - `incident_alerts`: `alert_event_id UUID REFERENCES alert_events(id) ON DELETE SET NULL`, `correlation_explanation JSONB`.
- **Security:** `GRANT SELECT, INSERT, UPDATE, DELETE ON ... TO zenvora_app;` + `ALTER TABLE ... ENABLE ROW LEVEL SECURITY; ALTER TABLE ... FORCE ROW LEVEL SECURITY;` with `tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid` on every new table.

### 5.2 FastAPI Routers & RBAC (`api/app/routers/` & `api/app/rbac.py`)
- **`api/app/routers/webhooks_alerts.py`**:
  - `POST /api/v1/webhooks/alerts/{source_type}/{endpoint_id}` — inbound 3rd-party webhook receiver (HMAC/bearer/basic verified, 1 MiB cap, normalizer catalog, feeds 6-stage pipeline).
  - `GET /api/v1/webhooks/alerts/catalog` — returns supported `source_type` templates & sample payloads (`webhooks:read` / `alerts:read`).
  - `GET/POST/PATCH/DELETE /api/v1/webhooks/alerts/endpoints` — CRUD for inbound webhook endpoints (`webhooks:read` / `webhooks:write`, `validate_secret_ref` enforced).
- **`api/app/routers/correlation_policies.py`**:
  - `GET/PUT /api/v1/correlation/policy` — get/update tenant `OpenBoxCorrelationPolicy` (`alerts:read` / `alerts:write`, enforces `audit.llm_enabled == False` and `audit.require_explanation == True`).
  - `POST /api/v1/correlation/policy/dry-run` — deterministic replay/simulation against recent `alert_events` returning what would group & why.
  - `GET /api/v1/correlation/events` & `GET /api/v1/correlation/events/{alert_event_id}` — inspect `AlertEvent` lifecycle, `suppression_state`, `enrichment`, and `correlation_explanation`.
- **Register both routers** in `api/app/main.py:59-82`.
- **UI touchpoint (optional/lightweight):** `ui/packages/mfe-incidents/src/ProblemDetailView.tsx` can render `correlation_explanation` badges (`rule_id`, `hop_distance`, `matched_tags`) when present on `incident_alerts` API responses.

---

## 6. Recommended Plan Decomposition

### Tracer-First Vertical Slice & Wave Structure

- **Wave 1 — Foundations: Schema, Stateful Models & Webhook Catalog (`[HUMAN REVIEW]` on Migration + RBAC + Webhook Auth)**
  - **Plan 52-01 (`[HUMAN REVIEW]`):** Postgres migration `00024_phase52_event_correlation.sql` (`webhook_endpoints`, `open_box_correlation_policies`, `alert_events`, `alert_flapping_state`, `resolve_webhook_endpoint`, `FORCE ROW LEVEL SECURITY`, `zenvora_app` grants) + RBAC permissions (`webhooks:read` if needed) in `api/app/rbac.py`.
  - **Plan 52-02:** Pure-Python `AlertEvent` & `OpenBoxCorrelationPolicy` Pydantic v2 models (`ai/correlation/models.py`) + 8-source Webhook Normalizer Catalog (`ai/correlation/normalizers.py`) with secret redaction & `<= 16,384` byte payload cap.

- **Wave 2 — Core Engine: Enrichment, Storm Suppression & Open-Box Correlation**
  - **Plan 52-03:** Enrichment & Storm Suppression Engine (`ai/correlation/suppression.py`): fingerprint dedup, `entities`/`host_metadata` label enrichment (`<= 16` keys / `<= 128B`), `maintenance_windows` + `alert_silences` check, `flapping` state machine, `parent_down` upstream BFS, and storm circuit breaker.
  - **Plan 52-04:** Parameterized Open-Box Correlation Engine (`ai/correlation/engine.py` upgrade): `find_k_hop_neighborhood` (`0..4` hops, confidence/provenance filters), `tags_only` / `topology_only` / `tags_and_topology` / `tags_or_topology` rule evaluator, mandatory `correlation_explanation` builder, and `OPEN_BOX_CORRELATION_MODE` shadow/active wiring in `api/app/evaluator.py`.

- **Wave 3 — Control Plane API, Webhook Receiver & End-to-End Verification (`[HUMAN REVIEW]` on Webhook Auth & Tenant Endpoints)**
  - **Plan 52-05 (`[HUMAN REVIEW]`):** FastAPI routers `api/app/routers/webhooks_alerts.py` (HMAC/bearer/basic verification, 1 MiB body cap, strict `tenant_id` derivation, endpoint CRUD with `validate_secret_ref`) and `api/app/routers/correlation_policies.py` (policy CRUD, dry-run, event/explanation inspection), wired into `api/app/main.py`.
  - **Plan 52-06:** Comprehensive unit + integration + conformance tests (`ai/tests/test_open_box_correlation.py`, `api/tests/test_webhooks_alerts.py`, `tests/contracts/test_phase48_conformance.py` verification) + optional `ProblemDetailView` explanation display.

### Windows PowerShell 5.1 Verification Commands

```powershell
# 1. Python unit & conformance tests (AI correlation + API + contracts)
$env:PYTHONPATH = ".;api"
api\.venv\Scripts\python.exe -m pytest ai/tests api/tests/test_alerts.py api/tests/test_incidents_u9.py tests/contracts/test_phase48_conformance.py -q

# 2. Ruff lint & type/style check
api\.venv\Scripts\python.exe -m ruff check ai/ api/app/

# 3. Full Windows test suite (Rust + Go + Python + UI)
powershell -ExecutionPolicy Bypass -File scripts\test-all.ps1
```

---

## Security Domain

| ASVS Category | Applies | Standard Control |
|---|---|---|
| **V2 Authentication** | Yes | Inbound webhooks verify HMAC-SHA256 (`hmac.compare_digest`), Bearer token, or Basic auth against `validate_secret_ref()` pointers; management APIs use `require_permission()`. |
| **V4 Access Control** | Yes | `tenant_id` derived strictly from verified `webhook_endpoints` lookup or `AuthContext`; `FORCE ROW LEVEL SECURITY` on all 4 new Postgres tables; payload `tenant_id` spoofing rejected. |
| **V5 Input Validation** | Yes | Pydantic v2 strict models matching `alert-event.v1.schema.json` & `open-box-correlation-policy.v1.schema.json`; 1 MiB HTTP body limit; 16,384-byte `original_payload_json` cap; 16-label / 128-byte cap. |
| **V6 Cryptography** | Yes | Standard-library `hmac` + `hashlib.sha256` with `hmac.compare_digest`; never hand-roll crypto or store plaintext secrets. |

| Threat Pattern | STRIDE | Mitigation |
|---|---|---|
| **Tenant ID Spoofing via Webhook Payload** | Spoofing / EoP | Ignore/reject `tenant_id` in webhook JSON; derive `tenant_id` solely from `resolve_webhook_endpoint(endpoint_id)` + verified HMAC/bearer secret. |
| **Webhook Replay / DoS Storm** | DoS / Tampering | Enforce 1 MiB body limit, optional 300s timestamp replay window on HMAC, per-tenant storm circuit breaker, and `max_alerts_per_incident` cap. |
| **Secret Leakage in `original_payload_json`** | Info Disclosure | Redact `secret`/`token`/`password`/`api_key`/`authorization` keys before persisting `original_payload_json`; store endpoint secrets as `secret_ref` pointers only. |

---

## Validation Architecture

### Test Framework
| Property | Value |
|---|---|
| Framework | `pytest` (`api/pyproject.toml:7-9`, `ai/tests/`, `api/tests/`, `tests/contracts/`) |
| Linter | `ruff` (`api/pyproject.toml:11-16`) |
| Quick run command | `$env:PYTHONPATH = ".;api"; api\.venv\Scripts\python.exe -m pytest ai/tests api/tests/test_alerts.py tests/contracts/test_phase48_conformance.py -q` |
| Full suite command | `powershell -ExecutionPolicy Bypass -File scripts\test-all.ps1` |

### Wave 0 Gaps
- [ ] `ai/tests/test_open_box_correlation.py` — covers 8 webhook normalizers, dedup, enrichment caps, 4 suppression gates, storm circuit breaker, and K-hop/tag correlation rules.
- [ ] `api/tests/test_webhooks_alerts.py` — covers HMAC/bearer verification, 1 MiB cap, tenant spoof rejection, `secret_ref` validation, policy CRUD (`llm_enabled=false` enforcement), and RLS isolation.

---

## Assumptions Log

| # | Claim | Section | Risk if Wrong |
|---|---|---|---|
| A1 | `Zabbix` and `Nagios` webhook payloads may vary by customer media-type/script template; built-in normalizers will target standard JSON webhook fields with `generic_json` fallback. | Section 2.2 | Low — `generic_json` and field aliases cover custom templates cleanly. |
| A2 | Live PostgreSQL 19 + ClickHouse stack may not be running in local Windows unit-test runs; `InMemoryCorrelationCursor` (`ai/tests/test_correlation.py:13`) pattern will be extended for unit tests alongside SQL migration review. | Section 6 | Low — matches existing `ai/tests/` and `api/tests/` conventions. |

---

## Open Questions

1. **Incident auto-resolve on all-alerts-resolved:** Should a 3rd-party `resolved` webhook automatically transition the parent `incidents.status` to `'resolved'` when all linked `alert_events` are resolved, or should that be an opt-in boolean on `OpenBoxCorrelationPolicy` (default `true` for 3rd-party-only incidents, `false` if mixed)? **Recommendation:** Make it an explicit policy/endpoint flag (`auto_resolve_incident: bool = True`) and record the transition in `incident_status_history`.

---

## Sources

### Primary (Verified on Disk)
- `contracts/v1/alert-event.v1.schema.json:1-224` — Canonical stateful `AlertEvent` schema
- `contracts/v1/open-box-correlation-policy.v1.schema.json:1-243` — Canonical `OpenBoxCorrelationPolicy` schema
- `docs/adr/ADR-016-deterministic-open-box-event-correlation.md:1-55` — Locked Phase 48 architecture decision
- `docs/architecture/phase-48/open-box-event-correlation.md:1-68` — Pipeline & storm suppression spec
- `docs/architecture/phase-48/migration-adoption-plan.md:17,45,47` — Phase 52 rollout & shadow-mode rules
- `ai/correlation/engine.py:1-322` — Existing 5m + 2-hop correlation engine
- `api/app/evaluator.py:20,508-526` — 1st-party alert evaluator integration point
- `api/app/routers/alerts.py`, `api/app/routers/incidents.py`, `api/app/main.py`, `api/app/rbac.py`, `api/app/secrets.py` — Control plane patterns
- `storage/postgres/migrations/00001_init_core.sql`, `00003_alerting_extensions.sql`, `00004_topology_correlation.sql`, `00010_host_maintenance_and_metadata.sql`, `00012_problems_u9.sql`, `00021_canonical_source_instances_provenance.sql`, `00023_phase51_flow_policies.sql` — Postgres schema & RLS conventions
