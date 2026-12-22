# Zenvora AI (`ai`)

## Overview

Python `>=3.11` package (`zenvora-ai` `0.1.0`, [pyproject.toml:1-5](./pyproject.toml#L1-L5)) implementing deterministic alert correlation, deterministic-first root-cause analysis (RCA), and air-gapped citation-validated LLM explanations. Configured for `ruff` (`py311`, `line-length = 100`, rules `E,F,I,UP,B`) and `pytest` (`testpaths = ["tests"]`, `pythonpath = [".", ".."]`).

## Subdirectories & Boundaries

- [./correlation/README.md](./correlation/README.md): 8-source alert webhook normalizers, Pydantic v2 `AlertEvent` / `OpenBoxCorrelationPolicy` contracts, SHA-256 fingerprinting, 4-gate storm suppression, `StormCircuitBreaker`, legacy 5m/2-hop and open-box k-hop correlation engines, and 6-stage pipeline / read-only dry-run simulator.
- [./rca/README.md](./rca/README.md): Upstream topology BFS traversal, ClickHouse z-score/EWMA anomaly scoring, change-event correlation, RLS-aware `PostgresClickHouseRcaFetcher`, and `DeterministicRcaEngine`.
- [./llm/README.md](./llm/README.md): Regex-based PII/secret masking, SSRF-validated `VLLMProvider` / `OllamaProvider` / `DeterministicTemplateProvider`, tenant-scoped pgvector HNSW `RagRetriever` with 768-d hash fallback, and citation-validated `RcaExplainer`.
- **Cross-package boundaries**:
  - `ai/correlation/normalizers.py` imports `connectors.canonical.models` (`normalize_fqdn`, `normalize_ip`).
  - `ai/llm/provider.py` imports `api.app.ssrf.validate_webhook_url`.
  - `ai/llm/explainer.py` consumes `ai.rca.models.RcaResult`.
- **Verification**: `python -m pytest ai/tests -q` (with `PYTHONPATH=.;api`).
