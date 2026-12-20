# Phase 18: Real Systems Early & Platform Self-Monitoring - Pattern Map

**Mapped:** 2026-12-20
**Files analyzed:** 26
**Analogs found:** 24 / 26

## File Classification

| New/Modified File | Role | Data Flow | Closest Analog | Match Quality |
|---|---|---|---|---|
| `connectors/servicenow/client.py` | service | request-response | `connectors/servicenow/client.py` | exact |
| `connectors/servicenow/mapper.py` | utility | transform | `connectors/servicenow/mapper.py` | exact |
| `connectors/dynatrace/client.py` | service | request-response | `connectors/dynatrace/client.py` | exact |
| `connectors/manageengine/client.py` | service | request-response | `connectors/manageengine/client.py` | exact |
| `connectors/manageengine/sdp_client.py` | service | request-response | `connectors/manageengine/client.py` | exact |
| `connectors/manageengine/sdp_mapper.py` | utility | transform | `connectors/manageengine/mapper.py` | exact |
| `connectors/manageengine/sdp_sync.py` | service | CRUD | `connectors/manageengine/sync.py` | exact |
| `connectors/manageengine/sdp_mock.py` | test | request-response | `connectors/manageengine/mock_server.py` | exact |
| `connectors/tests/test_manageengine.py` | test | request-response | `connectors/tests/test_manageengine.py` | exact |
| `mapper/profile.go` | model | transform | `mapper/profile.go` | exact |
| `collectors/internal/restapi/collector.go` | service | request-response | `collectors/internal/restapi/collector.go` | exact |
| `collectors/internal/restapi/contract_fixtures_test.go` | test | transform | `collectors/internal/restapi/collector_test.go` | exact |
| `scripts/sanitize_fixture.py` | utility | file-I/O | `None` (no fixture sanitizer yet) | no-analog |
| `tests/contracts/fixtures/v1/vendors/*/*.json` | config | file-I/O | `tests/contracts/test_phase48_conformance.py` | role-match |
| `tests/contracts/test_vendor_contracts.py` | test | transform | `tests/contracts/test_phase48_conformance.py` | exact |
| `api/app/config.py` | config | request-response | `api/app/config.py` | exact |
| `api/app/main.py` | controller | request-response | `api/app/main.py` | exact |
| `api/app/services/health_probe.py` | service | request-response | `api/app/services/health_probe.py` | exact |
| `deploy/airgap/build-bundle.sh` | config | batch | `deploy/airgap/build-bundle.sh` | exact |
| `deploy/airgap/build-bundle.ps1` | config | batch | `deploy/airgap/build-bundle.ps1` | exact |
| `scripts/verify-helm-smoke.sh` | test | request-response | `scripts/verify-phase6-delivery.sh` | role-match |
| `scripts/verify-airgap-timed.sh` | test | batch | `scripts/verify-phase6-delivery.sh` | role-match |
| `gateway/cmd/gateway/listeners.go` | controller | request-response | `gateway/cmd/gateway/listeners.go` | exact |
| `collectors/cmd/collectors/main.go` | controller | request-response | `gateway/cmd/gateway/listeners.go` | role-match |
| `storage/cmd/writer/main.go` | controller | request-response | `gateway/cmd/gateway/listeners.go` | role-match |
| `docs/runbooks/platform-self-monitoring.md` | config | file-I/O | `deploy/airgap/backup-restore.md` | role-match |

---

## Pattern Assignments

### `connectors/servicenow/client.py` & `connectors/servicenow/mapper.py` (service/utility, request-response/transform)

**Analog:** `connectors/servicenow/client.py` (self-modify) & `connectors/servicenow/mapper.py` (self-modify)

**Auth & Client Construction pattern** (`connectors/servicenow/client.py:170-186`):
```python
async def __aenter__(self) -> ServiceNowClient:
    headers: dict[str, str] = {"Accept": "application/json"}
    if self.config.bearer_token:
        headers["Authorization"] = f"Bearer {self.config.bearer_token}"

    auth: tuple[str, str] | None = None
    if not self.config.bearer_token and self.config.username and self.config.password:
        auth = (self.config.username, self.config.password)

    self._client = httpx.AsyncClient(
        base_url=self._base_url,
        headers=headers,
        auth=auth,
        timeout=self.config.timeout_seconds,
        transport=self._transport,
    )
    return self
```

