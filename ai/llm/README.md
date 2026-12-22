# Air-Gapped LLM & RAG Explainer (`ai/llm`)

## Overview

Provider-agnostic, air-gapped LLM explanation layer with strict PII/secret masking, tenant-scoped pgvector HNSW retrieval (with 768-d deterministic offline embedding fallback), citation validation, and offline template fallback.

## Interface

- [__init__.py:15](./__init__.py#L15): Re-exports all public symbols from `explainer.py`, `pii.py`, `provider.py`, and `rag.py`.
- **PII masking** ([pii.py](./pii.py)):
  - `PiiMaskResult(masked_text: str, redaction_counts: dict[str, int])` with `total_redactions` property.
  - `mask_pii(text: str) -> PiiMaskResult`: Redacts PEM private keys, `Bearer` tokens, `hb_*` and `dt0c01.*` API tokens, secret key-value pairs (`password|passwd|secret|api[_-]?key|apikey|token|access_key|auth_token`), email addresses, IPv4 addresses, and `ipaddress.IPv6Address`-validated IPv6 addresses.
- **LLM providers** ([provider.py](./provider.py)):
  - `LLMProvider` (`Protocol`): `provider_name: str`, `async def generate(system_prompt: str, user_prompt: str) -> str`.
  - `LlmConfig` (`BaseModel`): `provider: Literal["vllm", "ollama", "disabled"] = "disabled"`, `base_url`, `model`, `embedding_model`, `api_key`, `timeout_seconds=15.0`, `allow_private=False`.
  - `VLLMProvider(base_url, model="llama-3.1-8b-instruct", *, api_key=None, timeout_seconds=15.0, allow_private=False, transport=None)`: Calls `POST /v1/chat/completions` with `temperature: 0.1`.
  - `OllamaProvider(base_url, model="llama3.1:8b", *, embedding_model="nomic-embed-text", timeout_seconds=15.0, allow_private=False, transport=None)`: Calls `POST /api/chat` (`stream: False`) and `POST /api/embeddings` (`embed(text)`).
  - `DeterministicTemplateProvider`: Zero-network template generator citing up to 5 `[ev:...]` tokens from the prompt.
  - `build_llm_provider(config=None) -> LLMProvider`: Reads `AI_PROVIDER`, `AI_LLM_BASE_URL`, `AI_LLM_MODEL`, `AI_EMBEDDING_MODEL`, `AI_LLM_API_KEY`, `AI_ALLOW_PRIVATE` when `config is None`; defaults to `DeterministicTemplateProvider`.
- **pgvector RAG retrieval** ([rag.py](./rag.py)):
  - `EMBEDDING_DIM = 768`
  - `deterministic_embed_768(text: str) -> list[float]`: L2-normalized signed SHA-256 hash projection of lowercase tokens and 3-character n-grams.
  - `RagDocument(id, source_type, source_id, content, similarity)` (`BaseModel`).
  - `RagRetriever(pg_conn=None, embed_provider=None)`: `async embed_query(query_text)`, `async retrieve(tenant_id, query_text, *, top_k=5) -> list[RagDocument]`.
- **RCA explainer** ([explainer.py](./explainer.py)):
  - `RcaExplanation(summary, provider, cited_evidence_ids, pii_redactions, rag_doc_ids)` (`BaseModel`).
  - `validate_citations(raw_text, allowed_evidence_ids) -> tuple[str, list[str]]`: Splits text into sentences and drops any sentence with zero `[ev:...]` tokens or any token absent from `allowed_evidence_ids`.
  - `RcaExplainer(provider=None, retriever=None)`: `async explain(rca_result: RcaResult, *, top_k_rag=3) -> RcaExplanation`.

## Invariants

- **PII masking before egress & embedding**: `RagRetriever.embed_query` calls `mask_pii` before invoking `OllamaProvider.embed` or `deterministic_embed_768` ([rag.py:68](./rag.py#L68)). `RcaExplainer.explain` calls `mask_pii` on the assembled prompt (top candidate, evidence summaries, and RAG runbook content) before calling `provider.generate` ([explainer.py:97](./explainer.py#L97)).
- **SSRF validation on provider URLs**: Both `VLLMProvider.__init__` ([provider.py:51](./provider.py#L51)) and `OllamaProvider.__init__` ([provider.py:99](./provider.py#L99)) validate `base_url` via `api.app.ssrf.validate_webhook_url(..., allow_private=allow_private)`.
- **Strict citation grounding**: `_SYSTEM_PROMPT` prohibits inventing evidence IDs or proposing remediation commands ([explainer.py:17-21](./explainer.py#L17-L21)). `validate_citations` strips every ungrounded sentence ([explainer.py:44-56](./explainer.py#L44-L56)).
- **Deterministic offline fallback**: `RcaExplainer.explain` falls back to `DeterministicTemplateProvider` on `httpx.HTTPError`, `KeyError`, `IndexError`, `ValueError`, `TypeError`, or if citation validation yields zero cited IDs when `allowed_evidence_ids` is non-empty ([explainer.py:103-111](./explainer.py#L103-L111)). `RagRetriever.embed_query` falls back to `deterministic_embed_768` on provider error or dimension mismatch (`!= 768`) ([rag.py:72-76](./rag.py#L72-L76)).
- **Tenant scoping**: `RagRetriever._query_sync` runs `SELECT set_config('app.tenant_id', %s, true)` before querying `rag_documents` ([rag.py:85](./rag.py#L85)).

## Side Effects

- **Outbound HTTP**: `VLLMProvider` and `OllamaProvider` issue `POST` requests via `httpx.AsyncClient` to the configured air-gapped inference endpoint.
- **PostgreSQL reads**: `RagRetriever.retrieve` executes a read-only pgvector cosine-distance query (`embedding <=> %s::vector`) against `rag_documents` via `asyncio.to_thread` (returns `[]` when `pg_conn is None`). No database writes occur in this package.
- **Environment reads**: `build_llm_provider(None)` reads `AI_*` environment variables ([provider.py:167-177](./provider.py#L167-L177)).

## Verification

- `python -m pytest ai/tests -q` (with `PYTHONPATH=.;api`)
