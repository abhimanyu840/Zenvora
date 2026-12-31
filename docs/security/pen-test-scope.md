# Zenvora External Penetration Test Scope & Evidence Index (`SEC-18`, `SEC-21`, `SEC-22`)

**Status:** `DEFERRED_TO_REAL_SERVER_VALIDATION` / `EXTERNAL_ACCESS_REQUIRED`  
**Requirements:** `SEC-18` (cross-tenant isolation), `SEC-21` (rate limiting & DoS resilience), `SEC-22` (external penetration test)  
**Threat Model:** [threat-model.md](./threat-model.md)

> **Honest Status Notice:** No external penetration test has been executed yet. Automated unit/integration tests listed below verify code-level invariants only and are **not** a substitute for an independent third-party penetration test against a live staging environment.

---

## 1. Execution Status (`SEC-22`)

| Item | Status | Notes |
|---|---|---|
| Scope & rules of engagement defined | Ready (this document) | Mapped directly to `threat-model.md` trust boundaries `TB-01`..`TB-10`. |
| Staging environment provisioned | `EXTERNAL_ACCESS_REQUIRED` | Requires dedicated non-production cluster with seeded dual-tenant data (`tenant-a`, `tenant-b`). |
| External pen-test execution & report | `DEFERRED_TO_REAL_SERVER_VALIDATION` | Blocked on third-party engagement and live staging access. Tracked in `docs/validation/real-server-validation-register.md`. |
| Retest & finding closure | `DEFERRED_TO_REAL_SERVER_VALIDATION` | Required for all Critical/High findings prior to GA. |

---

## 2. In-Scope Targets

Attack surfaces map directly to [threat-model.md](./threat-model.md):

| Surface | Protocol / Port | Trust Boundary | Key Test Objectives |
|---|---|---|---|
| Native Agent mTLS listener | gRPC + mTLS (`:9443`) | `TB-01` | Cert pinning/rejection without client cert, SPIFFE SAN spoofing, cross-tenant host/flow batch injection. |
| Gateway ingest endpoints | OTLP gRPC (`:4317`), HTTP (`:4318`) | `TB-02`, `TB-03` | Split-profile isolation, Bearer token bypass/timing, decompression bombs, flow batch caps, rate-limit evasion (`SEC-21`). |
| Universal JSON & `cel-go` mapper | HTTP (`:4318`) / API | `TB-07` | Sandbox escape attempts, AST recursion bombs, cost-limit bypass (`10,000`), label-budget overflow (`16` / `128` bytes). |
| Control Plane API | HTTPS (`api/`) | `TB-04`, `TB-09` | Cross-tenant IDOR (`SEC-18`), `X-Tenant-ID` spoofing, RBAC escalation (`ADM-01`), OIDC JWT confusion, verifying SAML `/sso/saml/exchange` returns `503` (`SEC-10`). |
| Admin / Enterprise endpoints | HTTPS (`/api/v1/admin/*`) | `TB-09` | License HMAC validation (`LIC-01`), diagnostics bundle byte cap & PII redaction (`SUP-01`), platform-tenant privilege separation. |
| Agentless REST/Redfish collector | Outbound HTTP(S) | `TB-06` | Connect-time SSRF to `169.254.169.254`, `127.0.0.1`, `::1`, `::ffff:169.254.169.254`, DNS rebinding, redirect loops, Vault KV v2 path traversal. |
| Host agent (`zenvora-agent`) | Local binary / updater | `TB-08` | Unsigned/tampered exec & WASM check rejection, tampered update manifest rejection (`SEC-15`), `local-json` loopback body cap (`1 MiB`). |
| AI / RAG explanation pipeline | Internal API | `TB-10` | Prompt injection via log/event messages, PII/secret leakage in prompts or citations, cross-tenant RAG retrieval. |

---

## 3. Out-of-Scope Targets

