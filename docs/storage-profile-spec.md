# Zenvora Storage Profile Specification (`zenvora/storage-profile/v1`)

**Status:** Draft (Phase 43 / `ST-03`)  
**Schema:** [`storage/profiles/schema/storage-profile.v1.schema.json`](../storage/profiles/schema/storage-profile.v1.schema.json)  
**Validator:** [`scripts/validate-storage-profile.py`](../scripts/validate-storage-profile.py)  
**Source spec:** [`ai-workspace/prompts/specs/04-storage-module.md`](../ai-workspace/prompts/specs/04-storage-module.md)

## 1. Purpose

A **storage profile pack** is a declarative, versioned YAML (or JSON) document that tells the Zenvora Go site collector (`collectors/internal/restapi/`) how to authenticate, discover, poll, paginate, transform, and emit vendor-neutral storage inventory, relationships, metrics, and health states for a storage array or storage manager.

Keeping vendor quirks in declarative profiles (rather than bespoke Go services) enforces three architectural rules from ADR D2/D6/D7:

1. **One engine, many vendors:** Hitachi, NetApp, Dell, and Redfish/Swordfish are profile packs on the same collector engine.
2. **Allowlist-based read safety:** Read-only safety is enforced by an explicit operation allowlist (`method` + `path` + `reads: true`), not by assuming `GET`-only. Vendors that serve read-only metrics via `POST` (e.g., Dell PowerStore `POST /api/rest/metrics/generate`) are supported only when explicitly allowlisted and reviewed.
3. **Engine-enforced hard budgets:** Maximum API calls, elapsed seconds, fan-out, pages, and response bytes are capped by the Go collector engine itself; profile values can only tighten those ceilings, never raise them.

## 2. Top-Level Structure

Every profile MUST declare `apiVersion: zenvora/storage-profile/v1` and the following sections:

| Field | Required | Description |
|---|---|---|
| `apiVersion` | Yes | Must be `"zenvora/storage-profile/v1"`. |
| `id` | Yes | Unique pack identifier slug (`^[a-z0-9][a-z0-9-]*$`). |
| `vendor` | Yes | Vendor slug (e.g., `hitachi`, `dell`, `netapp`, `redfish`). |
| `product` | Yes | Product or API family slug (e.g., `vsp-block`, `powerstore`, `ontap`). |
| `source_level` | Yes | `array` (single array endpoint) or `manager` (multi-array console such as VSP 360 or Configuration Manager). |
| `status` | Yes | `experimental`, `supported`, or `deprecated`. Packs MUST stay `experimental` until validated against a real array. |
| `min_version` | No | Minimum supported vendor API/firmware version string. |
| `max_version` | No | Maximum supported vendor API/firmware version string. |
| `auth` | Yes | Authentication configuration (Section 3). |
| `allowlist` | Yes | Non-empty list of permitted read operations (Section 4). |
| `budgets` | Yes | Per-poll hard resource ceilings (Section 5). |
| `pagination` | No | Default pagination strategy applied unless overridden by a step (Section 6). |
| `pipeline` | Yes | Non-empty ordered list of declarative pipeline steps (Section 7). |
| `health_rules` | No | Relative path to the pack's YAML/CEL health rule bundle. |
| `headers` | No | Static non-secret HTTP headers sent on every request (e.g., `X-EMC-REST-CLIENT: "true"` for Dell Unity). |

### Distinct Hitachi product packs

Per the Phase 43 research audit, Hitachi packs are distinct and MUST NOT be merged into a single profile:

- `hitachi-configuration-manager`: array/manager `session_login` (`POST /ConfigurationManager/v1/objects/storages/{storage_device_id}/sessions`, `Authorization: Session <token>`).
- `hitachi-vsp360`: manager-level `oauth2_client_credentials` (`POST /platform/public/auth/token`, `Authorization: Bearer <token>`).
- `hitachi-ops-center-analyzer`: existing v2.2 preset in `api/app/telemetry_presets.py:94-103` (`POST /Baseurl/security/v1/sessions`, `Authorization: Bearer <token>`).

