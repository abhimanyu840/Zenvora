# Zenvora API Endpoint Inventory

- **Control-plane (FastAPI) operations:** 69
- **Gateway HTTP & gRPC operations:** 12
- **Total discovered operations:** 81

## Counts per Router / Surface

| Surface / Router | Operation Count |
|---|---:|
| `alerts` | 11 |
| `app.main` | 2 |
| `connections` | 17 |
| `enterprise` | 6 |
| `hosts` | 1 |
| `logs` | 1 |
| `metrics` | 2 |
| `overview` | 1 |
| `promql` | 9 |
| `rca` | 2 |
| `resolution` | 3 |
| `telemetry_profiles` | 10 |
| `topology` | 4 |
| `gateway (HTTP :4318)` | 7 |
| `gateway (gRPC :9443 / :4317)` | 5 |

## FastAPI Control-Plane Endpoints

| Method | Path | Router | Auth | Role / Permission Required | Request Schema | Response Schema | Tenant-Scoped |
|---|---|---|---|---|---|---|---|
| `GET` | `/api/v1/alerts/rules` | alerts | Bearer / OIDC / SAML | ANY (no RBAC check!) | `-` | `dict` | Y |
| `POST` | `/api/v1/alerts/rules` | alerts | Bearer / OIDC / SAML | ANY (no RBAC check!) | `AlertRuleCreate` | `AlertRule` | Y |
| `DELETE` | `/api/v1/alerts/rules/{rule_id}` | alerts | Bearer / OIDC / SAML | ANY (no RBAC check!) | `-` | `dict` | Y |
| `PATCH` | `/api/v1/alerts/rules/{rule_id}` | alerts | Bearer / OIDC / SAML | ANY (no RBAC check!) | `AlertRuleUpdate` | `AlertRule` | Y |
| `GET` | `/api/v1/alerts/webhooks` | alerts | Bearer / OIDC / SAML | ANY (no RBAC check!) | `-` | `dict` | Y |
| `POST` | `/api/v1/alerts/webhooks` | alerts | Bearer / OIDC / SAML | ANY (no RBAC check!) | `WebhookCreate` | `WebhookTarget` | Y |
| `DELETE` | `/api/v1/alerts/webhooks/{webhook_id}` | alerts | Bearer / OIDC / SAML | ANY (no RBAC check!) | `-` | `dict` | Y |
| `GET` | `/api/v1/audit-logs` | enterprise | Bearer / OIDC / SAML | admin, auditor | `-` | `dict` | Y |
| `GET` | `/api/v1/connections/agents` | connections | Bearer / OIDC / SAML | admin, auditor, operator, viewer | `-` | `dict` | Y |
| `POST` | `/api/v1/connections/agents/enroll` | connections | Enrollment Token (body) | - | `AgentEnrollRequest` | `dict` | Y |
| `GET` | `/api/v1/connections/agents/enrollment-tokens` | connections | Bearer / OIDC / SAML | admin, auditor, operator, viewer | `-` | `dict` | Y |
| `POST` | `/api/v1/connections/agents/enrollment-tokens` | connections | Bearer / OIDC / SAML | admin, operator | `EnrollmentTokenCreateRequest` | `dict` | Y |
| `DELETE` | `/api/v1/connections/agents/enrollment-tokens/{token_id}` | connections | Bearer / OIDC / SAML | admin, operator | `-` | `dict` | Y |
| `GET` | `/api/v1/connections/ai-engine` | connections | Bearer / OIDC / SAML | admin, auditor, operator, viewer | `-` | `dict` | Y |
| `PUT` | `/api/v1/connections/ai-engine` | connections | Bearer / OIDC / SAML | admin, operator | `AiEngineConfigUpsert` | `dict` | Y |
| `GET` | `/api/v1/connections/connectors` | connections | Bearer / OIDC / SAML | admin, auditor, operator, viewer | `-` | `dict` | Y |
| `POST` | `/api/v1/connections/connectors` | connections | Bearer / OIDC / SAML | admin, operator | `ConnectorConfigCreate` | `dict` | Y |
| `DELETE` | `/api/v1/connections/connectors/{connector_id}` | connections | Bearer / OIDC / SAML | admin, operator | `-` | `dict` | Y |
| `PUT` | `/api/v1/connections/connectors/{connector_id}` | connections | Bearer / OIDC / SAML | admin, operator | `ConnectorConfigUpdate` | `dict` | Y |
| `POST` | `/api/v1/connections/connectors/{connector_id}/sync` | connections | Bearer / OIDC / SAML | admin, operator | `-` | `dict` | Y |
| `GET` | `/api/v1/connections/sources` | connections | Bearer / OIDC / SAML | admin, auditor, operator, viewer | `-` | `dict` | Y |
| `POST` | `/api/v1/connections/sources` | connections | Bearer / OIDC / SAML | admin, operator | `DataSourceCreate` | `dict` | Y |
| `DELETE` | `/api/v1/connections/sources/{source_id}` | connections | Bearer / OIDC / SAML | admin, operator | `-` | `dict` | Y |
| `PUT` | `/api/v1/connections/sources/{source_id}` | connections | Bearer / OIDC / SAML | admin, operator | `DataSourceUpdate` | `dict` | Y |
| `POST` | `/api/v1/connections/sources/{source_id}/test` | connections | Bearer / OIDC / SAML | admin, operator | `-` | `dict` | Y |
| `POST` | `/api/v1/connectors/dynatrace/sync` | enterprise | Bearer / OIDC / SAML | admin, operator | `DynatraceSyncRequest` | `dict` | Y |
| `POST` | `/api/v1/connectors/manageengine/sync` | enterprise | Bearer / OIDC / SAML | admin, operator | `ManageEngineSyncRequest` | `dict` | Y |
| `POST` | `/api/v1/connectors/servicenow/sync` | topology | Bearer / OIDC / SAML | ANY (no RBAC check!) | `ServiceNowSyncRequest` | `dict` | Y |
| `POST` | `/api/v1/connectors/servicenow/webhook` | topology | Bearer / OIDC / SAML | ANY (no RBAC check!) | `dict` | `dict` | Y |
| `GET` | `/api/v1/hosts` | hosts | Bearer / OIDC / SAML | ANY (no RBAC check!) | `-` | `HostsListResponse` | Y |
| `GET` | `/api/v1/incidents` | alerts | Bearer / OIDC / SAML | ANY (no RBAC check!) | `-` | `dict` | Y |
| `PATCH` | `/api/v1/incidents/{incident_id}` | alerts | Bearer / OIDC / SAML | ANY (no RBAC check!) | `IncidentStatusUpdate` | `Incident` | Y |
| `POST` | `/api/v1/incidents/{incident_id}/acknowledge` | alerts | Bearer / OIDC / SAML | ANY (no RBAC check!) | `-` | `Incident` | Y |
| `GET` | `/api/v1/incidents/{incident_id}/rca` | rca | Bearer / OIDC / SAML | admin, auditor, operator, viewer | `-` | `dict` | Y |
| `POST` | `/api/v1/incidents/{incident_id}/rca` | rca | Bearer / OIDC / SAML | admin, operator | `-` | `dict` | Y |
| `POST` | `/api/v1/incidents/{incident_id}/resolve` | alerts | Bearer / OIDC / SAML | ANY (no RBAC check!) | `-` | `Incident` | Y |
| `GET` | `/api/v1/label/{name}/values` | promql | Bearer / OIDC / SAML | ANY (no RBAC check!) | `-` | `-` | Y |
| `GET` | `/api/v1/labels` | promql | Bearer / OIDC / SAML | ANY (no RBAC check!) | `-` | `-` | Y |
| `POST` | `/api/v1/labels` | promql | Bearer / OIDC / SAML | ANY (no RBAC check!) | `-` | `-` | Y |
| `GET` | `/api/v1/logs/query` | logs | Bearer / OIDC / SAML | ANY (no RBAC check!) | `-` | `LogsQueryResponse` | Y |
| `GET` | `/api/v1/metrics/query` | metrics | Bearer / OIDC / SAML | ANY (no RBAC check!) | `-` | `MetricsQueryResponse` | Y |
| `GET` | `/api/v1/metrics/stream` | metrics | Bearer / OIDC / SAML | ANY (no RBAC check!) | `-` | `-` | Y |
| `GET` | `/api/v1/overview` | overview | Bearer / OIDC / SAML | admin, auditor, operator, viewer | `-` | `OverviewResponse` | Y |
| `GET` | `/api/v1/query` | promql | Bearer / OIDC / SAML | ANY (no RBAC check!) | `-` | `-` | Y |
| `POST` | `/api/v1/query` | promql | Bearer / OIDC / SAML | ANY (no RBAC check!) | `-` | `-` | Y |
| `GET` | `/api/v1/query_range` | promql | Bearer / OIDC / SAML | ANY (no RBAC check!) | `-` | `-` | Y |
| `POST` | `/api/v1/query_range` | promql | Bearer / OIDC / SAML | ANY (no RBAC check!) | `-` | `-` | Y |
| `GET` | `/api/v1/resolution/candidates` | resolution | Bearer / OIDC / SAML | admin, auditor, operator, viewer | `-` | `dict` | Y |
| `POST` | `/api/v1/resolution/merge` | resolution | Bearer / OIDC / SAML | admin, operator | `ManualMergeRequest` | `dict` | Y |
| `POST` | `/api/v1/resolution/{link_id}/split` | resolution | Bearer / OIDC / SAML | admin, operator | `-` | `dict` | Y |
| `GET` | `/api/v1/series` | promql | Bearer / OIDC / SAML | ANY (no RBAC check!) | `-` | `-` | Y |
| `POST` | `/api/v1/series` | promql | Bearer / OIDC / SAML | ANY (no RBAC check!) | `-` | `-` | Y |
| `GET` | `/api/v1/sso/providers` | enterprise | Bearer / OIDC / SAML | admin | `-` | `dict` | Y |
| `POST` | `/api/v1/sso/providers` | enterprise | Bearer / OIDC / SAML | admin | `SsoProviderCreateRequest` | `dict` | Y |
| `POST` | `/api/v1/sso/saml/exchange` | enterprise | SAML Assertion (body) | - | `SamlExchangeRequest` | `dict` | Y |
| `GET` | `/api/v1/telemetry/json-endpoints` | telemetry_profiles | Bearer / OIDC / SAML | viewer | `-` | `dict` | Y |
| `POST` | `/api/v1/telemetry/json-endpoints` | telemetry_profiles | Bearer / OIDC / SAML | operator | `JsonIngestEndpointCreate` | `dict` | Y |
| `GET` | `/api/v1/telemetry/profiles` | telemetry_profiles | Bearer / OIDC / SAML | viewer | `-` | `dict` | Y |
| `POST` | `/api/v1/telemetry/profiles` | telemetry_profiles | Bearer / OIDC / SAML | operator | `MappingProfileCreate` | `dict` | Y |
| `POST` | `/api/v1/telemetry/profiles/seed-presets` | telemetry_profiles | Bearer / OIDC / SAML | operator | `-` | `dict` | Y |
| `POST` | `/api/v1/telemetry/profiles/test` | telemetry_profiles | Bearer / OIDC / SAML | viewer | `ProfileTestRequest` | `dict` | Y |
| `DELETE` | `/api/v1/telemetry/profiles/{profile_id}` | telemetry_profiles | Bearer / OIDC / SAML | operator | `-` | `dict` | Y |
| `GET` | `/api/v1/telemetry/targets` | telemetry_profiles | Bearer / OIDC / SAML | viewer | `-` | `dict` | Y |
| `POST` | `/api/v1/telemetry/targets` | telemetry_profiles | Bearer / OIDC / SAML | operator | `PollTargetCreate` | `dict` | Y |
| `DELETE` | `/api/v1/telemetry/targets/{target_id}` | telemetry_profiles | Bearer / OIDC / SAML | operator | `-` | `dict` | Y |
| `GET` | `/api/v1/topology` | topology | Bearer / OIDC / SAML | ANY (no RBAC check!) | `-` | `TopologyResponse` | Y |
| `GET` | `/api/v1/topology/cmdb-diff` | topology | Bearer / OIDC / SAML | ANY (no RBAC check!) | `-` | `CmdbDiffResponse` | Y |
| `GET` | `/healthz` | app.main | None | - | `-` | `dict` | N |
| `GET` | `/metrics` | app.main | None | - | `-` | `-` | N |

