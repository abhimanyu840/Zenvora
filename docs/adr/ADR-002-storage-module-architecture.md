# ADR-002: Vendor-Neutral Storage Module Architecture (`ST-01`)

- **Status:** Accepted (pending human sign-off on Phase S0 / `[HUMAN REVIEW]` items)
- **Date:** 2026-12-13
- **Requirements:** `ST-01`, `D1–D9`
- **Baseline:** `ad2a0f7`
- **Spec & Research:** [04-storage-module.md](../../ai-workspace/prompts/specs/04-storage-module.md), [storage-module-research.md](../../ai-workspace/storage-module-research.md)

## Context

Zenvora needs to incorporate the cross-site storage monitoring and triage capabilities of InsightOps OneView (path redundancy, thin-provisioning/pool capacity risk, host-group/initiator visibility, and multi-site filtering) without building vendor-specific services or copying OneView's security anti-patterns (`verify=False`, default credentials, file-based device catalogs).

An inside-repo audit ([storage-module-research.md](../../ai-workspace/storage-module-research.md)) confirmed that Zenvora already ships ~60% of the required low-level transport primitives in `collectors/` and `mapper/`, while lacking declarative multi-step storage pipelines, session/cookie/mTLS auth lifecycle features, storage inventory Postgres tables, and `storage:*` RBAC permissions.

## Decision

Adopt decisions **D1–D9** from `04-storage-module.md` §1, extending the existing Go collector and mapper rather than introducing a new collector service:

| ID | Decision | Rationale |
|---|---|---|
| **D1** | Implement in the **Go collector** (`collectors/`), deployed as a **site collector** inside each datacenter | Storage arrays live on private/air-gapped networks and cannot run the Rust host agent. Reuses existing SSRF protection, Vault resolution, sharding, and mapper primitives. |
| **D2** | Use **declarative profile packs** per vendor/product; no vendor-specific Go services | Adding a new vendor/product requires a signed profile pack, fixtures, and a simulator — not a new deployable service. Separate packs cover distinct products (e.g., `hitachi-configuration-manager`, `hitachi-vsp360`, `hitachi-ops-center-analyzer`). |
| **D3** | Normalize into a **vendor-neutral storage model** with vendor extras preserved in bounded `raw_attrs` | Enables one Storage UI, one CEL health-rule engine, and one alert/problem correlation path across all vendors. |
| **D4** | Store **inventory** (arrays, pools, ports, access groups, initiators, volumes, mappings) as snapshots plus append-only change events in **Postgres**; store **metrics** (capacity, health counts, opt-in performance) in **ClickHouse** | LUN-level inventories can reach hundreds of thousands of rows per tenant and are poorly suited to high-cardinality time series. |
| **D5** | Support both **manager-level** sources (e.g., VSP 360, Hitachi Configuration Manager) and **array-level** sources | Managers expose many arrays behind a single endpoint and credential lifecycle. |
| **D6** | Build a reusable **auth runner** with strict lifecycle rules (refresh at ~80% TTL, single-flight, backoff, lockout protection, memory-only tokens, redaction) | Token and session handling must never be duplicated in vendor logic or exposed in UI/API flows. |
| **D7** | Enforce read-only safety via a **reviewed per-profile operation allowlist** (`method + path pattern + reads: true`), not by HTTP method alone | Some vendors require `POST` for read-only telemetry (e.g., Dell PowerStore `POST /api/rest/metrics/generate`). |
| **D8** | Store credentials in a **site-local or central Vault** referenced only by `secret_ref` | Air-gapped multi-site isolation and least blast radius; central DB never stores raw array passwords/keys. |
| **D9** | Enforce **TLS verification on by default** with custom CA or fingerprint pinning; insecure mode is explicit, time-boxed, audited, and visibly flagged | Replaces OneView's unsafe `verify=False` default. |

## Existing Reuse Boundaries (Verified)

Phase S1 will **extend** (not replace) these existing components:

- **`collectors/internal/restapi/auth.go` (`:29-206`):** Reuses `basic`, `bearer_static`, `session_login`, `oauth2_client_credentials`, `expires_in` TTL caching, header token extraction, and `redactSecretErr`.
- **`collectors/internal/restapi/collector.go` (`:177-241`):** Reuses HTTP page fetching, response size limiting (`maxBytes`), and 401 refresh-and-retry loop.
- **`collectors/internal/restapi/ssrf.go` (`:16-184`):** Reuses `SSRFPolicy` connect-time DNS pinning, loopback/link-local/multicast/private network checks (extended with explicit per-site private-range allowlists for arrays), redirect re-validation, TLS `>= 1.2`, and `16 MiB` response cap.
- **`collectors/internal/restapi/sync.go` (`:61,70,113`):** Reuses `ControlPlaneSyncer` pattern (bearer-authenticated control-plane fetch with `8 MiB` response cap) for pulling signed profiles and sources.
- **`collectors/internal/vault/provider.go` (`:28-46,91-119`):** Reuses `VaultKV2Provider` enforcing tenant-scoped KV v2 paths (`tenants/<tenant_id>/<secret_ref>`) with path-traversal rejection.
- **`mapper/profile.go` (`:10-14`) & `mapper/engine.go` (`:24,78`):** Reuses bounded GJSON + sandboxed `cel-go` evaluation (`DefaultMaxLabels = 16`, `DefaultMaxValueBytes = 128`, `MaxRulesPerProfile = 128`, `MaxItemsPerPayload = 10_000`, `defaultCELCostLimit = 10_000`, `ParserRecursionLimit(32)`).

