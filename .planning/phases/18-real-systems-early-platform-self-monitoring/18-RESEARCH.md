# Phase 18: Real Systems Early & Platform Self-Monitoring - Research

**Researched:** 2026-12-20
**Domain:** External Vendor Connectors (`CONN-10..12`), `restapi` Contract Fixtures (`CONN-13..14`), Multi-Node Helm & Disconnected Air-Gap Delivery (`HA-01`, `HA-09`), Platform Self-Monitoring (`PLAT-10`)
**Confidence:** HIGH (codebase and environment probed directly; live vendor sandboxes and multi-node `k3s`/`RKE2`/OpenShift VMs tagged `[ASSUMED]` pending credentials/hardware)

---

## Summary

Phase 18 validates Zenvora's external integrations, Kubernetes/air-gap delivery, and internal observability against real-world protocols and failure modes before scale/HA soaking in Phase 19. Across the four workstreams, the codebase already has strong unit/mock foundations — `32/32` tests pass in `connectors/tests`, `11/11` tests pass in `collectors/internal/restapi`, and `55/55` contract conformance tests pass in `tests/contracts/test_phase48_conformance.py` — **but** direct inspection reveals six concrete implementation gaps that must be closed before real-system and cluster gates can pass:

1. **ManageEngine ServiceDesk Plus is absent (`CONN-12`):** `connectors/manageengine/` (`client.py`, `mapper.py`, `sync.py`, `mock_server.py`) implements only OpManager (`/api/json/device/listDevices`, `listInterfaces`, `listAlarms`). There is no ServiceDesk Plus v3 client (`/api/v3/assets`, `/api/v3/cmdb/ci`, `/api/v3/requests`, `authtoken` header, `input_data` JSON pagination).
2. **`restapi` collector is `GET`-only (`CONN-13`):** `collectors/internal/restapi/collector.go:202` hardcodes `http.MethodGet` with `nil` body, which blocks Cisco NX-API (`/ins`) and Arista eAPI (`/command-api`) JSON-RPC `POST` calls referenced in `api/app/telemetry_presets.py:158-181`. Additionally, `tests/contracts/fixtures/v1/` has no vendor response-drift fixture suite for Redfish, ONTAP, or Cisco/Arista (`CONN-14`).
3. **Air-gap bundle omits Zenvora's own images (`HA-09`):** `deploy/airgap/manifest.yaml:40-60` lists 5 Zenvora images (`zenvora/gateway`, `storage-writer`, `collectors`, `api`, `ui`), but `deploy/airgap/build-bundle.sh:60-66` and `build-bundle.ps1:68-74` only pull/save the 5 third-party infra images (`kafka`, `clickhouse-server`, `pgvector`, `valkey`, `seaweedfs`). Also, `deploy/helm/zenvora/templates/kafka-kraft.yaml:2-29` emits Strimzi CRDs (`kafka.strimzi.io/v1beta2`) in `standard` profile, which will fail on a fresh `k3s` cluster unless Strimzi Operator is pre-installed or `lite` profile is used.
4. **Hardcoded `127.0.0.1:6379` Valkey probe (`HA-01`, `PLAT-10`):** Both `api/app/main.py:158` (`/readyz`) and `api/app/services/health_probe.py:47` (`/api/v1/workspace-status`) hardcode `127.0.0.1:6379` for Valkey, which will always report `unavailable`/`not_ready` in Kubernetes/Helm where Valkey runs as a separate Service.
5. **Go services lack `/metrics` endpoints (`PLAT-10`):** `api/app/main.py:179-181` exposes Prometheus `/metrics`, whereas `gateway/cmd/gateway/listeners.go:81-91` exposes only `/healthz` (no `/metrics` or `/readyz`), and `collectors/cmd/collectors/main.go` and `storage/cmd/writer/main.go` expose no HTTP health or metrics endpoints at all.

**Primary recommendation:** Close the code gaps first (ServiceDesk Plus client, `restapi` optional `POST` + `request_body` and sanitized drift fixtures, Valkey host/port config in `api/`, Go `/metrics` + `/readyz` endpoints using zero-new-dep Prometheus text exposition, and Zenvora OCI image build/save in `build-bundle.{sh,ps1}`), then run gated live-sandbox capture + sanitized CI replay and multi-node `k3s` + `< 30 min` air-gap timed drills.

---

<phase_requirements>
## Phase Requirements

