# mfe-connections src

## Overview

Source implementation for `@zenvora/mfe-connections`: tabbed Connections Hub view (`ConnectionsHubView.tsx`), REST clients (`connectionsApi.ts`, `storageSourcesApi.ts`), Redux Toolkit lazy-loaded slice (`connectionsSlice.ts`), URL/`secret_ref`/mapping validation (`validation.ts`), error classifier (`errorClassifier.ts`), demo fixtures (`demoFixtures.ts`), StyleX styles (`connections.stylex.ts`), plus [`./catalog/README.md`](./catalog/README.md), [`./components/README.md`](./components/README.md), and [`./tabs/README.md`](./tabs/README.md).

## Interface

- `[index.ts:*]` — Re-exports `ConnectionsHubView`, `AddServerWizard`, `RemoteMonitorWizard`, `StorageOnboardingWizard`, `StorageSourcesTab`, `connectionsSlice` (and `injectedConnectionsReducer`/actions/types), `connectionsApi` functions/types, `validation.ts` helpers, and `demoFixtures.ts` helpers.
- `[ConnectionsHubView.tsx:ConnectionsHubView]` — Top-level hub coordinating 9 tabs (`servers`, `network`, `cloud`, `tools`, `custom`, `notifications`, `ai`, `storage_sources`, `storage`), parallel initial data fetch, partial-error reporting, toast region, and `AddServerWizard`/`RemoteMonitorWizard` modals.
- `[connectionsApi.ts:*]` — HTTP client for `/api/v1/connections/{sources,connectors,agents,ai-engine,secrets,retention}*`, `/api/v1/telemetry/{profiles,targets,json-endpoints}*`, `/api/v1/alerts/channels*`, `/api/v1/hosts?limit=50`, and re-exported `fetchOverview`.
- `[storageSourcesApi.ts:*]` — HTTP client for `/api/v1/storage/{sites,sources}*` plus `STORAGE_VENDOR_CATALOG` (5 storage vendor packs) and `STORAGE_TEST_ERROR_DIAGNOSTICS`.
- `[connectionsSlice.ts:connectionsSlice]` — Lazy-injected Redux slice (`connections`) holding sources, connectors, profiles, poll targets, JSON endpoints, enrollment tokens, enrolled agents, AI engine, footprint summary, notification channels, secret refs, retention policy, `requestEpoch`, and partial errors.
- `[validation.ts:detectSecretRefMode]`, `[validation.ts:validateSecretRef]`, `[validation.ts:validateEndpointUrl]`, `[validation.ts:previewMappingRulesLocally]` — Client-side security/SSRF/secret-ref validation and bounded local mapping preview.
- `[errorClassifier.ts:classifyConnectorError]` — Classifies raw error messages/HTTP statuses into `'permission' | 'rate limit' | 'TLS' | 'bad credentials' | 'firewall' | 'unknown'` with remediation text.
- `[demoFixtures.ts:createDemoConnectionsDataset]`, `[demoFixtures.ts:SAMPLE_PAYLOADS_BY_PROFILE]`, `[demoFixtures.ts:getSamplePayloadForProfile]` — Synthetic dataset for demo mode and sample payloads for mapping dry-runs.
- `[connections.stylex.ts:connectionsStyles]` — Shared StyleX layout, form, wizard, catalog card, JSON picker, and log styles.

## Invariants

- `[validation.ts:validateSecretRef]` — Rejects strings `> 256` chars, whitespace, `\`, `://`, `@`, inline secret patterns (`-----begin`, `bearer `, `password=`, `secret=`, `api_key=`, JWT shape), leading/trailing `/`, and traversal segments (`.`, `..`, empty). Enforces `env:ZENVORA_[A-Z0-9_]+` for `env:` refs and `[A-Za-z0-9._-]+` segments for Vault keys.
- `[validation.ts:validateEndpointUrl]` — Enforces `allowedSchemes` (default `['http', 'https']`), blocks embedded `user:pass@` or `@` authority userinfo, requires a host, and blocks `0.0.0.0`, `169.254.*`, `fe80:*`, and `fd00:ec2::254`.
- `[validation.ts:previewMappingRulesLocally]` — Clamps `max_labels` to `[1, 16]`, `max_value_bytes` to `[16, 128]`, and slices array inputs to `200` items per rule.
- `[connectionsApi.ts:rotateSecretRef]` — `[HUMAN REVIEW]` Pointer-only `secret_ref` rotation; never transmits inline secret values.
- `[ConnectionsHubView.tsx:reload]` — Treats 404 responses on optional endpoints (`notificationChannels`, `secretRefs`, `retentionPolicy`) as empty/`null` fallbacks; reports fatal `error` only when all first 9 core endpoints reject; discards stale responses via `epochRef` and `AbortSignal`.
- `[connectionsSlice.ts:resetConnectionsState]` — Preserves `activeTab` while incrementing `requestEpoch` to invalidate in-flight async writes.

## Side Effects

- `[connectionsSlice.ts:injectedConnectionsReducer]` — Mutates `@zenvora/shell`'s `rootReducer` at module import time.
- `[ConnectionsHubView.tsx:ConnectionsHubView]` — Subscribes to `window` `hashchange` events to open `?wizard=add-server` or `?wizard=remote` modals; executes 12 parallel fetches in `reload()`; dispatches `openHelpDrawer('connections')`.
- `[connectionsApi.ts:*]`, `[storageSourcesApi.ts:*]` — Execute REST requests via `@zenvora/shell`'s `apiFetch`.

## Verification

- `npm --prefix ui test`