**JSON Response & Incremental Query pattern** (`connectors/servicenow/client.py:277-278, 330-346`):
- Guard `response.json()` (line 277) against `ValueError` (PDI hibernation HTML `200`/`503`) and raise `ServiceNowClientError(..., error_class="transient")`.
- Append `^ORDERBYsys_id` to `query` (lines 330-334) and pass `"sysparm_exclude_reference_link": "true"` in `params` (lines 339-343).

**Reference Object Extraction pattern** (`connectors/servicenow/mapper.py:32-45`):
```python
def _extract_ref_value(field: Any) -> str | None:
    """Extract a ServiceNow reference sys_id or string value."""
    if field is None:
        return None
    if isinstance(field, Mapping):
        for key in ("value", "sys_id", "display_value"):
            val = field.get(key)
            if isinstance(val, str) and val.strip():
                return val.strip()
        return None
```

---

### `connectors/dynatrace/client.py` (service, request-response)

**Analog:** `connectors/dynatrace/client.py` (self-modify)

**Config & Rate-Limit Backoff pattern** (`connectors/dynatrace/client.py:122, 163-176`):
- Raise `page_size` upper bound (`le=500` at line 122 -> `le=4000`).
- Extend `_compute_retry_delay` (lines 163-176) to parse `X-RateLimit-Reset` when `Retry-After` is absent.
- Pass explicit `from_time` in `fetch_entities` (lines 267-282) when caller omits it (avoid Dynatrace's `now-2h` server default).

---

### `connectors/manageengine/sdp_client.py` (service, request-response)

**Analog:** `connectors/manageengine/client.py`

**Imports & Error Classification pattern** (`connectors/manageengine/client.py:1-49`):
```python
from __future__ import annotations

import asyncio
import ipaddress
import logging
import random
import socket
from collections.abc import Awaitable, Callable
from typing import Any
from urllib.parse import urlparse

import httpx
from pydantic import BaseModel, Field

from connectors.manifests.errors import (
    RETRYABLE_ERROR_CLASSES,
    ClassifiedConnectorError,
    ConnectorErrorClass,
    classify_http_status,
)
```

**Config & Secret Redaction pattern** (`connectors/manageengine/client.py:113-124`):
- Use `Field(min_length=1, repr=False)` for `authtoken` / OAuth tokens so credentials never appear in `repr()` or logs.
- Reuse `_validate_base_url` (`connectors/manageengine/client.py:51-70`) calling `api.app.ssrf.validate_webhook_url` with `_fallback_validate_url` fallback.

**Auth & Pagination pattern** (`connectors/manageengine/client.py:145-156, 239-269`):
- Set `"authtoken": self.config.auth_token` (or `"Authorization": f"Zoho-oauthtoken {self.config.auth_token}"` for Cloud) in `__aenter__`.
- Adapt `_paginate` to send `input_data=json.dumps({"list_info": {"row_count": page_size, "start_index": start_index, "get_total_count": True}})` against `/api/v3/assets`, `/api/v3/cmdb/ci`, `/api/v3/requests`, checking `list_info.has_more_rows`.

---

### `connectors/manageengine/sdp_mapper.py` (utility, transform)

**Analog:** `connectors/manageengine/mapper.py`

**Imports & Pure Mapping pattern** (`connectors/manageengine/mapper.py:1-19, 48-93`):
```python
from __future__ import annotations

from collections.abc import Mapping
from datetime import UTC, datetime
from typing import Any
from uuid import UUID

from connectors.canonical.models import (
    AlertSeverity,
    CanonicalAlert,
    CanonicalEntity,
    CanonicalRelationship,
    normalize_fqdn,
    normalize_ip,
    normalize_short_hostname,
)
```
- Map ServiceDesk Plus assets/CIs to `CanonicalEntity(tenant_id=..., source_system="manageengine_sdp", external_id=...)` and requests to `CanonicalAlert`.

---

### `connectors/manageengine/sdp_sync.py` (service, CRUD)

**Analog:** `connectors/manageengine/sync.py`

**Tenant RLS & EntityResolutionService pattern** (`connectors/manageengine/sync.py:77-116`):
```python
with conn.cursor() as cur:
    cur.execute("SELECT set_config('app.tenant_id', %s, true)", (str(tenant_id),))
    for entity in (*devices, *iface_entities):
        res = resolver.resolve_entity(cur, tenant_id, entity)
        ext_to_uuid[entity.external_id] = res.canonical_entity_id
```
- Persist watermark in `connector_watermarks` with `connector_kind="manageengine_sdp"`.

---

### `connectors/manageengine/sdp_mock.py` (test, request-response)

**Analog:** `connectors/manageengine/mock_server.py`

**Windows-safe ThreadingHTTPServer pattern** (`connectors/manageengine/mock_server.py:85-92, 121-139`):
```python
class _Handler(BaseHTTPRequestHandler):
    def address_string(self) -> str:
        # Bypass Windows reverse-DNS lookup on 127.0.0.1.
        return self.client_address[0]

    def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
        return
```
- Serve `/api/v3/assets`, `/api/v3/cmdb/ci`, `/api/v3/requests` parsing `input_data` query JSON and returning `{"response_status": [{"status_code": 2000}], "list_info": {"has_more_rows": ...}, ...}`.

---

### `mapper/profile.go` & `collectors/internal/restapi/collector.go` (model/service, transform/request-response)

**Analog:** `mapper/profile.go` & `collectors/internal/restapi/collector.go` (self-modify)

**Additive Profile Fields pattern** (`mapper/profile.go:56-66`):
```go
type Profile struct {
	ID               string           `json:"id"`
	Name             string           `json:"name"`
	VendorFamily     string           `json:"vendor_family"`
	AuthConfig       AuthConfig       `json:"auth_config"`
	PaginationConfig PaginationConfig `json:"pagination_config"`
	MappingRules     []MappingRule    `json:"mapping_rules"`
	LabelBudget      LabelBudget      `json:"label_budget"`
	Version          int              `json:"version"`
}
```
- Add optional `RequestMethod string` (`json:"request_method,omitempty"`, validated as `""` / `"GET"` / `"POST"`), `RequestBody string` (`json:"request_body,omitempty"`), and `RequestHeaders map[string]string` (`json:"request_headers,omitempty"`).

**SSRF-Guarded Request Construction pattern** (`collectors/internal/restapi/collector.go:190-210`):
```go
if _, _, err := ValidateAndResolveURL(ctx, pageURL, target.ssrfPolicy()); err != nil {
    return nil, err
}

for attempt := 0; attempt < 2; attempt++ {
    req, err := http.NewRequestWithContext(ctx, http.MethodGet, pageURL, nil)
```
- Replace `http.MethodGet, pageURL, nil` at line 202 with `method` (`GET` default, `POST` when configured) and bounded `strings.NewReader(body)` + `Content-Type: application/json` when `POST`. Keep `ValidateAndResolveURL` and `c.auth.Apply` unchanged (`[HUMAN REVIEW]` gate).

---

### `collectors/internal/restapi/contract_fixtures_test.go` (test, transform)

**Analog:** `collectors/internal/restapi/collector_test.go`

**`httptest.NewTLSServer` Replay pattern** (`collectors/internal/restapi/collector_test.go:19-78`):
```go
srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
    ...
}))
defer srv.Close()

pool := x509.NewCertPool()
pool.AddCert(srv.Certificate())

col := NewCollector(vault.NewStaticDevProvider(nil))
envs, err := col.Collect(context.Background(), Target{
    TenantID:             "t1",
    SiteID:               "dc1",
    TargetID:             "redfish-srv-1",
    BaseURL:              srv.URL,
    EndpointPath:         "/redfish/v1/Storage/1/Volumes",
    AllowLoopbackForTest: true,
    RootCAs:              pool,
    Profile:              ...,
})
```
- Load JSON files from `../../../tests/contracts/fixtures/v1/vendors/` and assert exact metric names, label keys/values, and sample values.

---

### `tests/contracts/test_vendor_contracts.py` (test, transform)

**Analog:** `tests/contracts/test_phase48_conformance.py`

**Repo-Relative Fixture Loading pattern** (`tests/contracts/test_phase48_conformance.py:23-27`):
```python
REPO_ROOT = Path(__file__).resolve().parents[2]
CONTRACTS_DIR = REPO_ROOT / "contracts" / "v1"
FIXTURES_DIR = REPO_ROOT / "tests" / "contracts" / "fixtures" / "v1"
```
- Load `FIXTURES_DIR / "vendors" / ...` JSON fixtures and replay through `connectors.{servicenow,dynatrace,manageengine}` mappers, asserting canonical output and absence of secret/PII keys.

---

### `api/app/config.py`, `api/app/main.py`, & `api/app/services/health_probe.py` (config/controller/service, request-response)

**Analog:** `api/app/config.py`, `api/app/main.py`, `api/app/services/health_probe.py` (self-modify)

**Settings Env Parsing pattern** (`api/app/config.py:46-57`):
```python
@classmethod
def from_env(cls) -> Settings:
    return cls(
        pg_app_dsn=os.environ.get(
            "ZENVORA_PG_APP_DSN",
            "postgresql://zenvora_app:dev_app_pw@127.0.0.1:5432/zenvora",
        ),
        ch_host=os.environ.get("ZENVORA_CH_HOST", "127.0.0.1"),
        ch_port=int(os.environ.get("ZENVORA_CH_PORT", "8123")),
```
- Add `valkey_host: str = "127.0.0.1"` and `valkey_port: int = 6379` (parsed from `ZENVORA_VALKEY_URL` or `ZENVORA_VALKEY_HOST` / `ZENVORA_VALKEY_PORT`), then replace `("127.0.0.1", 6379)` in `api/app/main.py:158` and `api/app/services/health_probe.py:47` with `(cfg.valkey_host, cfg.valkey_port)` / `(settings.valkey_host, settings.valkey_port)`.

---

### `deploy/airgap/build-bundle.sh` & `deploy/airgap/build-bundle.ps1` (config, batch)

**Analog:** `deploy/airgap/build-bundle.sh` & `deploy/airgap/build-bundle.ps1` (self-modify)

**Image Pull/Save Loop pattern** (`deploy/airgap/build-bundle.sh:60-76` & `build-bundle.ps1:68-82`):
```bash
IMAGES=(
  "docker.io/apache/kafka:4.3.2|kafka-4.3.2.tar"
  "docker.io/clickhouse/clickhouse-server:26.8.55-alpine|clickhouse-server-26.8.55-alpine.tar"
  "docker.io/pgvector/pgvector:0.8.7-pg19-trixie|pgvector-0.8.7-pg19-trixie.tar"
  "docker.io/valkey/valkey:9.2.1-alpine|valkey-9.2.1-alpine.tar"
  "docker.io/chrislusf/seaweedfs:4.56|seaweedfs-4.56.tar"
)
```
- Extend to build/tag (from repo Dockerfiles or local image cache) and `save` the 5 Zenvora images defined in `deploy/airgap/manifest.yaml:40-60` (`zenvora-gateway-0.1.0.tar`, `zenvora-storage-writer-0.1.0.tar`, `zenvora-collectors-0.1.0.tar`, `zenvora-api-0.1.0.tar`, `zenvora-ui-0.1.0.tar`).

---

### `scripts/verify-helm-smoke.sh` & `scripts/verify-airgap-timed.sh` (test, request-response/batch)

**Analog:** `scripts/verify-phase6-delivery.sh`

**Helm Lint/Template + Live Probe pattern** (`scripts/verify-phase6-delivery.sh:32-44, 51-56`):
```bash
if command -v helm >/dev/null 2>&1; then
  helm lint "$CHART_DIR"
  helm lint "$CHART_DIR" -f "$CHART_DIR/values-lite.yaml"
  helm lint "$CHART_DIR" -f "$CHART_DIR/values-openshift.yaml"
else
  podman run --rm --entrypoint sh -v "${CHART_DIR}:/chart:ro,Z" docker.io/alpine/helm:latest -c "..."
fi
```
- Follow `set -euo pipefail`, `ROOT_DIR` resolution, `kubectl wait --for=condition=Ready pod`, `/healthz` + `/readyz` + `/metrics` curls, and wall-clock `date +%s` `< 1800s` assertion for `verify-airgap-timed.sh`.

---

### `gateway/cmd/gateway/listeners.go`, `collectors/cmd/collectors/main.go`, `storage/cmd/writer/main.go` (controller, request-response)

**Analog:** `gateway/cmd/gateway/listeners.go` & `gateway/cmd/gateway/listeners_test.go`

**HTTP Health Mux pattern** (`gateway/cmd/gateway/listeners.go:81-91`):
```go
func registerHealthz(mux *http.ServeMux) {
	mux.HandleFunc("/healthz", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"status":"ok"}`))
	})
}
```
- Register `/readyz` (checking dependency readiness) and `/metrics` (Prometheus text exposition `text/plain; version=0.0.4; charset=utf-8` backed by `sync/atomic` counters/gauges, zero external Go deps) on gateway (`:8081` per `deploy/helm/zenvora/values.yaml:147`), collectors (`:8082`), and storage-writer (`:8083`).
- Follow `gateway/cmd/gateway/listeners_test.go` (`httptest.NewRequest` + `httptest.NewRecorder`) for unit tests.

---

### `docs/runbooks/platform-self-monitoring.md` (config, file-I/O)

**Analog:** `deploy/airgap/backup-restore.md`

**Operator Runbook Markdown pattern** (`deploy/airgap/backup-restore.md:1-33`):
- Numbered `## N. <Subsystem>` sections with `### Symptoms / Alert`, `### Diagnostics` (copy-pasteable `kubectl` / `curl /metrics` commands), and `### Remediation` steps covering all 7 subsystems (`gateway`, `kafka`, `storage-writer`, `clickhouse`, `postgres`, `valkey`, `collectors`).

