"""Offline entity-resolution precision/recall evaluator over labeled_entities.json."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from connectors.resolution.matcher import AUTO_MERGE_THRESHOLD, score_entity_match
from connectors.resolution.precedence import DEFAULT_SOURCE_PRECEDENCE, merge_attributes

DEFAULT_DATASET_PATH = Path(__file__).with_name("labeled_entities.json")


def evaluate_resolution(dataset_path: Path = DEFAULT_DATASET_PATH) -> dict[str, Any]:
    """Compute TP/FP/TN/FN, precision, recall, and F1 over labeled entity pairs."""
    dataset = json.loads(dataset_path.read_text(encoding="utf-8"))
    dataset_label = str(dataset.get("dataset_label", "SYNTHETIC_UNIT_CORPUS"))
    pairs: list[dict[str, Any]] = list(dataset.get("pairs", []))

    tp = fp = tn = fn = 0
    per_pair: list[dict[str, Any]] = []

    for pair in pairs:
        left = pair["left"]
        right = pair["right"]
        expected = bool(pair["expected_match"])
        scored = score_entity_match(left, right)
        predicted = scored.decision == "auto_merge"

        # Exercise precedence merge path for predicted matches to validate combined flow.
        if predicted:
            merge_attributes([left, right], precedence=DEFAULT_SOURCE_PRECEDENCE)

        if expected and predicted:
            tp += 1
        elif not expected and predicted:
            fp += 1
        elif not expected and not predicted:
            tn += 1
        else:
            fn += 1

        per_pair.append(
            {
                "id": pair["id"],
                "category": pair.get("category", "unknown"),
                "expected_match": expected,
                "predicted_match": predicted,
                "confidence": scored.confidence,
                "decision": scored.decision,
                "signals": scored.signals,
            }
        )

    precision = tp / (tp + fp) if (tp + fp) > 0 else 0.0
    recall = tp / (tp + fn) if (tp + fn) > 0 else 0.0
    f1 = (2.0 * precision * recall / (precision + recall)) if (precision + recall) > 0 else 0.0

    return {
        "dataset_label": dataset_label,
        "pair_count": len(pairs),
        "auto_merge_threshold": AUTO_MERGE_THRESHOLD,
        "tp": tp,
        "fp": fp,
        "tn": tn,
        "fn": fn,
        "precision": round(precision, 4),
        "recall": round(recall, 4),
        "f1": round(f1, 4),
        "pairs": per_pair,
    }


def main() -> None:
    print(json.dumps(evaluate_resolution(), indent=2))


if __name__ == "__main__":
    main()
