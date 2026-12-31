"""Offline pytest gate locking entity-resolution precision and recall floors."""

from __future__ import annotations

from connectors.evals.eval_resolution import evaluate_resolution


def test_entity_resolution_precision_and_recall_floors() -> None:
    report = evaluate_resolution()
    assert report["dataset_label"] == "SYNTHETIC_UNIT_CORPUS"
    assert report["pair_count"] >= 30
    assert report["precision"] >= 0.85
    assert report["recall"] >= 0.80
