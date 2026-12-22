# mfe-connections catalog

## Overview

Static catalog definitions and category filter helper for all Zenvora integration cards rendered across the Connections Hub (`servers`, `network`, `cloud`, `tools`, `custom`, `notifications`).

## Interface

- `[integrationCatalog.ts:IntegrationCatalogCategory]` — Union `'servers' | 'network' | 'cloud' | 'tools' | 'custom' | 'notifications'`.
- `[integrationCatalog.ts:IntegrationIconId]` — Union of 18 icon identifiers mapped by `IntegrationIcon`.
- `[integrationCatalog.ts:NotificationChannelKind]` — Union `'slack' | 'pagerduty' | 'teams' | 'webhook' | 'email'`.
- `[integrationCatalog.ts:IntegrationCatalogItem]` — Catalog entry shape (`id`, `category`, optional `connectorKind`, optional `channelType`, `name`, `valueProp`, `setupTime`, `iconId`, `readOnlyAccessSummary`, `defaultUrlPlaceholder`).
- `[integrationCatalog.ts:INTEGRATION_CATALOG]` — Read-only array of 21 integration entries (2 servers, 5 network, 3 cloud, 3 existing tools, 3 custom data, 5 notifications) describing read-only access boundaries and default endpoint placeholders.
- `[integrationCatalog.ts:getCatalogByCategory]` — Filters `INTEGRATION_CATALOG` by exact `IntegrationCatalogCategory`.

## Invariants

- `[integrationCatalog.ts:INTEGRATION_CATALOG]` — All entries specify read-only, least-privilege access summaries and reference `secret_ref` rather than embedded credentials.

## Side Effects

None

## Verification

- `npm --prefix ui test`
