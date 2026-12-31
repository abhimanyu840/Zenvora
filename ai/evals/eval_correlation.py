"""Offline correlation & noise-reduction evaluator using evaluate_rule_against_candidate."""

from __future__ import annotations

import json
from collections import deque
from datetime import UTC, datetime, timedelta
from itertools import combinations
from pathlib import Path
from typing import Any
from uuid import UUID, uuid5

from ai.correlation.engine import evaluate_rule_against_candidate
from ai.correlation.models import (
    AlertEvent,
    AlertTimestamps,
    CorrelationRule,
    SuppressionState,
)

DEFAULT_CORPUS_PATH = Path(__file__).with_name("corpus.json")
EVAL_NS = UUID("11111111-1111-1111-1111-111111111111")
TENANT_ID = UUID("00000000-0000-0000-0000-000000000001")
SOURCE_INSTANCE_ID = UUID("00000000-0000-0000-0000-000000000002")
BASE_TIME = datetime(2026, 1, 15, 12, 0, 0, tzinfo=UTC)


def _in_memory_k_hop_neighborhood(
    start_id: str,
    edges: list[dict[str, Any]],
    max_hops: int = 2,
) -> dict[str, tuple[int, list[str]]]:
    """Undirected in-memory BFS neighborhood mirroring k-hop topology lookup."""
    adj: dict[str, list[str]] = {}
    for edge in edges:
        src = str(edge["source_entity_id"])
        dst = str(edge["target_entity_id"])
        adj.setdefault(src, []).append(dst)
        adj.setdefault(dst, []).append(src)

    neighborhood: dict[str, tuple[int, list[str]]] = {start_id: (0, [start_id])}
    queue: deque[tuple[str, int, list[str]]] = deque([(start_id, 0, [start_id])])
    while queue:
        cur_id, hop, path = queue.popleft()
        if hop >= max_hops:
            continue
        for nxt in adj.get(cur_id, ()):
            if nxt in neighborhood:
                continue
            next_hop = hop + 1
            next_path = [*path, nxt]
            neighborhood[nxt] = (next_hop, next_path)
            queue.append((nxt, next_hop, next_path))
    return neighborhood


def _build_alert_event(alert: dict[str, Any], fired_at: datetime) -> AlertEvent:
    alert_id_str = str(alert["id"])
    entity_str = str(alert["entity_id"])
    return AlertEvent(
        tenant_id=TENANT_ID,
        source_instance_id=SOURCE_INSTANCE_ID,
        alert_event_id=uuid5(EVAL_NS, alert_id_str),
        fingerprint=f"fp-{alert_id_str}",
        external_alert_id=alert_id_str,
        entity_id=uuid5(EVAL_NS, entity_str),
        host_id=str(alert.get("host_id") or ""),
        rule_id=f"rule-{alert.get('metric_name', 'generic')}",
        metric_name=str(alert.get("metric_name") or ""),
        status="firing",
        severity=alert.get("severity", "warning"),
        original_severity=str(alert.get("severity", "warning")),
        title=f"{alert.get('metric_name', 'alert')} on {entity_str}",
        suppression_state=SuppressionState(suppressed=False),
        timestamps=AlertTimestamps(
            observed_time=fired_at,
            collected_time=fired_at,
            ingested_time=fired_at,
        ),
        original_payload_json="{}",
    )


def _group_pairs(groups: list[list[str]]) -> set[tuple[str, str]]:
    pairs: set[tuple[str, str]] = set()
    for group in groups:
        for a, b in combinations(sorted(group), 2):
            pairs.add((a, b))
    return pairs


