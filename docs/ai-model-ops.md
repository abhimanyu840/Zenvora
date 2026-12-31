# AI Model Operations, Sizing & Evaluation Policy

This document specifies Zenvora's air-gapped LLM operations, hardware sizing (`PLAT-19`), offline evaluation harnesses (`AI-10`..`AI-14`), live GPU evaluation procedure, and reporting policy (`AI-18`).

## 1. Architecture Principle: Deterministic-First AI

- Alert correlation (`ai/correlation/`) and root-cause analysis (`ai/rca/`) run 100% deterministically with zero LLM dependency (`AuditPolicy.llm_enabled = False`).
- The LLM layer (`ai/llm/`) only summarizes already-computed RCA candidates and verified `[ev:...]` evidence items after regex PII/secret scrubbing (`mask_pii`).
- Every sentence returned by `RcaExplainer` must cite an allowed `[ev:...]` ID; ungrounded sentences are stripped by `validate_citations`.
- When `AI_PROVIDER=disabled` (default) or when an inference endpoint fails, `RcaExplainer` falls back to `DeterministicTemplateProvider` with zero network traffic.

## 2. Pinned Air-Gapped Models

| Role | Provider | Pinned Model | Context / Dim | Notes |
|---|---|---|---|---|
| Primary RCA Explainer | `vllm` (OpenAI-compatible `/v1/chat/completions`) | `llama-3.1-8b-instruct` | 8k–32k ctx, `temperature=0.1` | Default in `ai/llm/provider.py` (`LlmConfig.model`) |
| Single-node / Lab Explainer | `ollama` (`/api/chat`) | `llama3.1:8b` | 8k ctx | Default in `OllamaProvider` |
| RAG Embeddings | `ollama` (`/api/embeddings`) | `nomic-embed-text` | `768` dim | Matches `EMBEDDING_DIM = 768` in `ai/llm/rag.py` |
| Offline Fallback (No GPU) | `deterministic_template` | N/A | N/A | Zero-network template + 768-d hash embedding fallback |

In air-gapped deployments, pre-stage model weights into an internal OCI/object registry or read-only volume mount before disconnecting. No model download occurs at runtime.

## 3. Hardware Sizing (`PLAT-19`)

| Profile | LLM Stack | VRAM (GPU) | System RAM | Disk (Weights + Cache) | Target Workload |
|---|---|---|---|---|---|
| `lite` / No-GPU | `DeterministicTemplateProvider` + hash embeddings | 0 GB | +0 GB (uses API pod) | 0 GB | Air-gapped sites without GPU |
| `ollama` Small | `llama3.1:8b` (Q4_K_M) + `nomic-embed-text` | 8 GB (or CPU-only w/ 16 GB RAM) | 16 GB | 10 GB | Lab / <= 500 hosts, low concurrency |
| `vllm` Standard | `llama-3.1-8b-instruct` (FP16/BF16) + `nomic-embed-text` | 24 GB (1x L4 / A10G / RTX 4090) | 32 GB | 30 GB | Enterprise, ~10k hosts, concurrent RCA summaries |
| `vllm` High-Availability | 2x `llama-3.1-8b-instruct` replicas + `nomic-embed-text` | 2x 24 GB VRAM | 2x 32 GB | 2x 30 GB | Failover + batched incident explanations |

All inference endpoints must be configured via `AI_LLM_BASE_URL` and pass SSRF validation (`api/app/ssrf.py`). Private RFC1918 endpoints require `AI_ALLOW_PRIVATE=true` explicitly.

## 4. Offline Evaluation Harnesses (CI Gates)

Run from repo root (zero GPU, zero Postgres, zero network):

```bash
PYTHONPATH=.:api api/.venv/bin/python -m ai.evals.eval_rca
PYTHONPATH=.:api api/.venv/bin/python -m ai.evals.eval_correlation
PYTHONPATH=.:api api/.venv/bin/python -m ai.evals.eval_llm
PYTHONPATH=.:api api/.venv/bin/python -m pytest ai/tests/test_ai_evals.py connectors/tests/test_resolution_eval.py -q
```

Dataset labels:
- `ai/evals/corpus.json`: `SYNTHETIC_UNIT_CORPUS` (`>= 12` deterministic fault-injection scenarios across multi-hop cascades, change-induced incidents, alert storms, benign noise, and dual-root cases).
- `ai/evals/eval_llm.py`: `TEMPLATE_GUARD_ONLY` (verifies `DeterministicTemplateProvider`, mutated `[ev:...]` citation stripping, and PII scrubbing for emails, IPv4/IPv6, `hb_`, `dt0c01.`, `zv_`, and `hvs.` tokens).
- `connectors/evals/labeled_entities.json`: `SYNTHETIC_UNIT_CORPUS` (`>= 30` cross-source entity pairs including hard negatives).

## 5. Live GPU Evaluation Procedure (`DEFERRED_TO_REAL_SERVER_VALIDATION`)

Live model quality (`LIVE_LLM_EVAL`) is **not** executed in offline CI and is tracked as `DEFERRED_TO_REAL_SERVER_VALIDATION`. When a real air-gapped GPU host is provisioned:

1. Start pinned `vllm` (`llama-3.1-8b-instruct`) or `ollama` (`llama3.1:8b` + `nomic-embed-text`) with network egress disabled.
2. Export `AI_PROVIDER=vllm`, `AI_LLM_BASE_URL=<internal-url>`, `AI_ALLOW_PRIVATE=true`, and run the RCA explainer against anonymized real incident exports (never unmasked customer data).
3. Record citation validity rate, hallucination rejection rate, PII leakage count (`must == 0`), p50/p95 latency, and peak VRAM usage.
4. Archive the JSON output alongside the model digest and server profile in `docs/validation/`.

## 6. Reporting Policy (`AI-18` Cross-Reference)

> Note: `AI-18` is a cross-referenced project policy constraint, not a standalone Phase 19c tracked requirement ID.

- **Zero unmeasured claims:** Never publish production RCA accuracy, alert noise-reduction %, LLM faithfulness, or entity-resolution precision/recall numbers unless produced by a reproducible harness run on the stated dataset.
- Always distinguish `SYNTHETIC_UNIT_CORPUS` / `TEMPLATE_GUARD_ONLY` results from `LIVE_LLM_EVAL` or real customer benchmarks.
- Always report `DEFERRED_TO_REAL_SERVER_VALIDATION` items honestly; never mark live GPU or human security reviews complete without executed evidence.
