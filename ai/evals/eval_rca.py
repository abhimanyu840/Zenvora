"""Offline Top-1 / Top-3 RCA evaluator driving DeterministicRcaEngine over corpus.json."""

from __future__ import annotations

import json
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

from ai.rca.engine import DeterministicRcaEngine
from ai.rca.models import RcaResult

DEFAULT_CORPUS_PATH = Path(__file__).with_name("corpus.json")
BASE_TIME = datetime(2026, 1, 15, 12, 0, 0, tzinfo=UTC)


class InMemoryRcaFetcher:
    """In-memory RcaDataFetcher backed by a single corpus scenario."""

    def __init__(self, scenario: dict[str, Any]) -> None:
        self._scenario = scenario
        self._tenant_id = "00000000-0000-0000-0000-000000000001"
        self.persisted: list[RcaResult] = []

    def fetch_incident_context(self, tenant_id: str, incident_id: str) -> dict[str, Any]:
        entities = {
            str(n["id"]): {
                "id": str(n["id"]),
                "name": str(n["name"]),
                "entity_type": str(n["entity_type"]),
                "host_id": str(n.get("host_id") or n["id"]),
            }
            for n in self._scenario.get("nodes", [])
        }
        edges = list(self._scenario.get("edges", []))
        alerts = [
            {
                "id": str(a["id"]),
                "entity_id": str(a["entity_id"]),
                "host_id": str(a.get("host_id") or ""),
                "metric_name": str(a.get("metric_name") or ""),
                "fired_at": BASE_TIME + timedelta(seconds=int(a.get("offset_seconds", 0))),
            }
            for a in self._scenario.get("alerts", [])
        ]
        incident = {
            "id": incident_id,
            "tenant_id": tenant_id,
            "title": str(self._scenario["id"]),
            "fired_at": BASE_TIME,
        }
        return {"incident": incident, "entities": entities, "edges": edges, "alerts": alerts}

    def fetch_metric_series(
        self,
        tenant_id: str,
        host_ids: list[str],
        fired_at: datetime,
    ) -> dict[str, dict[str, tuple[list[float], list[float]]]]:
        raw_metrics: dict[str, dict[str, dict[str, list[float]]]] = self._scenario.get(
            "metrics", {}
        )
        result: dict[str, dict[str, tuple[list[float], list[float]]]] = {}
        for hid in host_ids:
            host_metrics = raw_metrics.get(hid)
            if not host_metrics:
                continue
            result[hid] = {
                m_name: (list(vals.get("baseline", [])), list(vals.get("recent", [])))
                for m_name, vals in host_metrics.items()
            }
        return result

    def fetch_change_events(
        self,
        tenant_id: str,
        host_ids: list[str],
        fired_at: datetime,
    ) -> list[dict[str, Any]]:
        host_set = set(host_ids)
        events: list[dict[str, Any]] = []
        for chg in self._scenario.get("changes", []):
            hid = str(chg.get("host_id") or "")
            if hid in host_set:
                events.append(
                    {
                        "event_id": str(chg["event_id"]),
                        "host_id": hid,
                        "timestamp": fired_at
                        + timedelta(seconds=int(chg.get("offset_seconds", 0))),
                        "event_type": str(chg.get("event_type", "deployment")),
                        "severity": str(chg.get("severity", "info")),
                        "summary": str(chg.get("summary", "")),
                    }
                )
        return events

    def persist_rca_result(self, tenant_id: str, result: RcaResult) -> None:
        self.persisted.append(result)


def evaluate_rca(corpus_path: Path = DEFAULT_CORPUS_PATH) -> dict[str, Any]:
    """Run DeterministicRcaEngine offline across all scenarios and compute Top-1 / Top-3."""
    corpus = json.loads(corpus_path.read_text(encoding="utf-8"))
    dataset_label = str(corpus.get("dataset_label", "SYNTHETIC_UNIT_CORPUS"))
    scenarios: list[dict[str, Any]] = list(corpus.get("scenarios", []))

    top1_hits = 0
    top3_hits = 0
    per_scenario: list[dict[str, Any]] = []

    for sc in scenarios:
        fetcher = InMemoryRcaFetcher(sc)
        engine = DeterministicRcaEngine(fetcher=fetcher, max_hops=4)
        res = engine.analyze_incident(
            tenant_id="00000000-0000-0000-0000-000000000001",
            incident_id=str(sc["id"]),
        )
        expected_roots = {str(r) for r in sc.get("root_causes", [])}
        ranked_ids = [c.entity_id for c in res.candidates]
        best_rank: int | None = None
        for idx, cid in enumerate(ranked_ids, start=1):
            if cid in expected_roots:
                best_rank = idx
                break

        hit_top1 = best_rank == 1
        hit_top3 = best_rank is not None and best_rank <= 3
        if hit_top1:
            top1_hits += 1
        if hit_top3:
            top3_hits += 1

        per_scenario.append(
            {
                "id": sc["id"],
                "category": sc.get("category", "unknown"),
                "expected_roots": sorted(expected_roots),
                "predicted_top3": ranked_ids[:3],
                "best_rank": best_rank,
                "top1_hit": hit_top1,
                "top3_hit": hit_top3,
            }
        )

    count = len(scenarios)
    return {
        "dataset_label": dataset_label,
        "scenario_count": count,
        "top1_hits": top1_hits,
        "top3_hits": top3_hits,
        "top1_accuracy": round(top1_hits / max(count, 1), 4),
        "top3_accuracy": round(top3_hits / max(count, 1), 4),
        "scenarios": per_scenario,
    }


def main() -> None:
    print(json.dumps(evaluate_rca(), indent=2))


if __name__ == "__main__":
    main()
