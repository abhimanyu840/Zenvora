# Zenvora Threat Model (`SEC-23`)

**Status:** Drafted from on-disk implementation (human security review deferred per `docs/validation/real-server-validation-register.md`)  
**Requirements:** `SEC-23` (companion to `SEC-18`, `SEC-19`, `SEC-21`, `SEC-22`)  
**Related Security Audits:**
- [agent-unsafe-audit.md](./agent-unsafe-audit.md) — Rust host agent `unsafe` audit & transitive dependency inventory (`AGT-21`)
- [phase13-14-sandbox-design.md](./phase13-14-sandbox-design.md) — Collector connect-time SSRF (`SEC-13`) and `cel-go` sandbox / label budgets (`SEC-14`)
- [ADR-001-saml-disposition.md](../adr/ADR-001-saml-disposition.md) — SAML 2.0 disposition (`SEC-10`)
- [pen-test-scope.md](./pen-test-scope.md) — External penetration test scope and evidence index (`SEC-18`, `SEC-21`, `SEC-22`)

---

## 1. System Data-Flow & Trust Boundaries

Zenvora operates across six primary trust boundaries in both `standard` (Kafka KRaft + ClickHouse + PostgreSQL/pgvector + Valkey + SeaweedFS) and `lite` (no Kafka/SeaweedFS) deployment profiles.

```text
[Managed Host]
  zenvora-agent (Rust, #![forbid(unsafe_code)] on Linux)
       │ mTLS :9443 (SPIFFE SAN URI)
       ▼
[Ingestion Gateway (Go, split profiles via ZENVORA_GATEWAY_PROFILE)]
  ├── agent     :9443  (ClientAuth: RequireAndVerifyClientCert)
  ├── otlp      :4317/:4318 (ClientAuth: VerifyClientCertIfGiven + Bearer)
  ├── promwrite :4318  (per-tenant budget + decompressed size cap)
  ├── json      :4318  (16 MiB cap + cel-go sandbox cost 10,000)
  └── live      :4318  (SSE relay via Valkey)
       │
       ├──► Kafka KRaft (standard) / ClickHouse direct sink (lite)
       ▼
[Data Plane]
  ClickHouse (metrics/logs/traces/flows) │ PostgreSQL + pgvector (88 tables, FORCE RLS)
  Valkey (cache/live relay/rate limits)  │ SeaweedFS (archives, standard only)
       ▲
[Control Plane & AI (Python FastAPI)]
  API RBAC + OIDC JWT (SAML disabled 503) ──► Air-gapped LLM (vLLM/Ollama/template) + PII mask
       ▲
[Agentless Collectors (Go)]
  SNMP/WinRM/SSH/K8s/Cloud/REST/Redfish ──► SSRF dial guard + Vault KV v2 secret_ref
```

