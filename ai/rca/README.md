# Deterministic Root-Cause Analysis (`ai/rca`)

## Overview

Pure-Python deterministic and classical ML root-cause analysis engine combining upstream topology BFS traversal, ClickHouse baseline z-score/EWMA anomaly scoring, and change-event correlation with verifiable evidence IDs.

## Interface

- [__init__.py:13](./__init__.py#L13): Re-exports `DeterministicRcaEngine`, `EvidenceItem`, `PostgresClickHouseRcaFetcher`, `RcaCandidate`, `RcaDataFetcher`, `RcaResult`, `ZScoreEwmaResult`, `compute_zscore_ewma`, `traverse_upstream_bfs`.
- **Models** ([models.py](./models.py)):
  - `EvidenceItem(evidence_id, kind, entity_id, summary, score_contribution=0.0, metadata={})` (`kind: Literal["topology", "metric", "change", "alert"]`).
  - `RcaCandidate(entity_id, entity_name, entity_type, score, topology_hop, topology_path, z_score=0.0, ewma_score=0.0, change_correlated=False, evidence_ids)`.
  - `RcaResult(incident_id, tenant_id, root_cause_entity_id=None, candidates=[], evidence_items=[], evidence_ids=[])`.
- **Engine & fetcher** ([engine.py](./engine.py)):
  - Constants: `UPSTREAM_RELATIONSHIP_TYPES = frozenset({"depends_on", "runs_on", "hosted_by", "connects_to"})`, `CHANGE_EVENT_TYPES = ("deployment", "config_change", "restart")`.
  - `ZScoreEwmaResult(z_score: float, ewma_score: float)` (`NamedTuple`).
  - `compute_zscore_ewma(baseline_values, recent_values, alpha=0.3) -> ZScoreEwmaResult`.
  - `traverse_upstream_bfs(incident_entity_ids, edges, max_hops=4) -> dict[str, dict[str, Any]]`.
  - `RcaDataFetcher` (`Protocol`): `fetch_incident_context`, `fetch_metric_series`, `fetch_change_events`, `persist_rca_result`.
  - `PostgresClickHouseRcaFetcher(pg_conn, ch_client=None)`: Production RLS-aware Postgres + ClickHouse implementation.
  - `DeterministicRcaEngine(fetcher: RcaDataFetcher, max_hops: int = 4)`: `analyze_incident(tenant_id, incident_id, *, persist=False) -> RcaResult`.

## Invariants

- **Evidence-backed candidates**: `RcaCandidate` enforces `topology_path` and `evidence_ids` `min_length=1` ([models.py:29](./models.py#L29), [models.py:33](./models.py#L33)). Evidence IDs follow deterministic formats: `ev:topo:<eid>`, `ev:alert:<alert_id>`, `ev:metric:<host_id>:<metric_name>`, `ev:change:<event_id>`.
- **Zero-variance safety**: `compute_zscore_ewma` uses `denom = max(pstdev, 1e-6)` and returns `(0.0, 0.0)` when either input series is empty ([engine.py:33-40](./engine.py#L33-L40)).
- **Deterministic scoring & tie-breaking**:
  - Topology: `converging * 25.0 + (10.0 - (hop - 1) if hop >= 1 else 0.0)` ([engine.py:409](./engine.py#L409)).
  - Metric: `min(z_score * 5.0, 40.0)` per metric with `z_score >= 2.0 or ewma_score >= 2.0` ([engine.py:456-458](./engine.py#L456-L458)).
  - Change: `+25.0` per matching change event ([engine.py:486](./engine.py#L486)).
  - Alert evidence items record `score_contribution=5.0` but are **not** added to candidate `total_score` ([engine.py:442](./engine.py#L442), [engine.py:505](./engine.py#L505)).
  - Candidates sort by `(-score, -topology_hop, entity_id)` ([engine.py:522](./engine.py#L522)).
- **Time windows**: Metric series fetch spans `[fired_at - 24h, fired_at]` split at `fired_at - 60m` into baseline vs. recent ([engine.py:233-234](./engine.py#L233-L234), [engine.py:269-272](./engine.py#L269-L272)). Change events fetch spans `[fired_at - 30m, fired_at + 5m]` ([engine.py:283-284](./engine.py#L283-L284)).
- **Tenant scoping**: `PostgresClickHouseRcaFetcher` sets `app.tenant_id` for both Postgres reads and writes ([engine.py:152](./engine.py#L152), [engine.py:319](./engine.py#L319)) and filters ClickHouse queries by `tenant_id = %(tenant_id)s` ([engine.py:244](./engine.py#L244), [engine.py:288](./engine.py#L288)).

## Side Effects

- **PostgreSQL reads**: `incidents`, `incident_alerts`, `entities`, `entity_relationships`.
- **ClickHouse reads**: `metrics_samples JOIN metrics_series` and `events` (skipped when `ch_client is None` or `host_ids` is empty).
- **PostgreSQL writes** (only when `persist=True` in `analyze_incident`): `INSERT INTO rca_results` and `UPDATE incidents SET root_cause_entity_id = %s` ([engine.py:320-344](./engine.py#L320-L344), [engine.py:534-535](./engine.py#L534-L535)).

## Verification

- `python -m pytest ai/tests -q` (with `PYTHONPATH=.;api`)