- Production customer data or live customer environments (testing strictly in isolated staging).
- Physical attacks, social engineering, phishing, or attacks against third-party SaaS vendors (ServiceNow, Dynatrace, ManageEngine, GitHub).
- Destructive volumetric DDoS exceeding agreed staging rate caps (coordinate rate-limit testing windows in advance).
- Known-disabled SAML XML-DSig verifier internals beyond confirming the HTTP `503` gate (`SEC-10`, [ADR-001](../adr/ADR-001-saml-disposition.md)).

---

## 4. Rules of Engagement

1. **Authorization & window:** Testing runs only during approved change windows with explicit written authorization and source IP allowlisting.
2. **Test tenants only:** Testers receive credentials for two isolated synthetic tenants (`tenant-a`, `tenant-b`) with viewer/operator/admin roles.
3. **Stop conditions:** Immediately pause and notify the security contact if unexpected data loss, cross-environment impact, or persistent credential compromise occurs.
4. **No secret exfiltration:** Proof-of-concept exploits must demonstrate impact with minimal synthetic canary data (do not copy real secrets or bulk datasets).
5. **Artifact handling:** Findings and PoCs are transmitted through encrypted channels and never committed to Git.

---

## 5. Severity SLA Targets

| Severity | CVSS v3.1 Range | Triage SLA | Remediation SLA | Release Gate |
|---|---|---|---|---|
| **Critical** | 9.0 – 10.0 | 4 hours | 48 hours | Blocks release |
| **High** | 7.0 – 8.9 | 1 business day | 7 days | Blocks release |
| **Medium** | 4.0 – 6.9 | 3 business days | 30 days | Tracked; waiver required if open at GA |
| **Low / Informational** | 0.0 – 3.9 | 5 business days | 90 days / next release | Best-effort backlog |

---

## 6. Automated Pre-Pen-Test Evidence Index (`SEC-18`, `SEC-21`)

Existing repository tests that exercise cross-tenant isolation (`SEC-18`) and rate/budget limits (`SEC-21`):

### Cross-Tenant Isolation (`SEC-18`)
- `api/tests/test_trust_boundaries.py:257` — `test_cross_tenant_reconciliation_plan_and_resolution_split_denied`
- `api/tests/test_trust_boundaries.py:303` — `test_cross_tenant_correlation_event_read_denied`
- `api/tests/test_dashboard_batch_query.py:195` — `test_tenant_isolated_cache_keys_cross_tenant_miss`
- `api/tests/test_storage_inventory.py:394` — `test_storage_inventory_cross_tenant_isolation`
- `api/tests/test_dashboards_znv_api.py:321` — `test_cross_tenant_export_and_replace_denied`
- `api/tests/test_storage_sources_rbac.py:273` — `test_cross_tenant_isolation`
- `api/tests/test_traces_api.py:404` — `test_get_trace_cross_tenant_and_missing_both_return_404`
- `gateway/internal/ingest/flows_handler_test.go:202,218,343` — cross-tenant batch/record mismatch and Bearer `403`
- `gateway/internal/ingest/dlq_test.go:298` — cross-tenant DLQ tampering replay rejection
- `gateway/internal/budget/limiter_test.go:142` — `TestAcquireCrossTenantIsolation`
- `storage/postgres/migrations/README.md:5,54` — 88/88 tables enforce `ENABLE` + `FORCE ROW LEVEL SECURITY`

### Rate Limiting & Resource Bounds (`SEC-21`)
- `gateway/internal/budget/limiter.go:36-68,213` — per-tenant RPS, burst, in-flight, and CPU-ms token buckets (`429` JSON response, `10,000`-tenant LRU cap)
- `gateway/internal/budget/limiter_test.go:69,142,362` — rate-limit response shape, cross-tenant isolation, burst derivation
- `api/tests/test_dashboards_znv_api.py:476,951` — import rate limiting and bucket eviction
- `api/tests/test_enterprise.py:81` — `test_sso_discover_matching_unknown_redaction_and_rate_limit`
- `collectors/internal/restapi/ssrf_auth_test.go:18,104` — SSRF redirect/IP blocking and secret redaction
- `mapper/engine_test.go:178` — `FuzzMapPayload` verifying label budget bounds
- `api/tests/test_saml_disabled.py` — verifies SAML endpoint returns HTTP `503` when disabled (`SEC-10`)
