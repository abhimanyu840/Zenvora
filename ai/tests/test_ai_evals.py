"""Offline pytest gates locking AI RCA, correlation, citation, and PII floors."""

from __future__ import annotations

from ai.evals.eval_correlation import evaluate_correlation
from ai.evals.eval_llm import evaluate_llm
from ai.evals.eval_rca import evaluate_rca


def test_rca_top3_accuracy_floor() -> None:
    report = evaluate_rca()
    assert report["dataset_label"] == "SYNTHETIC_UNIT_CORPUS"
    assert report["scenario_count"] >= 12
    assert report["top3_accuracy"] >= 0.75


def test_correlation_noise_reduction_floor() -> None:
    report = evaluate_correlation()
    assert report["dataset_label"] == "SYNTHETIC_UNIT_CORPUS"
    assert report["scenario_count"] >= 12
    assert report["noise_reduction_ratio"] > 0.0


def test_llm_guard_pii_and_hallucination_floors() -> None:
    report = evaluate_llm()
    assert report["eval_mode"] == "TEMPLATE_GUARD_ONLY"
    assert report["pii_leak_count"] == 0
    assert report["hallucination_reject_rate"] == 1.0
