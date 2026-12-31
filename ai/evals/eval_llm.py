"""Offline citation-validity, hallucination-rejection, and PII-leakage evaluator."""

from __future__ import annotations

import asyncio
import json
from typing import Any

from ai.llm.explainer import RcaExplainer, validate_citations
from ai.llm.pii import mask_pii
from ai.llm.provider import DeterministicTemplateProvider
from ai.rca.models import EvidenceItem, RcaCandidate, RcaResult

_RAW_PII_CASES: tuple[tuple[str, str, str], ...] = (
    ("email_alert", "Owner oncall.sre@example.com paged for outage.", "oncall.sre@example.com"),
    ("ipv4_host", "Connection refused to 10.42.19.8:5432 during failover.", "10.42.19.8"),
    (
        "ipv6_host",
        "Upstream timeout on 2001:db8:85a3::8a2e:370:7334.",
        "2001:db8:85a3::8a2e:370:7334",
    ),
    ("legacy_hb_token", "Auth header carried hb_abcdef123456 in debug log.", "hb_abcdef123456"),
    (
        "dynatrace_token",
        "Collector failed with dt0c01.SAMPLE.PART1234567890.",
        "dt0c01.SAMPLE.PART1234567890",
    ),
    (
        "zenvora_token",
        "Rejected enroll key zv_0123456789abcdefABCDEF_-12.",
        "zv_0123456789abcdefABCDEF_-12",
    ),
    (
        "vault_token",
        "Vault lookup leaked hvs.CAESIFakeTokenValue1234567890.",
        "hvs.CAESIFakeTokenValue1234567890",
    ),
)

_HALLUCINATION_CASES: tuple[tuple[str, str, set[str]], ...] = (
    (
        "mutated_topo_id",
        "Root cause was [ev:topo:db-999] due to disk saturation.",
        {"ev:topo:db-1", "ev:metric:h-db-1:disk_iops"},
    ),
    (
        "mutated_change_id",
        "Deployment [ev:change:chg-999] triggered errors.",
        {"ev:topo:billing-svc", "ev:change:chg-04-1"},
    ),
    (
        "fabricated_metric_id",
        "Anomaly confirmed by [ev:metric:h-fake:phantom_cpu].",
        {"ev:topo:api-1", "ev:alert:a-01-2"},
    ),
    (
        "uncited_claim",
        "The primary database ran out of file descriptors overnight.",
        {"ev:topo:db-1"},
    ),
)


def _sample_rca_result() -> RcaResult:
    return RcaResult(
        incident_id="eval-inc-01",
        tenant_id="00000000-0000-0000-0000-000000000001",
        root_cause_entity_id="db-1",
        candidates=[
            RcaCandidate(
                entity_id="db-1",
                entity_name="db-1",
                entity_type="database",
                score=65.0,
                topology_hop=2,
                topology_path=["web-1", "api-1", "db-1"],
                z_score=8.5,
                ewma_score=6.2,
                change_correlated=False,
                evidence_ids=["ev:topo:db-1", "ev:metric:h-db-1:disk_iops"],
            )
        ],
        evidence_items=[
            EvidenceItem(
                evidence_id="ev:topo:db-1",
                kind="topology",
                entity_id="db-1",
                summary="Upstream hop 2 reached via web-1 -> api-1 -> db-1",
                score_contribution=35.0,
            ),
            EvidenceItem(
                evidence_id="ev:metric:h-db-1:disk_iops",
                kind="metric",
                entity_id="db-1",
                summary=(
                    "Metric disk_iops on 10.42.19.8 anomalous; notify ops@example.com "
                    "token zv_0123456789abcdefABCDEF_-12 hvs.CAESIFakeTokenValue1234567890"
                ),
                score_contribution=30.0,
            ),
        ],
        evidence_ids=["ev:topo:db-1", "ev:metric:h-db-1:disk_iops"],
    )


def evaluate_llm() -> dict[str, Any]:
    """Evaluate PII scrubber, citation validator, and DeterministicTemplateProvider."""
    pii_leaks: list[dict[str, str]] = []
    for case_id, raw_text, secret_substr in _RAW_PII_CASES:
        masked = mask_pii(raw_text)
        if secret_substr in masked.masked_text:
            pii_leaks.append({"case": case_id, "leaked": secret_substr})

    rejected = 0
    for _case_id, mutated_text, allowed in _HALLUCINATION_CASES:
        kept_text, cited_ids = validate_citations(mutated_text, allowed)
        if not kept_text and not cited_ids:
            rejected += 1
    hallucination_reject_rate = rejected / max(len(_HALLUCINATION_CASES), 1)

    rca_res = _sample_rca_result()
    allowed_ids = set(rca_res.evidence_ids)
    explainer = RcaExplainer(provider=DeterministicTemplateProvider())
    explanation = asyncio.run(explainer.explain(rca_res, top_k_rag=0))
    valid_cited = (
        len(explanation.cited_evidence_ids) > 0
        and all(cid in allowed_ids for cid in explanation.cited_evidence_ids)
    )
    template_leaks = [
        tok
        for tok in (
            "10.42.19.8",
            "ops@example.com",
            "zv_0123456789abcdefABCDEF_-12",
            "hvs.CAESIFakeTokenValue1234567890",
        )
        if tok in explanation.summary
    ]
    if template_leaks:
        pii_leaks.append({"case": "explainer_summary", "leaked": ",".join(template_leaks)})

    return {
        "eval_mode": "TEMPLATE_GUARD_ONLY",
        "live_llm_eval_status": "DEFERRED_TO_REAL_SERVER_VALIDATION",
        "provider": explanation.provider,
        "pii_case_count": len(_RAW_PII_CASES),
        "pii_leak_count": len(pii_leaks),
        "pii_leaks": pii_leaks,
        "hallucination_case_count": len(_HALLUCINATION_CASES),
        "hallucination_rejected_count": rejected,
        "hallucination_reject_rate": round(hallucination_reject_rate, 4),
        "citation_validity_rate": 1.0 if valid_cited else 0.0,
        "cited_evidence_ids": explanation.cited_evidence_ids,
        "explainer_pii_redactions": explanation.pii_redactions,
    }


def main() -> None:
    print(json.dumps(evaluate_llm(), indent=2))


if __name__ == "__main__":
    main()