## 3. Authentication (`auth`)

Supported `auth.type` values:

| Type | Description | Typical Vendor |
|---|---|---|
| `none` | No authentication (lab/simulators only). | Local mock servers |
| `basic` | HTTP Basic auth header on every request. | NetApp ONTAP, Dell PowerMax |
| `bearer_static` | Static bearer token resolved from `secret_ref`. | Long-lived API token devices |
| `session_login` | Calls a login endpoint to obtain a session token and/or cookie; reuses until expiry or `401`. | Hitachi CM, Dell PowerStore, Dell Unity |
| `oauth2_client_credentials` | Posts client ID/secret to a token endpoint; refreshes at ~80% of `expires_in`. | Hitachi VSP 360, ONTAP 9.14.1+ |
| `client_cert` | Mutual TLS client certificate and key resolved via `secret_ref`. | NetApp ONTAP cert auth |

### Explicit `auth.login.method` (`GET` or `POST`)

Because `collectors/internal/restapi/auth.go:151` previously hardcoded `POST` for `session_login`, profiles MUST specify `auth.login.method` explicitly as either `GET` or `POST`:

- **Hitachi Configuration Manager:** `method: POST`, `path: /ConfigurationManager/v1/objects/storages/{storage_device_id}/sessions`, token extracted from JSON body (`token`), applied as `Authorization: Session <token>`.
- **Dell PowerStore:** `method: GET`, `path: /api/rest/login_session` with HTTP Basic auth, returning a session cookie plus a `DELL-EMC-TOKEN` response header that must be echoed on subsequent requests.

### Token extraction, cookies, and CSRF echo

| Field | Purpose |
|---|---|
| `auth.extract.token` | `{ from: "body" \| "header", path?: "<gjson>", header?: "<name>" }` |
| `auth.extract.csrf` | `{ from: "header" \| "body", header?: "<name>", path?: "<gjson>", echo_header?: "<name>" }` |
| `auth.extract.expires_in_path` | Optional GJSON path to TTL seconds in login/token response. |
| `auth.apply.header` | Header name used to send the token (default `Authorization`). |
| `auth.apply.scheme` | Optional auth scheme prefix (e.g., `Session`, `Bearer`). |
| `auth.apply.cookie_jar` | Boolean; enables a per-target in-memory cookie jar. |
| `auth.apply.csrf_echo_header` | Header name on which a captured CSRF/session token is echoed. |
| `auth.relogin_on` | List of HTTP status codes triggering single-flight re-authentication (e.g., `[401]`). |
| `auth.logout` | Optional `{ method: "DELETE" \| "POST", path: "<path>" }` called cleanly on shutdown. |
| `auth.version_probe` | Optional `{ method: "GET", path: "<path>", version_path: "<gjson>" }` run before/after login. |

Secrets are never embedded in a profile pack. Credentials are always resolved at runtime by the site collector from Vault (`tenants/<tenant_id>/<secret_ref>`).

## 4. Operation Allowlist (`allowlist`)

Every outbound HTTP request made by a pipeline step (`request`, `foreach`, or `async_job`) MUST match an entry in `allowlist` on both HTTP method and path template, and that entry MUST explicitly set `reads: true`.

```yaml
allowlist:
  - method: GET
    path: /api/rest/appliance
    reads: true
  - method: POST
    path: /api/rest/metrics/generate
    reads: true
    rationale: "Dell PowerStore serves read-only metrics via POST /api/rest/metrics/generate."
```

Rules:
- Allowed methods are `GET`, `POST`, and `HEAD`. Write methods (`PUT`, `PATCH`, `DELETE`) are forbidden in v1 profiles (except `auth.logout`, which is lifecycle-only).
- `reads: true` is mandatory on every allowlist entry; omitting it or setting `reads: false` fails validation.
- `POST` entries SHOULD include a non-empty `rationale` explaining why the endpoint is read-only.
- Path matching treats `{placeholder}` segments (e.g., `{port_id}` and `{item.portId}`) as single-segment wildcards. Any step referencing an unlisted `(method, path)` fails validation.

