# Shell API Clients

## Overview
Typed HTTP client layer for `@zenvora/shell`, providing centralized Bearer-token/tenant header injection, structured error classification, SSO/invite auth helpers, workspace overview fetching, and saved-view CRUD with tenant-scoped `localStorage` fallback and URL allowlisting.

## Interface
- `[client.ts:ErrorCauseClass]` — Union `'network' | 'permission' | 'not_found' | 'server' | 'unknown'`.
- `[client.ts:SerializedApiError]`, `[client.ts:ApiErrorOptions]` — Plain serializable error shape compatible with Redux state.
- `[client.ts:classifyHttpStatus]` — Maps HTTP status (`401`/`403` -> `'permission'`, `404` -> `'not_found'`, `>=500` -> `'server'`, `0` -> `'network'`, else `'unknown'`).
- `[client.ts:ApiError]` — `Error` subclass carrying `status`, `requestId`, `causeClass`, and `detail`.
- `[client.ts:serializeApiError]` — Normalizes `ApiError`, `Error`, `string`, or error-like objects to `SerializedApiError`.
- `[client.ts:setApiTenantId]`, `[client.ts:getApiTenantId]` — Module-level active `X-Tenant-ID` accessor/mutator.
- `[client.ts:apiFetch]` — `<T>(path: string, token: string, init?: RequestInit) => Promise<T>`; injects `Authorization`, `X-Tenant-ID`, `Accept`, and JSON `Content-Type`; parses FastAPI string/array `detail` and `X-Request-ID`/`request_id`; handles `204` as `undefined`.
- `[authApi.ts:discoverSsoByEmail]` — `POST /api/v1/auth/sso/discover` with trimmed email.
- `[authApi.ts:acceptInvite]` — `POST /api/v1/auth/invites/accept` with trimmed `token` and `display_name`.
- `[authApi.ts:classifyAuthError]`, `[authApi.ts:mapAuthErrorMessage]` — Maps errors/contexts (`'login' | 'sso' | 'invite' | 'session'`) to `AuthErrorCode` (`'wrong_credentials' | 'locked_account' | 'sso_failed' | 'expired_session' | 'no_permission' | 'invite_invalid' | 'unknown'`) and plain-language guidance.
- `[authApi.ts:SsoDiscoveredProvider]`, `[authApi.ts:SsoDiscoveryResponse]`, `[authApi.ts:AcceptInviteInput]`, `[authApi.ts:AcceptInviteResponse]`, `[authApi.ts:AuthErrorCode]`, `[authApi.ts:AuthErrorGuidance]`, `[authApi.ts:ClassifyAuthErrorContext]`.
- `[overviewApi.ts:fetchOverview]` — `GET /api/v1/overview` returning `OverviewResponse` (`SubsystemStatus`, `DataSourceHealthItem`, `ConnectorHealthItem`, `AiEngineHealth`, `AgentFootprintSummary`).
- `[savedViewsApi.ts:listSavedViews]`, `[savedViewsApi.ts:createSavedViewApi]`, `[savedViewsApi.ts:patchSavedViewApi]`, `[savedViewsApi.ts:deleteSavedViewApi]` — CRUD against `/api/v1/saved-views`.
- `[savedViewsApi.ts:loadLocalSavedViews]`, `[savedViewsApi.ts:saveLocalSavedViews]` — Tenant-scoped `localStorage` persistence under `hb.savedViews.<tenantId>`.
- `[savedViewsApi.ts:buildSavedViewUrl]` — Builds a canonical internal route from a static scope allowlist (`servers`, `logs`, `problems`, `metrics`) and `URLSearchParams`.
- `[savedViewsApi.ts:SavedViewScope]`, `[savedViewsApi.ts:SavedViewVisibility]`, `[savedViewsApi.ts:SavedViewPermissionLevel]`, `[savedViewsApi.ts:SavedViewItem]`, `[savedViewsApi.ts:CreateSavedViewInput]`, `[savedViewsApi.ts:PatchSavedViewInput]`, `[savedViewsApi.ts:ListSavedViewsOptions]`.

## Invariants
- `[client.ts:apiFetch]` — Always re-throws `AbortError` untouched; wraps other network errors as `ApiError(0, ..., { causeClass: 'network' })`; returns `undefined` on HTTP `204`.
- `[client.ts:apiFetch]` — Only sets `X-Tenant-ID` if `activeApiTenantId` is non-empty and the caller did not already provide an `X-Tenant-ID` header.
- `[savedViewsApi.ts:buildSavedViewUrl]` — Static `SCOPE_PATHS` allowlist prevents arbitrary URL injection; unknown scopes default to `'/home'`.
- `[savedViewsApi.ts:normalizeSavedView]` — Coerces `visibility` to `'workspace'` or `'private'`, discarding `'team'` even though `SavedViewVisibility` permits `'team'`.
- `[savedViewsApi.ts:isValidSavedView]` — Requires non-empty string `id`, valid `scope`, and non-empty string `name`.

## Side Effects
- `[client.ts:setApiTenantId]` — Mutates module-level `activeApiTenantId` singleton.
- `[client.ts:apiFetch]` — Executes HTTP requests via `fetch()`.
- `[savedViewsApi.ts:loadLocalSavedViews]`, `[savedViewsApi.ts:saveLocalSavedViews]` — Reads/writes `window.localStorage` under `hb.savedViews.<tenantId>` (swallowing quota/privacy-mode errors).

## Verification
```bash
npm --prefix ui test
```