def evaluate_correlation(corpus_path: Path = DEFAULT_CORPUS_PATH) -> dict[str, Any]:
    """Group scenario alerts offline with evaluate_rule_against_candidate and measure rates."""
    corpus = json.loads(corpus_path.read_text(encoding="utf-8"))
    dataset_label = str(corpus.get("dataset_label", "SYNTHETIC_UNIT_CORPUS"))
    scenarios: list[dict[str, Any]] = list(corpus.get("scenarios", []))

    rule = CorrelationRule(
        rule_id="eval-topo-2hop",
        description="Offline eval 2-hop topology correlation rule",
        priority=10,
        enabled=True,
        window_seconds=300,
        max_hops=2,
        equality_tags=[],
        match_mode="topology_only",
        min_edge_confidence=0.5,
        max_alerts_per_incident=500,
    )

    total_raw_alerts = 0
    total_incidents = 0
    total_predicted_merged_pairs = 0
    total_expected_merge_pairs = 0
    total_wrongly_merged_pairs = 0
    total_missed_merge_pairs = 0
    per_scenario: list[dict[str, Any]] = []

    for sc in scenarios:
        edges = list(sc.get("edges", []))
        alerts = sorted(
            sc.get("alerts", []),
            key=lambda a: (int(a.get("offset_seconds", 0)), str(a["id"])),
        )
        # Map entity IDs to deterministic UUID strings matching AlertEvent.entity_id
        uuid_edges = [
            {
                "source_entity_id": str(uuid5(EVAL_NS, str(e["source_entity_id"]))),
                "target_entity_id": str(uuid5(EVAL_NS, str(e["target_entity_id"]))),
            }
            for e in edges
        ]

        candidates: list[dict[str, Any]] = []
        for raw_alert in alerts:
            fired_at = BASE_TIME + timedelta(seconds=int(raw_alert.get("offset_seconds", 0)))
            ev = _build_alert_event(raw_alert, fired_at)
            start_eid = str(ev.entity_id) if ev.entity_id else ""
            neighborhood = _in_memory_k_hop_neighborhood(
                start_eid, uuid_edges, max_hops=rule.max_hops
            )

            matched_cand: dict[str, Any] | None = None
            for cand in candidates:
                if (fired_at - cand["last_seen"]).total_seconds() > rule.window_seconds:
                    continue
                if len(cand["alert_ids"]) >= rule.max_alerts_per_incident:
                    continue
                matched, _hop, _path, _tags, _reason = evaluate_rule_against_candidate(
                    rule=rule,
                    alert_event=ev,
                    neighborhood=neighborhood,
                    candidate_root_entity_id=cand["root_entity_id"],
                    candidate_host_id=cand["host_id"],
                    candidate_linked_entity_ids=cand["linked_entity_ids"],
                    candidate_tags={},
                )
                if matched:
                    matched_cand = cand
                    break

            if matched_cand is not None:
                matched_cand["alert_ids"].append(str(raw_alert["id"]))
                if start_eid and start_eid not in matched_cand["linked_entity_ids"]:
                    matched_cand["linked_entity_ids"].append(start_eid)
                matched_cand["last_seen"] = fired_at
            else:
                candidates.append(
                    {
                        "root_entity_id": start_eid,
                        "host_id": ev.host_id,
                        "linked_entity_ids": [start_eid] if start_eid else [],
                        "alert_ids": [str(raw_alert["id"])],
                        "last_seen": fired_at,
                    }
                )

        predicted_groups = [c["alert_ids"] for c in candidates]
        expected_groups = [list(g) for g in sc.get("expected_incidents", [])]

        pred_pairs = _group_pairs(predicted_groups)
        exp_pairs = _group_pairs(expected_groups)
        wrongly_merged = pred_pairs - exp_pairs
        missed_merge = exp_pairs - pred_pairs

        total_raw_alerts += len(alerts)
        total_incidents += len(predicted_groups)
        total_predicted_merged_pairs += len(pred_pairs)
        total_expected_merge_pairs += len(exp_pairs)
        total_wrongly_merged_pairs += len(wrongly_merged)
        total_missed_merge_pairs += len(missed_merge)

        per_scenario.append(
            {
                "id": sc["id"],
                "raw_alerts": len(alerts),
                "predicted_incidents": len(predicted_groups),
                "expected_incidents": len(expected_groups),
                "wrongly_merged_pairs": len(wrongly_merged),
                "missed_merge_pairs": len(missed_merge),
            }
        )

    over_merge_rate = total_wrongly_merged_pairs / max(total_predicted_merged_pairs, 1)
    under_merge_rate = total_missed_merge_pairs / max(total_expected_merge_pairs, 1)
    noise_reduction_ratio = 1.0 - (total_incidents / max(total_raw_alerts, 1))

    return {
        "dataset_label": dataset_label,
        "scenario_count": len(scenarios),
        "raw_alert_count": total_raw_alerts,
        "incident_count": total_incidents,
        "predicted_merged_pairs": total_predicted_merged_pairs,
        "expected_merge_pairs": total_expected_merge_pairs,
        "wrongly_merged_pairs": total_wrongly_merged_pairs,
        "missed_merge_pairs": total_missed_merge_pairs,
        "over_merge_rate": round(over_merge_rate, 4),
        "under_merge_rate": round(under_merge_rate, 4),
        "noise_reduction_ratio": round(noise_reduction_ratio, 4),
        "scenarios": per_scenario,
    }


def main() -> None:
    print(json.dumps(evaluate_correlation(), indent=2))


if __name__ == "__main__":
    main()