## Gateway Ingestion & Live Stream Endpoints

| Method | Path | Surface | Auth | Role Required | Request Schema | Response Schema | Tenant-Scoped |
|---|---|---|---|---|---|---|---|
| `GET` | `/healthz` (:4318) | gateway/http | None | - | `-` | `{"status":"ok"}` | N |
| `POST` | `/v1/metrics` (:4318) | gateway/otlp | Bearer / mTLS | agent/ingest | `OTLP ExportMetricsServiceRequest` | `OTLP ExportMetricsServiceResponse` | Y |
| `POST` | `/v1/logs` (:4318) | gateway/otlp | Bearer / mTLS | agent/ingest | `OTLP ExportLogsServiceRequest` | `OTLP ExportLogsServiceResponse` | Y |
| `POST` | `/api/v1/write` (:4318) | gateway/promwrite | Bearer / mTLS | agent/ingest | `Snappy Prometheus WriteRequest` | `204/200` | Y |
| `POST` | `/api/v1/ingest/json` (:4318) | gateway/jsoningest | Bearer / mTLS | agent/ingest | `JSON object/array (<=16MiB)` | `{"accepted":true,"batches":N}` | Y |
| `POST` | `/api/v1/ingest/json/{profile_or_slug}` (:4318) | gateway/jsoningest | Bearer / mTLS | agent/ingest | `JSON object/array (<=16MiB)` | `{"accepted":true,"batches":N}` | Y |
| `GET` | `/v1/live/stream` (:4318) | gateway/live | Bearer / X-Internal-Live-Key (BUG: bypassable via ?tenant_id=) | - | `-` | `text/event-stream` | Y |
| `gRPC` | `IngestService/IngestBatch` (:9443) | gateway/ingest | mTLS SPIFFE SAN | agent | `IngestBatchRequest` | `IngestBatchResponse` | Y |
| `gRPC` | `IngestService/IngestStream` (:9443) | gateway/ingest | mTLS SPIFFE SAN | agent | `stream IngestBatchRequest` | `IngestBatchResponse` | Y |
| `gRPC` | `ConfigService/PullConfig` (:9443) | gateway/config | mTLS SPIFFE SAN | agent | `PullConfigRequest` | `PullConfigResponse` | Y |
| `gRPC` | `MetricsService/Export` (:4317) | gateway/otlp | Bearer / mTLS | agent/ingest | `ExportMetricsServiceRequest` | `ExportMetricsServiceResponse` | Y |
| `gRPC` | `LogsService/Export` (:4317) | gateway/otlp | Bearer / mTLS | agent/ingest | `ExportLogsServiceRequest` | `ExportLogsServiceResponse` | Y |