## 5. Hard Budgets (`budgets`)

All five budget fields are required integers with engine-enforced upper ceilings:

| Field | Min | Hard Ceiling | Notes |
|---|---:|---:|---|
| `max_calls` | 1 | `5000` | Maximum HTTP calls per target poll cycle. |
| `max_seconds` | 1 | `300` | Wall-clock timeout per poll cycle. |
| `max_fanout` | 1 | `128` | Maximum items expanded by a single `foreach` step. |
| `max_pages` | 1 | `100` | Maximum pages fetched by a single `paginate` step. |
| `max_bytes` | 1 | `16777216` | Maximum response body size (16 MiB, matching `SSRFPolicy`). |

If a poll exceeds any budget, the collector aborts the poll and reports a clear budget-exceeded status; it never runs unbounded.

## 6. Pagination (`pagination`)

Supported `pagination.type` values:

| Type | Key Fields | Notes |
|---|---|---|
| `none` | — | Single-response endpoint. |
| `offset` | `limit_param`, `offset_param` | Offset/limit paging (e.g., Hitachi Ops Center Analyzer). |
| `cursor` | `cursor_param`, `cursor_path` | Opaque cursor token returned in body. |
| `next_link` | `next_path` | Relative or absolute next-page link (e.g., ONTAP `_links.next.href`). |
| `page_token` | `page_token_param`, `page_token_path` | Token-based paging query parameter. |

> **Redfish / Swordfish note:** Per DMTF Redfish DSP0266, collection pagination uses **`Members@odata.nextLink`**, not bare `@odata.nextLink` (as currently written in `api/app/telemetry_presets.py:72`). New Redfish/Swordfish profiles MUST set `next_path: Members@odata.nextLink`.

## 7. Pipeline Step Types (`pipeline`)

Only **8 declarative step types** are permitted in `pipeline`:

| Step Type | Purpose |
|---|---|
| `request` | Execute one HTTP call (`method`, `path`, optional `query`, `body`, `headers`) matching the `allowlist`. |
| `paginate` | Paginate a preceding or inline request using `none\|offset\|cursor\|next_link\|page_token` up to `max_pages`. |
| `foreach` | Fan out over items emitted by a prior step (`from`), executing an allowlisted `request` capped by `max_fanout`. |
| `async_job` | Submit an allowlisted job request, poll a status endpoint with backoff, fetch the result, and optionally abort on timeout. |
| `join` | Join two or more named step result sets on key expressions (e.g., host groups + WWNs + port details + LUNs). |
| `map` | Transform payloads into neutral storage entities or metrics using GJSON paths and cost-limited CEL (`<= 10,000`). |
| `derive` | Compute derived fields (e.g., `configured_paths`, `active_paths`) via sandboxed CEL expressions. |
| `emit` | Emit normalized inventory objects, relationships, metrics, or health states to the collector output stream. |

Each step MUST have a unique `id` and a `type` in the 8-value enum above. Any unknown step type is rejected by both the JSON Schema and the validator CLI.

## 8. Validation

Validate profiles locally and in CI using the zero-new-dependency validator CLI:

```powershell
api\.venv\Scripts\python.exe scripts\validate-storage-profile.py `
  storage\profiles\samples\hitachi-configuration-manager.yaml `
  storage\profiles\samples\dell-powerstore.yaml
```

The validator checks:
- `apiVersion`, required metadata, and enum values
- `auth.type` and explicit `auth.login.method` (`GET`/`POST`) for `session_login`
- `allowlist` presence, non-emptiness, allowed methods, leading `/`, and `reads: true`
- All five `budgets` hard ceilings
- `pagination.type` and `pagination.max_pages` ceiling
- Unique step IDs, valid 8 step types, and allowlist cross-check for every `request`, `foreach`, and `async_job` HTTP operation