| ID | Description | Research Support |
|---|---|---|
| `CONN-10` | Real ServiceNow PDI integration exercised with documented pagination/field/auth/rate-limit deltas and updated mappings | `connectors/servicenow/{client,mapper,sync,mock_server}.py` inspected; identified PDI hibernation HTML 503 handling, `sysparm_display_value=all` / reference link shapes, `sys_updated_on>=` boundary tie-breaking, and OAuth2 token refresh gaps |
| `CONN-11` | Real Dynatrace trial integration exercised with documented pagination/field/auth/rate-limit deltas and updated mappings | `connectors/dynatrace/{client,mapper,sync,mock_server}.py` inspected; identified `from` 2h default window, `X-RateLimit-Reset` header handling, Managed `/e/<env-id>` vs SaaS/Platform URLs, and `pageSize` cap |
| `CONN-12` | ManageEngine (OpManager, ServiceDesk Plus) trials exercised with documented deltas and updated mappings | `connectors/manageengine/` inspected; OpManager-only today — ServiceDesk Plus v3 client/mapper/sync/mock must be added alongside OpManager v3 pagination/auth alignment |
| `CONN-13` | `restapi` collector verified against DMTF Redfish simulator, NetApp ONTAP sandbox, Cisco/Arista sandboxes | `collectors/internal/restapi/{collector,auth,ssrf}.go` & `api/app/telemetry_presets.py` inspected; requires optional `POST` + `request_body` for NX-API/eAPI JSON-RPC and Redfish `$expand`/Swordfish `MetricReports` alignment |
| `CONN-14` | Sanitized real responses recorded as CI contract fixtures that fail CI on drift | `tests/contracts/test_phase48_conformance.py` (55 passing) inspected; add `tests/contracts/fixtures/v1/vendors/` + Go/Python contract drift tests wired into `.github/workflows/ci.yml` |
| `HA-01` | Helm chart installs cleanly on multi-node `k3s` / `k8s` / `RKE2` / OpenShift with smoke test passing | `deploy/helm/zenvora/` inspected; `values-lite.yaml` & `values-openshift.yaml` ready, `standard` requires Strimzi CRDs, `api/` Valkey `127.0.0.1:6379` probe bug must be fixed |
| `HA-09` | Disconnected air-gap install `< 30 min` with timed install log, pod readiness, and smoke output | `deploy/airgap/{build-bundle.sh,build-bundle.ps1,install-airgap.sh,manifest.yaml}` inspected; `build-bundle.*` must include Zenvora's 5 own OCI images + `scripts/verify-airgap-install.sh` timed smoke runner |
| `PLAT-10` | Platform self-monitoring dashboards, alerts, and runbooks for gateway, Kafka lag, writer, ClickHouse parts/merges, Postgres, Valkey, and collectors | `docs/architecture/phase-48/pipeline-health-observability.md` defines the 10-stage contract; `gateway/`, `collectors/`, and `storage/writer` need `/metrics` + `/readyz` HTTP endpoints, plus dashboards, alert rules, and `docs/runbooks/` |
</phase_requirements>

---

## Project Constraints (from AGENTS.md)

The planner MUST enforce these directives from `AGENTS.md`:
- **Baseline commit:** `ad2a0f7` (`fix: update agent-core, connections router, and AddServerWizard`).
- **Windows 11 / PowerShell 5.1:** All Windows commands use PowerShell syntax (`;` instead of `&&`/`||`, `python` not `python3`, backslash paths in shell commands, forward slashes in docs).
- **Multi-tenancy everywhere:** Every table, Kafka topic, query, Valkey key, and API endpoint enforces `tenant_id` (`FORCE ROW LEVEL SECURITY` in Postgres).
- **Agent isolation (`SEC-11`):** Agents talk ONLY to `gateway/` over mTLS (`:9443`); never embed DB credentials or release DB drivers in `agent/`.
- **Bounded resources:** All buffers, queues, retries, JSON bodies (`<= 16 MiB` gateway, `<= 1 MiB` `local-json`), `cel-go` cost (`10,000`), and label budgets (`<= 16` labels, `<= 128` bytes/value; internal pipeline metrics `<= 8` labels, `<= 64` bytes/value per `pipeline-health-observability.md:16`) are hard-capped.
- **Security human-review gate (`[HUMAN REVIEW]`):** Auth/SSO/SAML, RBAC/RLS tenancy, Vault `secret_ref`, collector connect-time SSRF (`collectors/internal/restapi/ssrf.go`), and `cel-go` sandbox rules require human review before merge.
- **Honest reporting:** Never claim scale, accuracy, HA, or test results that were not run end to end; always report failures and skipped checks. Separate `SIMULATED` / `SANITIZED_REPLAY` evidence from `REAL_SYSTEM_TESTED` evidence.

---

## Architectural Responsibility Map

| Capability | Primary Tier | Secondary Tier | Rationale |
|---|---|---|---|
| Vendor CMDB/APM/ITSM polling & normalization (`CONN-10..12`) | Control Plane (`connectors/` + `api/`) | Database (`postgres` RLS `entities`, `connector_watermarks`) | Connectors run async in Python with SSRF-guarded `httpx`, normalize to `CanonicalEntity`/`CanonicalRelationship`/`CanonicalAlert`, and persist via `EntityResolutionService` under `app.tenant_id` RLS. |
| Universal REST / Redfish / ONTAP / Switch polling (`CONN-13`) | Agentless Collectors (`collectors/internal/restapi/`) | Shared Mapper (`mapper/` `GJSON` + `cel-go`) | Connect-time SSRF defense, Vault `secret_ref` auth lifecycle, and bounded pagination belong in Go `collectors/`, emitting `ingestv1.Envelope` over mTLS `:9443` to `gateway/`. |
| Sanitized vendor contract drift fixtures (`CONN-14`) | CI / Test Suite (`tests/contracts/`, `connectors/tests/`, `collectors/internal/restapi/`) | — | Recorded sanitized payloads are verified offline in CI (`pytest` + `go test`) so schema/field drift fails builds without requiring live internet access. |
| Multi-node K8s / Air-Gap delivery (`HA-01`, `HA-09`) | Deployment (`deploy/helm/zenvora/`, `deploy/airgap/`) | CI / Verification (`scripts/`, `.github/workflows/ci.yml`) | Helm chart templates and offline OCI/wheel/chart bundle scripts own cluster topology, PSS/OpenShift SCC, and `< 30 min` disconnected rollout. |
| Platform self-monitoring (`PLAT-10`) | Data Plane (`gateway/`, `collectors/`, `storage/writer/`) & Control Plane (`api/`) | UI / Docs (`ui/`, `docs/runbooks/`) | Each process exposes bounded-label `/metrics`, `/healthz`, `/readyz`; `api/` aggregates `workspace-status` + self-monitoring alerts; `docs/runbooks/` documents operator remediation. |