| Boundary ID | Component / Interface | Auth / Isolation Mechanism | Primary Code Reference |
|---|---|---|---|
| **TB-01** | Host Agent ↔ Gateway mTLS gRPC (`:9443`) | Mandatory mutual TLS (`tls.RequireAndVerifyClientCert`); SPIFFE SAN URI `spiffe://zenvora/tenant/<uuid>/host/<host_id>`; no DB credentials in release agent (`SEC-11`). | `gateway/cmd/gateway/main.go:97-99`, `gateway/internal/auth/mtls.go:21-52`, `gateway/cmd/pki/main.go:419` |
| **TB-02** | Gateway Split Profiles & OTLP / HTTP Ingest (`:4317`, `:4318`) | Profile isolation via `ZENVORA_GATEWAY_PROFILE` (`all`, `agent`, `otlp`, `promwrite`, `json`, `live`); optional client cert (`VerifyClientCertIfGiven`) + SHA-256 Bearer auth; 16 MiB default body cap; per-tenant token-bucket RPS/in-flight/CPU limiter. | `gateway/cmd/gateway/listeners.go:25-95`, `gateway/cmd/gateway/main.go:105-107`, `gateway/internal/budget/limiter.go:36-68,213` |
| **TB-03** | Kafka KRaft / ClickHouse / SeaweedFS Data Plane | Tenant-scoped partitions/topics and queries; ClickHouse receives bounded batches; flow batch record caps enforced at ingress. | `gateway/internal/ingest/flows_handler.go:159-172,214-224`, `gateway/internal/promwrite/handler.go:134-144` |
| **TB-04** | PostgreSQL + `pgvector` Multi-Tenant Store | All 88 tables across 27 migrations (`00001`–`00027`) enable `ENABLE` + `FORCE ROW LEVEL SECURITY`, binding row visibility to `current_setting('app.tenant_id', true)::uuid`. | `storage/postgres/migrations/README.md:5,54`, `storage/postgres/migrations/00025_phase53_connector_authority_cmdb.sql:129-174` |
| **TB-05** | Valkey Cache & Live Relay | Tenant-prefixed cache keys and live-sample channels prevent cross-tenant cache bleed. | `api/tests/test_dashboard_batch_query.py:195` |
| **TB-06** | Agentless Collectors: SSRF & Vault `secret_ref` | Connect-time DNS resolution + IP blocklist (`169.254.0.0/16`, loopback, link-local, unspecified, RFC1918 unless opted in), redirect cap (`5`), TLS 1.2 min, 16 MiB body cap; Vault KV v2 strictly scopes paths to `tenants/<tenant_id>/<secret_ref>` and rejects traversal (`..`, `\`, leading/trailing `/`). | `collectors/internal/restapi/ssrf.go:17-19,58-71,98-118,129,140-190`, `collectors/internal/vault/provider.go:105-127` |
| **TB-07** | Universal Mapper `cel-go` Sandbox | Restricted CEL env (only `item`, `root`, and pure `parse_iso_duration_ms`); `ParserRecursionLimit(32)`; `cel.CostLimit(10_000)`; `MaxRulesPerProfile = 128`; `MaxItemsPerPayload = 10_000`; label cap `<= 16` labels and `<= 128` bytes/value. | `mapper/engine.go:24,60-101,192-195,346-384`, `mapper/profile.go:9-18,69-94` |
| **TB-08** | Agent Check & Self-Update Signing (`SEC-15`) | Mandatory Ed25519 signature verification (`ring::signature::ED25519`) for server-pushed `exec_checks`/`wasm_checks` and staged self-update binaries before write/rename; `#![forbid(unsafe_code)]` on Linux across all 5 crates. | `agent/crates/agent-core/src/checks.rs:8,65,121`, `agent/crates/agent-core/src/updater.rs:8,94,233`, `docs/security/agent-unsafe-audit.md` |
| **TB-09** | Control Plane API RBAC & OIDC/SAML (`SEC-10`) | Bearer API tokens (SHA-256) or OIDC JWTs (`RS256`/`ES256`, required `exp`/`iss`/`aud`, UUID `tenant_id` claim); never trusts `X-Tenant-ID` headers; RBAC via `require_role` / `require_permission`. **SAML 2.0 (`SEC-10`):** `saml_enabled: bool = False` by default (`api/app/config.py:130`), returning HTTP `503` on `POST /api/v1/sso/saml/exchange` (`api/app/routers/enterprise.py:677-681`); `verify_saml_assertion` (`api/app/auth.py:271`) uses `defusedxml` but remains disabled in favor of Keycloak/Dex OIDC brokering (note: `ADR-001` references stale pre-refactor lines `config.py:32` and `auth.py:269`). | `api/app/auth.py:271`, `api/app/config.py:130`, `api/app/rbac.py:99,122`, `api/app/routers/enterprise.py:677-681`, `api/app/routers/admin.py:69` |
| **TB-10** | Air-Gapped LLM & RAG PII Masking | `mask_pii` redacts PEM private keys, `Bearer` tokens, `hb_*`/`dt0c01.*` tokens, secret key-value pairs, emails, IPv4, and IPv6 addresses before embedding queries (`rag.py:68`) or invoking LLM generation (`explainer.py:97`); deterministic template fallback on HTTP failure. | `ai/llm/pii.py:38`, `ai/llm/rag.py:68`, `ai/llm/explainer.py:97` |

---

## 2. STRIDE Matrix

| STRIDE | Threat Scenario | Control (`path:line`) | Residual Risk / `[HUMAN REVIEW]` Gate |
|---|---|---|---|
| **S — Spoofing** | Rogue host impersonates another tenant/host on `:9443` | Mandatory mTLS (`gateway/cmd/gateway/main.go:99`) + strict single-URI SPIFFE SAN validation rejecting missing/duplicate/malformed UUIDs (`gateway/internal/auth/mtls.go:21-52`). | `[HUMAN REVIEW]` PKI enrollment, sub-CA lifecycle, and certificate revocation (`gateway/cmd/pki/main.go:43`). |
| **S — Spoofing** | Client spoofs tenant via `X-Tenant-ID` header or query param on Control Plane API | `get_current_tenant` derives `tenant_id` strictly from verified token/JWT claims (`api/app/README.md:61`); platform admin checks refuse client headers (`api/app/routers/admin.py:69`). | Low residual risk; CORS `allow_headers` still lists `X-Tenant-ID` (`api/app/main.py:67` per `api/app/README.md:61`). `[HUMAN REVIEW]` RBAC/SSO sign-off. |
| **S — Spoofing** | XML Signature Wrapping (XSW) against SAML 2.0 endpoint (`SEC-10`) | `saml_enabled: bool = False` (`api/app/config.py:130`) forces HTTP `503` on `/api/v1/sso/saml/exchange` (`api/app/routers/enterprise.py:677-681`); verified by `api/tests/test_saml_disabled.py`. | Low while disabled. `[HUMAN REVIEW]` Required before ever flipping `ZENVORA_SAML_ENABLED=true`; broker via Keycloak/Dex per `ADR-001`. |
| **T — Tampering** | Unsigned or tampered exec/WASM check or self-update binary (`SEC-15`) | 64-byte Ed25519 verification via `ring` rejects missing/invalid signatures before execution or file rename (`agent/crates/agent-core/src/checks.rs:65,121`, `updater.rs:233`). | Note: `sha256_hex` field in `SignedUpdateManifest` is parsed but not separately verified (`agent/crates/agent-core/src/README.md:34`). `[HUMAN REVIEW]` Signing key custody and rotation. |
| **T — Tampering** | Cross-tenant DLQ replay tampering or batch mismatch | `HandleFlowBatch` validates batch/record `tenant_id` against mTLS SPIFFE SAN (`gateway/internal/ingest/flows_handler.go:214-224`); DLQ replay skips unreadable/tenant-less/mismatched records (`gateway/internal/ingest/dlq.go:212`). | `[HUMAN REVIEW]` Verify multi-node replay under real failure injection. |
| **T — Tampering** | Offline license file forgery (`LIC-01`) | `_verify_license_hmac` validates HMAC-SHA256 using `settings.license_hmac_secret` (`api/app/routers/admin.py:382-403`); fails closed if secret unconfigured. | `[HUMAN REVIEW]` Symmetric HMAC secret management and rotation. |
| **R — Repudiation** | Unattributed administrative mutations or license/diagnostics actions | Tenant-scoped admin endpoints (`api/app/routers/admin.py:1499-1756`) require authenticated RBAC context (`api/app/rbac.py:99,122`); diagnostics bundles apply recursive PII masking (`admin.py:294`). | External immutable audit log shipping / SIEM forwarding validated during real-server rollout. |
| **I — Information Disclosure** | Cross-tenant row read in PostgreSQL (`SEC-18`) | 88/88 tables apply `ENABLE` + `FORCE ROW LEVEL SECURITY` (`storage/postgres/migrations/README.md:5,54`). | `[HUMAN REVIEW]` Confirm runtime DB role is non-superuser and cannot bypass RLS (`VER-01`). |
| **I — Information Disclosure** | Vault KV v2 path traversal across tenant prefixes | `BuildTenantSecretPath` rejects `/`, `\`, `.`, `..`, empty segments, and enforces `tenants/<tenant_id>/<secret_ref>` (`collectors/internal/vault/provider.go:106`). `String()` methods redact secrets. | `[HUMAN REVIEW]` Vault policy least-privilege ACLs on real Vault cluster. |
| **I — Information Disclosure** | Collector SSRF to cloud metadata (`169.254.169.254`) or internal services (`SEC-13`) | Connect-time DNS lookup + IP blocklist + redirect re-validation (`collectors/internal/restapi/ssrf.go:58-71,98-118,140-190`). | `[HUMAN REVIEW]` Verify IPv6/DNS rebinding edge cases in target network topology. |
| **I — Information Disclosure** | Secrets/PII leaked to local LLM prompt or embedding index | `mask_pii` runs before `rag.py:68` embedding and `explainer.py:97` generation (`ai/llm/pii.py:38`); diagnostics bundles recursively mask PII (`api/app/routers/admin.py:294`). | Regex-based masking cannot catch arbitrary unstructured secrets (best-effort defense in depth). |
| **I — Information Disclosure** | Secrets committed to Git repository (`SEC-19`) | `.gitleaks.toml` extends default rules with `zv_` tokens, PEM/Ed25519 keys, Vault `hvs.` tokens, and embedded-credential URIs. | Enforcement depends on CI running `gitleaks` on every PR and push. |
| **D — Denial of Service** | Noisy-neighbor tenant floods gateway ingest or CEL CPU (`SEC-14`, `SEC-21`) | Per-tenant token-bucket RPS, in-flight, and CPU-ms limiter with LRU cap of `10,000` tenants (`gateway/internal/budget/limiter.go:36-68,213`); 16 MiB body/decompression caps (`promwrite/handler.go:134-144`); `cel.CostLimit(10_000)` and `MaxItemsPerPayload = 10_000` (`mapper/engine.go:24,64,192-195`). | Distributed rate-limiting consistency across multiple gateway replicas requires live load test validation. |
| **D — Denial of Service** | Oversized diagnostics bundle export (`SUP-01`) | Hard byte cap enforced on `POST /api/v1/admin/diagnostics/bundle` (`api/app/routers/admin.py:38,328,1756`). | Low residual risk. |
| **E — Elevation of Privilege** | Non-admin user accesses platform tenant or license management (`ADM-01`) | Platform-tenant admin check (`api/app/routers/admin.py:69`) + RBAC guards (`api/app/rbac.py:99,122`). | `[HUMAN REVIEW]` Role hierarchy and OIDC group-to-role claim mapping. |
| **E — Elevation of Privilege** | Memory-safety exploit in host agent parsing untrusted logs/proc | `#![forbid(unsafe_code)]` on Linux across all 5 crates (`docs/security/agent-unsafe-audit.md`); 20 documented Windows FFI `unsafe` blocks isolated in `agent-metrics::platform`. | Transitive C/asm (`ring`, `rusqlite`/`libsqlite3-sys`) tracked via `cargo audit`. |

---

## 3. Deferred Human Review & Validation Gate

Per `AGENTS.md` and `docs/validation/real-server-validation-register.md`, **human security reviews are NOT complete** for this draft. The following items require independent human sign-off prior to production release:

- Auth / OIDC / SAML (`SEC-10`, `ADR-001`) and RBAC/RLS tenancy (`SEC-18`, `ADM-01`)
- Agent PKI enrollment, sub-CA issuance, and Ed25519 signing key custody (`SEC-15`)
- HashiCorp Vault `secret_ref` policies and collector connect-time SSRF (`SEC-13`)
- `cel-go` sandbox rules and label cardinality budgets (`SEC-14`)
- External penetration test execution (`SEC-22` — see [pen-test-scope.md](./pen-test-scope.md))