## Immediate Discovery Gaps

- **Unauthenticated FastAPI routes (2):** `GET /healthz`, `GET /metrics`
- **Authenticated FastAPI routes with NO RBAC role/permission check (28):** `GET /api/v1/alerts/rules`, `POST /api/v1/alerts/rules`, `DELETE /api/v1/alerts/rules/{rule_id}`, `PATCH /api/v1/alerts/rules/{rule_id}`, `GET /api/v1/alerts/webhooks`, `POST /api/v1/alerts/webhooks`, `DELETE /api/v1/alerts/webhooks/{webhook_id}`, `POST /api/v1/connectors/servicenow/sync`, `POST /api/v1/connectors/servicenow/webhook`, `GET /api/v1/hosts`, `GET /api/v1/incidents`, `PATCH /api/v1/incidents/{incident_id}`, `POST /api/v1/incidents/{incident_id}/acknowledge`, `POST /api/v1/incidents/{incident_id}/resolve`, `GET /api/v1/label/{name}/values`, `GET /api/v1/labels`, `POST /api/v1/labels`, `GET /api/v1/logs/query`, `GET /api/v1/metrics/query`, `GET /api/v1/metrics/stream`, `GET /api/v1/query`, `POST /api/v1/query`, `GET /api/v1/query_range`, `POST /api/v1/query_range`, `GET /api/v1/series`, `POST /api/v1/series`, `GET /api/v1/topology`, `GET /api/v1/topology/cmdb-diff`
- **Missing `/readyz` endpoint** on FastAPI control plane (only `/healthz` exists).
- **Undocumented / mismatched PromQL path:** `scripts/verify-v2.2-universal-telemetry.ps1:70` calls `/api/v1/promql/query`, whereas `api/app/routers/promql.py` serves `/api/v1/query` and `/api/v1/query_range`.
- **No API token CRUD endpoint** in `enterprise.py` (tokens are currently seeded via SQL/migrator).
- **Critical SSE auth bypass (`gateway/internal/live/hub.go:180-194`):** When `internalKey` is empty (default in `gateway/cmd/gateway/main.go:105`), `GET /v1/live/stream?tenant_id=<uuid>` without `Authorization` header bypasses authentication and streams any tenant's live metrics.