---

## Standard Stack

### Verified Core Stack (from `AGENTS.md` and on-disk manifests)
| Component | Version (Verified) | Purpose | Location |
|---|---|---|---|
| Python + FastAPI + Pydantic v2 | Python `3.11.9`, FastAPI `0.165.1`, `httpx >= 0.28.0`, `prometheus-client 0.26.0` | Connectors, control plane API, `/metrics`, `/readyz` | [api/requirements.txt](file:///c:/Users/abhim/code_playground/Zenvora/api/requirements.txt#L1-L12) |
| Go | `go 1.26.1` (`go 1.26.0` in `go.mod`) | `gateway/`, `collectors/`, `storage/writer/` | [gateway/go.mod](file:///c:/Users/abhim/code_playground/Zenvora/gateway/go.mod#L1-L4) |
| Rust | `rustc 1.94.0` / `cargo 1.94.0` | Host agent (unchanged in Phase 18) | `agent/` |
| Helm Chart | `apiVersion: v2`, chart `0.1.0` | Multi-platform (`kubernetes`, `openshift`, `rke2`, `k3s`) + `lite`/`standard` profiles | [deploy/helm/zenvora/Chart.yaml](file:///c:/Users/abhim/code_playground/Zenvora/deploy/helm/zenvora/Chart.yaml#L1-L6) |
| Infrastructure Images | Kafka `4.3.2`, ClickHouse `26.8.55-alpine`, pgvector `0.8.7-pg19-trixie`, Valkey `9.2.1-alpine`, SeaweedFS `4.56` | Data & state stores | [deploy/airgap/manifest.yaml](file:///c:/Users/abhim/code_playground/Zenvora/deploy/airgap/manifest.yaml#L18-L39) |

### Key Supporting Choices for Phase 18
- **Go `/metrics` exposition:** Use Go stdlib `net/http` + `sync/atomic` emitting Prometheus text exposition format (`text/plain; version=0.0.4; charset=utf-8`) instead of adding `github.com/prometheus/client_golang`. This keeps zero new external Go dependencies and avoids expanding the air-gap `go-mod-cache`.
- **Sanitized fixture recording:** Redact hostnames, IPs, serials, tokens, cookies, and tenant IDs via a deterministic sanitizer script (`scripts/sanitize_fixture.py`) before committing JSON fixtures under `tests/contracts/fixtures/v1/vendors/`.

---

## Architecture Patterns

### System Architecture Diagram (Phase 18 Scope)

```
+-----------------------+      SSRF-guarded       +---------------------------+
| Live Vendor Sandboxes |<----- httpx / Go ------>| Sanitizer & Fixture Gate  |
| - ServiceNow PDI      |       (gated by         | tests/contracts/fixtures/ |
| - Dynatrace Trial     |        env/manual)      | v1/vendors/{sn,dt,me,...} |
| - ManageEngine OP/SDP |                         +-------------+-------------+
| - Redfish/ONTAP/Switch|                                       | CI drift check
+-----------------------+                                       v
                                                  +---------------------------+
                                                  | Connectors & Collectors   |
                                                  | connectors/ + collectors/ |
                                                  +-------------+-------------+
                                                                |
   +------------------------------------------------------------+
   |
   v
+-----------------------------------------------------------------------------+
| Platform Self-Monitoring (PLAT-10)                                          |
| - gateway (:8081 / :4318) -> /healthz, /readyz, /metrics                    |
| - collectors (:8082)      -> /healthz, /readyz, /metrics                    |
| - storage-writer (:8083)  -> /healthz, /readyz, /metrics                    |
| - api (:8080)             -> /healthz, /readyz, /metrics, /workspace-status |
| - ClickHouse system.parts / merges, Kafka consumer lag, PG, Valkey          |
+-----------------------------------------------------------------------------+
   |
   v
+-----------------------------------------------------------------------------+
| Multi-Node Helm & Air-Gap Delivery (HA-01, HA-09)                           |
| - deploy/airgap/build-bundle.{sh,ps1} (infra + 5 Zenvora OCI images + helm) |
| - deploy/airgap/install-airgap.sh (< 30 min timed install + readiness)      |
| - deploy/helm/zenvora/ (k3s / k8s / RKE2 / OpenShift smoke verification)    |
+-----------------------------------------------------------------------------+
```

### Pattern 1: Vendor Connector Hardening & Dual-Mode Verification (`CONN-10..12`)
Inspecting the three connectors reveals specific real-API deltas to address:

1. **ServiceNow PDI (`CONN-10` — [connectors/servicenow/client.py](file:///c:/Users/abhim/code_playground/Zenvora/connectors/servicenow/client.py)):**
   - **Pagination & Watermark (`client.py:330-352`):** Currently uses `sysparm_limit` + `sysparm_offset` with `sys_updated_on>={watermark}^ORDERBYsys_updated_on`. Real ServiceNow tables with identical `sys_updated_on` seconds can skip or duplicate rows across pages without `^ORDERBYsys_id` tie-breaking, and `>=` re-fetches the last boundary row on every poll. Add `^ORDERBYsys_id` and `sysparm_exclude_reference_link=true` (or handle `{"link": ..., "value": ...}` in `mapper.py:32-45`).
   - **PDI Hibernation / Non-JSON 200/503 (`client.py:277`):** `response.json()` is unguarded; hibernating PDIs return HTML (`200` or `503`), raising `json.JSONDecodeError` instead of `ServiceNowClientError(error_class="transient")`.
   - **OAuth2 Token Refresh (`client.py:170-178`):** Only static `bearer_token` or `Basic` auth is supported; add optional OAuth2 password/client-credentials token fetch against `/oauth_token.do` when `client_id`/`client_secret` are configured.

2. **Dynatrace Trial (`CONN-11` — [connectors/dynatrace/client.py](file:///c:/Users/abhim/code_playground/Zenvora/connectors/dynatrace/client.py)):**
   - **Default `from` window (`client.py:267-282`):** `/api/v2/entities` defaults `from` to `now-2h` on Dynatrace's server if omitted; pass an explicit `from_time` (e.g., `now-72h` on initial full sync) so recently-idle hosts are not missed.
   - **Rate-limit headers (`client.py:163-176`):** Dynatrace returns `X-RateLimit-Reset` (epoch microseconds/seconds) alongside or instead of `Retry-After`. Parse `X-RateLimit-Reset` as a fallback when `Retry-After` is absent.
   - **Managed / Environment URLs (`client.py:137-140`):** Support both SaaS (`https://<id>.live.dynatrace.com`) and Managed (`https://<host>/e/<env-id>`) base paths cleanly without stripping `/e/<env-id>`.
   - **`pageSize` (`client.py:122`):** `DynatraceConfig.page_size` is capped at `le=500`, whereas Dynatrace `/api/v2/entities` supports up to `4000` (raising cap to `4000` reduces page round-trips on large trials).

3. **ManageEngine OpManager & ServiceDesk Plus (`CONN-12` — [connectors/manageengine/](file:///c:/Users/abhim/code_playground/Zenvora/connectors/manageengine/)):**
   - **Missing ServiceDesk Plus client:** `connectors/manageengine/` currently has only `OpManagerClient` (`client.py:126`). Add `ServiceDeskPlusClient`, `mapper_sdp.py`, `sync_sdp.py`, and `MockServiceDeskPlusServer` supporting ManageEngine ServiceDesk Plus Cloud/On-Prem v3 REST API:
     - Auth: `authtoken` header (On-Prem v3) or Zoho OAuth `Zoho-oauthtoken` header (Cloud).
     - Endpoints: `/api/v3/assets`, `/api/v3/cmdb/ci`, `/api/v3/requests` (incidents/problems).
     - Pagination: `input_data` query JSON `{"list_info": {"row_count": N, "start_index": M, "get_total_count": true}}` with `response_status.status_code == 2000` and `list_info.has_more_rows`.
   - **OpManager API variance (`client.py:242-269`):** Real OpManager REST endpoints vary between `rows`/`page` and `selPageNo`/`totalCount` or `deviceList`; ensure `OpManagerClient._paginate` handles `response.get("deviceList")` / `totalCount` cleanly.

### Pattern 2: `restapi` Collector Protocol Completeness & CI Drift Gate (`CONN-13`, `CONN-14`)
- **Optional `POST` + `request_body` in `restapi` ([collectors/internal/restapi/collector.go:202](file:///c:/Users/abhim/code_playground/Zenvora/collectors/internal/restapi/collector.go#L202)):**
  - Extend `mapper.Profile` (additive optional fields `RequestMethod string` defaulting to `"GET"` and `RequestBody string` / `RequestHeaders map[string]string`) so Cisco NX-API (`/ins`) and Arista eAPI (`/command-api`) JSON-RPC `POST` calls work through the same SSRF-guarded `NewSSRFClient`.
- **Real Simulator / Sandbox Alignment:**
  - **DMTF Redfish:** Verify against DMTF Redfish-Mockup-Server / Redfish simulator (`Members` with `@odata.id` + `$expand=.($levels=1)` and `TelemetryService/MetricReports` string `MetricValue` parsing).
  - **NetApp ONTAP:** Verify `/api/storage/volumes?fields=statistics.*` (`statistics.iops_raw.total`, `_links.next.href` relative URL resolution).
  - **Cisco NX-API / Arista eAPI:** Verify `POST` JSON-RPC responses and object-keyed interface maps vs array responses.
- **Sanitized CI Drift Gate (`CONN-14`):**
  - Store sanitized real/simulator JSON responses in `tests/contracts/fixtures/v1/vendors/{servicenow,dynatrace,manageengine_opmanager,manageengine_sdp,redfish,ontap,cisco_nxapi,arista_eapi}/`.
  - Add `connectors/tests/test_vendor_contracts.py` and `collectors/internal/restapi/contract_fixtures_test.go` that replay every fixture through the real mapper/collector and assert expected canonical entity counts, metric names, labels, and values — **failing CI on any schema or mapping drift**.

### Pattern 3: Multi-Node Helm & Disconnected Air-Gap Delivery (`HA-01`, `HA-09`)
- **Fix Valkey Service Discovery in `api/`:** Update `api/app/main.py:158` and `api/app/services/health_probe.py:47` to read `settings.valkey_host` / `settings.valkey_port` (parsed from `ZENVORA_VALKEY_URL` or `ZENVORA_VALKEY_HOST` / `ZENVORA_VALKEY_PORT`, defaulting to `127.0.0.1:6379` for local dev).
- **Complete Air-Gap Bundle (`HA-09`):**
  - Update `deploy/airgap/build-bundle.sh` and `build-bundle.ps1` to also build (or accept pre-built local tags) and `save` the 5 Zenvora OCI images listed in `deploy/airgap/manifest.yaml:40-60` (`zenvora/gateway:0.1.0`, `zenvora/storage-writer:0.1.0`, `zenvora/collectors:0.1.0`, `zenvora/api:0.1.0`, `zenvora/ui:0.1.0`).
  - Document Strimzi Operator prerequisite for `standard` profile vs zero-operator `lite` profile (`values-lite.yaml`) in `deploy/airgap/` and `HA-01` runbook.
  - Add `scripts/verify-helm-smoke.sh` (runs `helm upgrade --install`, waits for `kubectl wait --for=condition=Ready pod`, port-forwards/curls `/healthz`, `/readyz`, `/metrics`, and runs synthetic ingest-to-query smoke) and `scripts/verify-airgap-timed.sh` (wraps `install-airgap.sh` with `date +%s` wall-clock timer asserting `< 1800s` + pod readiness + smoke output).

### Pattern 4: Platform Self-Monitoring (`PLAT-10`)
- **Expose `/metrics` and `/readyz` on all Go services:**
  - `gateway/cmd/gateway/`: Bind dedicated health/metrics listener (`ZENVORA_HEALTH_LISTEN`, default `:8081` matching `deploy/helm/zenvora/values.yaml:147`) or register `/readyz` and `/metrics` on `buildCombinedHTTPMux` / `buildIngestHTTPMux` / `buildLiveHTTPMux`, exposing `zenvora_pipeline_gateway_*` counters/gauges (requests, 429s, inflight, auth rejects, Kafka/Lite sink errors/latency).
  - `collectors/cmd/collectors/`: Start lightweight HTTP server (`ZENVORA_COLLECTORS_HEALTH_LISTEN`, default `:8082`) with `/healthz`, `/readyz`, `/metrics` exposing `zenvora_pipeline_collector_*` (`sitebuf_bytes_used`, `sitebuf_items_queued`, `sitebuf_dropped_total`, `target_poll_total`, `target_consecutive_failures`).
  - `storage/cmd/writer/`: Start lightweight HTTP server (`ZENVORA_WRITER_HEALTH_LISTEN`, default `:8083`) with `/healthz`, `/readyz`, `/metrics` exposing `zenvora_pipeline_writer_*` (`batch_rows`, `batch_duration_seconds`, `insert_errors_total`, `seen_series_entries`, `kafka_fetch_errors_total`).
- **Dashboards, Alerts & Runbooks:**
  - Add self-monitoring alert rules (seedable or YAML/JSON rules covering: gateway 5xx/429 spike, Kafka consumer lag / fetch errors, writer insert errors / seen-series > 90%, ClickHouse active parts / merges via `system.parts` & `system.merges`, Postgres connection/lock saturation, Valkey unreachable/memory, collector `sitebuf` > 75% / target `credential_error` lockout).
  - Add self-monitoring dashboard definition (compatible with `mfe-dashboards` / Grafana JSON) and operator runbooks in `docs/runbooks/platform-self-monitoring.md` (covering all 7 subsystems).

---

## Don't Hand-Roll

| Problem | Don't Build | Use Instead | Why |
|---|---|---|---|
| SSRF URL/DNS/IP/Redirect validation | Custom regex URL checks per connector | `api/app/ssrf.py` (`validate_webhook_url`) in Python; `collectors/internal/restapi/ssrf.go` (`NewSSRFClient`) in Go | Prevents DNS rebinding, IPv4-mapped IPv6 bypasses, and cross-origin redirect leaks (`computeNextPageURL` already checks origin). |
| Prometheus text exposition in Python | Custom string formatting | `prometheus_client.generate_latest()` already in `api/requirements.txt:6` and `api/app/main.py:181` | Handles escaping, HELP/TYPE headers, and multiprocess/registry semantics. |
| Helm chart validation on Windows without `helm.exe` | Manual YAML string checks | `podman run --rm -v ... docker.io/alpine/helm:latest` (already used in `scripts/verify-phase6-delivery.sh:42`) | Validates real Helm Go template rendering and chart schema offline. |
| CycloneDX SBOM generation | Custom JSON builder | `deploy/airgap/generate-sbom.py` | Already generates CycloneDX 1.5 JSON for the air-gap bundle. |

---

## Common Pitfalls

### Pitfall 1: `api/` `/readyz` and `/workspace-status` Always Fail Valkey in Kubernetes
- **What goes wrong:** `api/app/main.py:158` and `api/app/services/health_probe.py:47` hardcode `socket.create_connection(("127.0.0.1", 6379), timeout=1.5)`.
- **Why it happens:** Local Compose dev runs on localhost, whereas Helm deploys Valkey as a separate Pod/Service.
- **How to avoid:** Read Valkey host/port from `Settings` (`ZENVORA_VALKEY_URL` or `ZENVORA_VALKEY_HOST`/`PORT`) in both `main.py` and `health_probe.py`.

### Pitfall 2: Air-Gap `install-airgap.sh` Fails Because Zenvora Images Are Missing from `build-bundle.*`
- **What goes wrong:** `deploy/airgap/manifest.yaml:40-60` expects 5 `zenvora/*.tar` files, but `build-bundle.sh:60-66` and `build-bundle.ps1:68-74` only save the 5 third-party infra images.
- **Why it happens:** `build-bundle.*` was written in Phase 6 before Zenvora's own Dockerfiles/images were wired into the bundle script.
- **How to avoid:** Add Zenvora image build/save steps (with a flag or local image tag) to `build-bundle.sh` and `build-bundle.ps1` and verify `ls images/*.tar` includes all 10 images from `manifest.yaml`.

### Pitfall 3: `standard` Helm Profile Fails on Fresh `k3s` Without Strimzi CRDs
- **What goes wrong:** `deploy/helm/zenvora/templates/kafka-kraft.yaml:2-29` creates `KafkaNodePool` and `Kafka` (`kafka.strimzi.io/v1beta2`). `helm upgrade --install` fails with `no matches for kind "KafkaNodePool"` if Strimzi Operator is not installed.
- **Why it happens:** Strimzi is an external operator dependency not bundled in `deploy/helm/zenvora/`.
- **How to avoid:** Document Strimzi Operator pre-install for `standard` profile, and validate both `lite` (`values-lite.yaml`, zero external CRDs) and `standard` (with Strimzi) in `HA-01` / `HA-09`.

### Pitfall 4: ServiceNow PDI Hibernation & Boundary Record Loops
- **What goes wrong:** Idle ServiceNow PDIs hibernate and return HTML (`503`/`200`), crashing `response.json()` (`connectors/servicenow/client.py:277`). Also `sys_updated_on>={watermark}` without `^ORDERBYsys_id` can loop on ties.
- **Why it happens:** Mock servers always return JSON and have distinct timestamps.
- **How to avoid:** Guard `response.json()` with `ValueError` -> `ServiceNowClientError(error_class="transient")`, add `^ORDERBYsys_id`, and handle `{"link": ..., "value": ...}` reference objects.

### Pitfall 5: Cisco NX-API / Arista eAPI Blocked by `GET`-Only `restapi` Collector
- **What goes wrong:** `collectors/internal/restapi/collector.go:202` hardcodes `http.MethodGet`, making `switch-cisco-nxapi-arista-eapi` JSON-RPC `POST` calls impossible.
- **How to avoid:** Add optional `RequestMethod` (`GET`|`POST`) and `RequestBody` to `mapper.Profile` / `restapi.Target` with bounded body size.

---

## Code Examples

### Verified Pattern: `restapi` Collector + `httptest.NewTLSServer` Contract Test
Source: `collectors/internal/restapi/collector_test.go:19-78`
```go
// Replay sanitized vendor JSON through httptest.NewTLSServer + restapi.Collector
col := NewCollector(vault.NewStaticDevProvider(nil))
envs, err := col.Collect(context.Background(), Target{
    TenantID:             "t1",
    SiteID:               "dc1",
    TargetID:             "redfish-srv-1",
    BaseURL:              srv.URL,
    EndpointPath:         "/redfish/v1/Storage/1/Volumes",
    AllowLoopbackForTest: true,
    RootCAs:              pool,
    Profile: mapper.Profile{
        Name:             "redfish-vol-latency",
        VendorFamily:     "redfish",
        PaginationConfig: mapper.PaginationConfig{Type: "next_link", NextPath: "@odata.nextLink", MaxPages: 10},
        MappingRules: []mapper.MappingRule{{
            ArrayPath:  "Members",
            MetricName: "storage.volume.read_latency_ms",
            Unit:       "ms",
            Kind:       "gauge",
            ValueExpr:  `parse_iso_duration_ms(item.AverageLatencyRead)`,
            Labels:     map[string]string{"volume_id": "Id"},
        }},
    },
})
```

### Verified Pattern: FastAPI `/metrics` Endpoint
Source: `api/app/main.py:179-181`
```python
@app.get("/metrics")
async def metrics() -> Response:
    return Response(content=generate_latest(), media_type=CONTENT_TYPE_LATEST)
```

---

## Assumptions Log

| # | Claim | Section | Risk if Wrong |
|---|---|---|---|
| A1 | Live vendor sandbox credentials/instances (ServiceNow PDI, Dynatrace trial, ManageEngine OpManager/ServiceDesk Plus trials, NetApp/Cisco/Arista sandboxes) will be provided by the operator at execution time or exercised via local simulators where external sandboxes are unavailable. | Summary, CONN-10..13 | Live-system verification stays `SIMULATED` / `SANITIZED_REPLAY` until credentials are supplied; must be honestly labeled per `AGENTS.md`. |
| A2 | Multi-node `k3s` / `RKE2` / OpenShift VMs (`HA-01`, `HA-09`) are Linux targets outside this Windows 11 workstation. | Environment Availability, HA-01/HA-09 | Local Windows host can run `alpine/helm` lint/template and single-node Docker/Podman tests, but `< 30 min` disconnected VM timing and multi-node `k3s` smoke must execute on Linux VMs/CI. |

---

## Environment Availability

Probed on local Windows 11 workstation (`2026-12-20`):

| Dependency | Required By | Available | Version | Fallback |
|---|---|---|---|---|
| `go` | `gateway/`, `collectors/`, `storage/` tests & builds | ✓ | `go1.26.1 windows/amd64` | — |
| `python` | `connectors/`, `api/`, `tests/contracts/` | ✓ | `Python 3.11.9` | — |
| `cargo` / `rustc` | `agent/` (unchanged in Phase 18) | ✓ | `1.94.0` | — |
| `podman` | Local dev stack, `alpine/helm` container | ✓ | `6.2.0` | — |
| `docker` | Container builds / local k8s | ✓ | `29.2.1` | `podman` |
| `kubectl` | Cluster smoke verification (`HA-01`) | ✓ | `v1.34.1` | — |
| `helm` | Chart lint/template/install (`HA-01`, `HA-09`) | ✗ | — | `podman run --rm docker.io/alpine/helm:latest` (for lint/template); Linux target VM for live install |
| `node` / `npm` | `ui/` | ✓ | `v24.22.1` / `11.19.1` | — |
| `ruff` | Python lint | ✓ | `0.15.20` | — |

**Missing dependencies with fallback:**
- `helm` is not installed natively on Windows (`verify-phase6-delivery.sh:42` already falls back to `docker.io/alpine/helm:latest`). Live `k3s`/`RKE2`/OpenShift cluster installs (`HA-01`, `HA-09`) require Linux VMs/CI.

---

## Validation Architecture

### Test Framework
| Property | Value |
|---|---|
| Python tests | `pytest` (`python -m pytest connectors/tests api/tests tests/contracts/test_phase48_conformance.py -q`) |
| Go tests | `go test` (`cd collectors; go test ./internal/restapi/...`, `cd gateway; go test ./...`, `cd storage; go test -short ./...`) |
| Linter | `ruff check api connectors ai`, `go vet ./...` |
| Helm lint/template | `podman run --rm -v ${PWD}\deploy\helm\zenvora:/chart:ro docker.io/alpine/helm:latest lint /chart` |
| Root test config | None (`pytest.ini`/`conftest.py` absent at repo root; tests run per-package or via `scripts\test-all.ps1`) |

### Phase Requirements → Test Map
| Req ID | Behavior | Test Type | Automated Command | File Exists? |
|---|---|---|---|---|
| `CONN-10` | ServiceNow pagination/tie-break/hibernation/mapper | unit + replay | `python -m pytest connectors/tests/test_servicenow.py -q` | ✅ (needs expansion) |
| `CONN-11` | Dynatrace `from` window, `X-RateLimit-Reset`, Managed URL | unit + replay | `python -m pytest connectors/tests/test_dynatrace.py -q` | ✅ (needs expansion) |
| `CONN-12` | OpManager + ServiceDesk Plus v3 client/mapper/sync | unit + replay | `python -m pytest connectors/tests/test_manageengine.py -q` | ✅ (OpManager only; ❌ SDP Wave 0) |
| `CONN-13` | `restapi` GET/POST JSON-RPC + Redfish/ONTAP/Switch sims | unit + sim | `cd collectors; go test -v ./internal/restapi/...` | ✅ (needs POST + sim cases) |
| `CONN-14` | Sanitized vendor fixtures fail CI on drift | contract | `python -m pytest tests/contracts/ -q` | ❌ Wave 0 (`test_vendor_contracts.py` + `vendors/`) |
| `HA-01` | Helm lint/template (`standard`/`lite`/`openshift`) + smoke | template + cluster | `podman run --rm ... alpine/helm:latest lint /chart` + `scripts/verify-helm-smoke.sh` | ✅ lint / ❌ smoke script Wave 0 |
| `HA-09` | Air-gap bundle (10 images + SBOM + checksums) & `< 30m` install | bundle + timed VM | `powershell -ExecutionPolicy Bypass -File deploy\airgap\build-bundle.ps1 -DryRun` + `scripts/verify-airgap-timed.sh` | ✅ dry-run / ❌ timed script Wave 0 |
| `PLAT-10` | `/metrics` + `/readyz` on gateway, collectors, writer, api + alerts/runbooks | unit + live | `cd gateway; go test ./...` + `cd collectors; go test ./...` + `python -m pytest api/tests/test_api.py -q` | ❌ Go `/metrics` Wave 0 |

### Sampling Rate
- **Per task commit:** Targeted `pytest` / `go test` for the modified package (`< 10s`).
- **Per wave merge:** `ruff check api connectors` + `python -m pytest connectors/tests tests/contracts/ -q` + `go test ./...` in `gateway/`, `collectors/`, `storage/`.
- **Phase gate:** All unit/contract suites green, Helm lint/template green for all 3 profiles, air-gap dry-run + SBOM green, and Linux VM `HA-01`/`HA-09`/`PLAT-10` run logs archived.

### Wave 0 Gaps
- [ ] `connectors/manageengine/sdp_client.py` + `sdp_mapper.py` + `sdp_mock.py` — ServiceDesk Plus v3 support (`CONN-12`)
- [ ] `tests/contracts/fixtures/v1/vendors/` + `tests/contracts/test_vendor_contracts.py` + `collectors/internal/restapi/contract_fixtures_test.go` — sanitized drift gate (`CONN-14`)
- [ ] `scripts/verify-helm-smoke.sh` & `scripts/verify-airgap-timed.sh` — repeatable cluster smoke & `< 30 min` timed air-gap runner (`HA-01`, `HA-09`)
- [ ] Go `/metrics` + `/readyz` handlers in `gateway/`, `collectors/`, `storage/writer/` + `docs/runbooks/platform-self-monitoring.md` (`PLAT-10`)

---

## Security Domain

### Applicable ASVS Categories
| ASVS Category | Applies | Standard Control |
|---|---|---|
| V2 Authentication | yes | Connector credentials via Vault `secret_ref` only; never log tokens/cookies (`TestAuthLifecycleSecretRedaction`). |
| V4 Access Control | yes | `tenant_id` + `FORCE ROW LEVEL SECURITY` in Postgres; RBAC on `/api/v1/workspace-status` and `/metrics` / admin routes. |
| V5 Input Validation | yes | Pydantic v2 models in `connectors/` & `api/`; connect-time SSRF validation (`api/app/ssrf.py`, `collectors/internal/restapi/ssrf.go`); `cel-go` `10,000` cost cap. |
| V6 Cryptography | yes | mTLS `:9443` for agent/collector->gateway; TLS 1.2+ for external connectors; SHA-256 checksums on air-gap bundle. |

### Known Threat Patterns & `[HUMAN REVIEW]` Gates
- **SSRF / Redirect Escape (`SEC-13` `[HUMAN REVIEW]`):** Any change to `collectors/internal/restapi/ssrf.go` or `collector.go` (`POST` support, `next_link` origin check) requires human security review.
- **Fixture Secret Leakage (`CONN-14`):** Recorded vendor fixtures MUST pass secret/PII sanitization (no real `api_token`, `authtoken`, `Cookie`, `Authorization`, internal IPs, or customer hostnames) before commit.
- **Self-Monitoring Endpoint Exposure (`PLAT-10`):** `/metrics` and `/readyz` must follow `pipeline-health-observability.md:15` forbidden-label rules (never emit `secret_ref`, `error_message`, `target_ip`, `endpoint_url`, or `request_id`).

---

## Sources

### Primary (Verified on Disk)
- [connectors/servicenow/client.py](file:///c:/Users/abhim/code_playground/Zenvora/connectors/servicenow/client.py) — pagination, retry, auth, SSRF
- [connectors/dynatrace/client.py](file:///c:/Users/abhim/code_playground/Zenvora/connectors/dynatrace/client.py) — `nextPageKey`, `Api-Token`, `pageSize`
- [connectors/manageengine/client.py](file:///c:/Users/abhim/code_playground/Zenvora/connectors/manageengine/client.py) — OpManager-only client
- [collectors/internal/restapi/collector.go](file:///c:/Users/abhim/code_playground/Zenvora/collectors/internal/restapi/collector.go) — `GET`-only fetch, pagination, SSRF
- [api/app/telemetry_presets.py](file:///c:/Users/abhim/code_playground/Zenvora/api/app/telemetry_presets.py) — Redfish, ONTAP, Cisco/Arista presets
- [deploy/helm/zenvora/values.yaml](file:///c:/Users/abhim/code_playground/Zenvora/deploy/helm/zenvora/values.yaml) & [kafka-kraft.yaml](file:///c:/Users/abhim/code_playground/Zenvora/deploy/helm/zenvora/templates/kafka-kraft.yaml)
- [deploy/airgap/manifest.yaml](file:///c:/Users/abhim/code_playground/Zenvora/deploy/airgap/manifest.yaml), [build-bundle.sh](file:///c:/Users/abhim/code_playground/Zenvora/deploy/airgap/build-bundle.sh), [install-airgap.sh](file:///c:/Users/abhim/code_playground/Zenvora/deploy/airgap/install-airgap.sh)
- [api/app/main.py](file:///c:/Users/abhim/code_playground/Zenvora/api/app/main.py) & [api/app/services/health_probe.py](file:///c:/Users/abhim/code_playground/Zenvora/api/app/services/health_probe.py)
- [gateway/cmd/gateway/listeners.go](file:///c:/Users/abhim/code_playground/Zenvora/gateway/cmd/gateway/listeners.go), [collectors/cmd/collectors/main.go](file:///c:/Users/abhim/code_playground/Zenvora/collectors/cmd/collectors/main.go), [storage/cmd/writer/main.go](file:///c:/Users/abhim/code_playground/Zenvora/storage/cmd/writer/main.go)
- [docs/architecture/phase-48/pipeline-health-observability.md](file:///c:/Users/abhim/code_playground/Zenvora/docs/architecture/phase-48/pipeline-health-observability.md)

---

## Metadata

**Confidence breakdown:**
- Standard Stack & Codebase Gaps: HIGH — every file cited was opened and read; `connectors/tests` (32/32), `collectors/internal/restapi` (11/11), and `tests/contracts` (55/55) were executed in this session.
- Live Vendor Sandboxes & Cluster Timing: MEDIUM/ASSUMED — external sandbox credentials and Linux multi-node `k3s`/`RKE2`/OpenShift VMs are not present on the local Windows host.

**Research date:** 2026-12-20
**Valid until:** 2027-01-20 (30 days; stable internal architecture)