## Required Phase S1 Extensions

Research verified the following gaps in `collectors/` that must be implemented in Phase S1 (`ST-10..ST-15`):

1. **`CookieJar` per target:** Required for session cookies on Dell PowerStore and Dell Unity (currently 0 occurrences of `CookieJar`/`cookiejar` in `collectors/`, `gateway/`, and `api/app/`).
2. **`singleflight` auth coordination:** Ensures only one login/token refresh runs per target concurrently (currently 0 occurrences of `singleflight`).
3. **Lockout protection:** Exponential backoff with long floor (e.g., 5m → 15m → 60m), hard stop after `N` failures (default 3), `credential_error` source state, admin alert, and manual retry gate.
4. **Explicit `auth.login.method` (`GET` or `POST`):** `collectors/internal/restapi/auth.go:136,151` hardcodes `http.MethodPost` for dynamic auth; Dell PowerStore requires `GET /api/rest/login_session`.
5. **CSRF / response-header capture and echo:** Capture headers such as `DELL-EMC-TOKEN` or CSRF headers from login/`GET` responses and echo them on subsequent allowlisted requests.
6. **`client_cert` mTLS authentication:** Support target client certificates and private keys referenced via `secret_ref` (currently 0 occurrences of `ClientCertificate` / `Certificates:` in Go/Python code).
7. **Reviewed `POST` operation allowlist:** `collectors/internal/restapi/collector.go:202` hardcodes `http.MethodGet`; engine must support reviewed `POST` reads declared in the profile's allowlist.
8. **`async_job` step & HTTP `202 Accepted` handling:** `collectors/internal/restapi/collector.go:232-234` currently fails with `ErrAsyncJobUnsupported` on HTTP `202`; S1 adds submit/poll/fetch/abort with timeout budgets.
9. **Inventory entity & relationship envelopes:** `collectors/internal/restapi/collector.go:177-186` currently emits only `*ingestv1.Envelope_Metrics`; S1 adds structured storage inventory snapshot/change emission.
10. **Signed profile pack loader (`ST-15`):** Verify Ed25519 signatures on profile packs before loading; reject unsigned packs outside explicit dev mode.

## Known Gap Deferred to Phase S6 (`ST-51`)

- **`collectors/internal/shard/ring.go:7-18`:** `ShardForTarget` currently computes modulo FNV-1a (`h.Sum64() % uint64(shardCount)` at line `17`), not consistent hashing with virtual nodes. Adding or removing a site collector instance reshuffles most target assignments.
- **Disposition:** Keep existing modulo FNV-1a for Phase S0/S1 single-collector-per-site deployments. Upgrade `ring.go` to a consistent-hash ring with virtual nodes in Phase S6 (`ST-51`) when multi-collector-per-site HA/failover is implemented and load-tested.

## Rejected Alternatives

| Alternative | Why Rejected |
|---|---|
| **Bespoke per-vendor Go collector services** | Duplicates auth lifecycle, SSRF guard, buffering, sharding, and deployment units for every vendor; violates D2 and increases maintenance/security audit surface. |
| **HTTP `GET`-only read safety rule** | Breaks legitimate read-only vendor APIs that use `POST` for queries/metrics (e.g., Dell PowerStore `POST /api/rest/metrics/generate`). Replaced by explicit operation allowlists (`method + path pattern + reads: true`). |
| **Per-LUN time series in ClickHouse** | High label cardinality (hundreds of thousands of volumes/mappings per tenant) explodes series count, memory, and compaction cost; inventory belongs in Postgres snapshots, with bounded aggregate/pool/port metrics in ClickHouse. |
| **Copying OneView's `verify=False` TLS default** | Unacceptable security regression (MITM credential theft on management networks). TLS verification stays on by default with CA/fingerprint pinning and expiring audited exceptions. |
| **Running test-connection probes from the browser or central API** | Storage arrays sit on private datacenter networks unreachable from the browser/central control plane; probes must execute on the site collector. |

## Consequences

- **Positive:** Maximizes reuse of hardened `collectors/internal/restapi/`, `vault/`, and `mapper/` components while delivering a single vendor-neutral storage model, rule engine, and UI.
- **Positive:** Hard safety boundaries (operation allowlist, `cel-go` cost cap `10,000`, `16 MiB` body cap, `secret_ref`-only storage, TLS-on-by-default) are enforced by the Go engine rather than trusted to profiles.
- **Trade-off:** Declarative pipeline steps (`request`, `paginate`, `foreach`, `async_job`, `join`, `map`, `derive`, `emit`) require strict JSON Schema validation and budget caps (`max_calls`, `max_pages`, `max_bytes`, `max_seconds`, `max_fanout`) to avoid evolving into an unmaintainable DSL.
- **Trade-off:** Consistent-hash collector HA remains deferred until `ST-51`; S1–S5 deployments must accept full shard reshuffling if collector count changes within a site.