---

## Shared Patterns

### SSRF Protection (`api/app/ssrf.py` & `collectors/internal/restapi/ssrf.go`)
**Source:** `connectors/manageengine/client.py:51-70` (Python) and `collectors/internal/restapi/collector.go:197-199` (Go)
**Apply to:** All connector clients (`servicenow`, `dynatrace`, `manageengine`, `sdp_client`) and `restapi.Collector` (`POST` + pagination `next_link` URLs).
```go
if _, _, err := ValidateAndResolveURL(ctx, pageURL, target.ssrfPolicy()); err != nil {
    return nil, err
}
```

### Bounded-Cardinality Self-Monitoring Labels
**Source:** `docs/architecture/phase-48/pipeline-health-observability.md:10-16`
**Apply to:** All `/metrics` handlers in `gateway/`, `collectors/`, `storage/writer/`, and `api/`.
- Max `<= 8` labels per internal metric, `<= 64` bytes per label value; never emit `host_id`, `entity_id`, `external_id`, `target_ip`, `endpoint_url`, `request_id`, `series_id`, `error_message`, or `secret_ref`.

### Windows-Safe Local Mock HTTP Servers
**Source:** `connectors/manageengine/mock_server.py:85-92`
**Apply to:** `connectors/manageengine/sdp_mock.py` and any new Python `ThreadingHTTPServer` mocks (`address_string` returns `self.client_address[0]` to avoid Windows reverse-DNS 2-3s latency spikes).

---

## No Analog Found

| File | Role | Data Flow | Reason |
|---|---|---|---|
| `scripts/sanitize_fixture.py` | utility | file-I/O | No deterministic JSON fixture secret/PII sanitizer script exists yet; use Python stdlib (`json`, `re`, `ipaddress`, `pathlib`, `argparse`) |
| `tests/contracts/fixtures/v1/vendors/*/*.json` | config | file-I/O | First vendor-response drift fixture directory (`tests/contracts/fixtures/v1/` currently only has `positive/` and `negative/` schema fixtures) |

---

## Metadata

**Analog search scope:** `connectors/`, `collectors/`, `mapper/`, `gateway/`, `storage/`, `api/`, `deploy/`, `scripts/`, `tests/contracts/`, `docs/`
**Files scanned:** 20+ source, test, config, and doc files
**Pattern extraction date:** 2026-12-20
