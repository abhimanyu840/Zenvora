# mfe-connections components

## Overview

Reusable UI components and multi-step onboarding wizards used across `@zenvora/mfe-connections` tabs and exported from the package root (`AddServerWizard`, `RemoteMonitorWizard`, `StorageOnboardingWizard`).

## Interface

- `[AddServerWizard.tsx:AddServerWizard]` — 3-step modal wizard (`1. Choose OS` -> `2. Run command` -> `3. Verify check-in`) supporting `linux_amd64`, `linux_arm64`, `windows_amd64`, and `other` (`linux_amd64` target), plus an "already installed" check-in path. Exports `WizardOsChoice` and `AddServerWizardProps`.
- `[AllowPrivateField.tsx:AllowPrivateField]` — Checkbox toggle for private/RFC1918 network targets paired with SSRF metadata/link-local block notice.
- `[DataFlowSummary.tsx:DataFlowSummary]` — Compact telemetry strip formatting polling cadence, relative last-success timestamp, and synced item count.
- `[IntegrationCatalogCard.tsx:IntegrationCatalogCard]` — Catalog card displaying icon, setup time badge, status pill (`Not connected` | `Connected` | `Error`), optional `DataFlowSummary`, classified error banner, `SecurityAccessPanel`, and Connect trigger.
- `[IntegrationIcon.tsx:IntegrationIcon]` — Inline SVG renderer for all 18 `IntegrationIconId` values.
- `[RemoteMonitorWizard.tsx:ConnectionSetupWizard]` — 5-step modal wizard (aliased as `RemoteMonitorWizard`) for agentless monitoring across `snmp`, `winrm`, `ssh`, `rest_redfish`, `cloud`, `servicenow`, `dynatrace`, `manageengine`, and `k8s`.
- `[SecretRefField.tsx:SecretRefField]` — Pointer-only `secret_ref` selector/input (`none`, `vault`, `env`) with optional existing-ref picker from Redux `connections.secretRefs` and inline rotation flow (`rotateSecretRef`).
- `[SecurityAccessPanel.tsx:SecurityAccessPanel]` — Collapsible `TechnicalDetails` block summarizing read-only least-privilege scopes.
- `[StorageOnboardingWizard.tsx:StorageOnboardingWizard]` — 4-step (+ completion view) modal wizard for onboarding storage vendors (`hitachi-configuration-manager`, `hitachi-vsp360`, `netapp-ontap`, `dell-powerstore`, `redfish-swordfish`) with inline site creation, TLS mode options, live test/discovery preview, scope checkboxes, and polling intervals.

## Invariants

- `[AddServerWizard.tsx:AddServerWizard]` — Stores plaintext single-use enrollment token strictly in local `useState` (never Redux or `localStorage`); clears state and aborts pending token request on close, unmount, `dataMode` change, or `activeTenantId` change.
- `[AddServerWizard.tsx:POLL_INTERVAL_MS]` — Polls `/api/v1/hosts` every `3000` ms up to `MAX_POLL_WINDOW_MS` (`15 * 60 * 1000` ms) in live mode; stops once a new host appears or window expires.
- `[AllowPrivateField.tsx:AllowPrivateField]` — Documents that `169.254.0.0/16`, `fd00:ec2::254`, and `0.0.0.0/8` remain blocked even when private/RFC1918 targets are allowed.
- `[DataFlowSummary.tsx:formatCadence]` — Defaults missing/invalid polling intervals to `300` seconds.
- `[RemoteMonitorWizard.tsx:validateDetails]` — Requires non-empty name, valid endpoint URL matching the source type's `allowedSchemes`, valid `secret_ref`, and poll interval `>= 5` seconds.
- `[RemoteMonitorWizard.tsx:canSave]` — Disables Save unless connection test returned `'healthy'` or the user explicitly checks `allowOverride` (`override_untested: true`).
- `[SecretRefField.tsx:handleRotateSubmit]` — `[HUMAN REVIEW]` Pointer-only `secret_ref` rotation; validates pointer format via `validateSecretRef` and never transmits inline secret values.
- `[StorageOnboardingWizard.tsx:validateStep2]` — Requires site ID, source name, `http`/`https` URL, non-empty `secret_ref` when `authType !== 'none'`, valid `secret_ref`, `tlsCaCertRef` for `custom_ca`, `tlsPinSha256` for `pin`, and both reason + future timestamp for `insecure_expiring`.
- `[StorageOnboardingWizard.tsx:handleSave]` — Enforces `inventoryIntervalSec >= 60`, `capacityIntervalSec >= 60`, and `perfIntervalSec >= 15`; requires `testResult?.ok && testResult.error_class === 'ok'` to advance from Step 3 to Step 4.

## Side Effects

- `[AddServerWizard.tsx:handleGenerateCommand]` — Calls `POST /api/v1/connections/agents/enrollment-tokens` and `GET /api/v1/hosts?limit=50`; Step 3 polls `GET /api/v1/hosts?limit=50` on a `3000` ms `window.setInterval`.
- `[AddServerWizard.tsx:handleCopyCommand]` — Writes install command to `navigator.clipboard.writeText`.
- `[AddServerWizard.tsx:handleViewServers]` — Sets `window.location.hash = '#/servers'`.
- `[RemoteMonitorWizard.tsx:handleTestConnection]` — Calls `POST /api/v1/connections/connectors/test`.
- `[RemoteMonitorWizard.tsx:handleSave]` — Calls `POST /api/v1/telemetry/targets` (for `rest_redfish`) or `POST /api/v1/connections/connectors` and updates Redux `connections` slice.
- `[SecretRefField.tsx:SecretRefField]` — Subscribes directly to `ReactReduxContext` store updates to read `connections.secretRefs`.
- `[SecretRefField.tsx:handleRotateSubmit]` — Calls `POST /api/v1/connections/secrets/rotate`.
- `[StorageOnboardingWizard.tsx:StorageOnboardingWizard]` — Fetches `GET /api/v1/storage/sites` when opened in live mode; creates sites (`POST /api/v1/storage/sites`), probes sources (`POST /api/v1/storage/sources/test`), and creates sources (`POST /api/v1/storage/sources`).

## Verification

- `npm --prefix ui test`
