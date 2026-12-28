# ui/packages

## Overview
Workspace directory containing all **16** private ESM Bun workspace packages (`"workspaces": ["apps/*", "packages/*"]` in `ui/package.json`) that compose the Zenvora React `19.3.1` + TypeScript + StyleX + Redux Toolkit micro-frontend console.

## Subdirectories & Boundaries
- **styles**: [./styles/README.md](./styles/README.md) - `@zenvora/styles`: StyleX-only tokens (`tokens.stylex.ts`) and 4 accessible themes (`themes.stylex.ts`) consumed by `design-system`, `shell`, and `mfe-*`.
- **design-system**: [./design-system/README.md](./design-system/README.md) - `@zenvora/design-system`: 26 UI primitives, ECharts theme factory, and domain components (`ActivityFeedPanel`, `TagEditorBar`).
- **mfe-admin**: [./mfe-admin/README.md](./mfe-admin/README.md) - `@zenvora/mfe-admin`: administration console (audit log, retention/privacy/egress, entity resolution, settings/license/config promotion, users/teams/SSO/LDAP/tokens/tenants).
- **mfe-alerts**: [./mfe-alerts/README.md](./mfe-alerts/README.md) - `@zenvora/mfe-alerts`: alert rule builder, 7-day backtest chart, firing triage, notification channels (`secret_ref` only), and silences.
- **mfe-connections**: [./mfe-connections/README.md](./mfe-connections/README.md) - `@zenvora/mfe-connections`: unified Integrations/Connections Hub, 21-item catalog, onboarding wizards, storage sources, AI engine, and universal telemetry mapping.
- **mfe-dashboards**: [./mfe-dashboards/README.md](./mfe-dashboards/README.md) - `@zenvora/mfe-dashboards`: 12-column custom dashboards, templates, drag/resize editor, sharing, NOC kiosk display, offline PDF/CSV scheduled reports, and safe Markdown renderer.
- **mfe-hosts**: [./mfe-hosts/README.md](./mfe-hosts/README.md) - `@zenvora/mfe-hosts`: host inventory, 7-tab host detail drilldown, maintenance windows, CSV/CMDB import-export, and canary rollout policy controls.
- **mfe-incidents**: [./mfe-incidents/README.md](./mfe-incidents/README.md) - `@zenvora/mfe-incidents`: incident/problem list, detail triage, ITSM ticketing, comments, post-incident export, and AI/deterministic RCA evidence drawer.
- **mfe-logs**: [./mfe-logs/README.md](./mfe-logs/README.md) - `@zenvora/mfe-logs`: SSE live-streaming log explorer, stacked severity histogram, context drawer, role-gated ephemeral PII reveal, and CSV/JSONL export.
- **mfe-metrics**: [./mfe-metrics/README.md](./mfe-metrics/README.md) - `@zenvora/mfe-metrics`: Metrics Explorer, ECharts time-series chart with brush zoom/overlays, PromQL studio drawer, pickers, summary table, and live SSE streaming.
- **mfe-overview**: [./mfe-overview/README.md](./mfe-overview/README.md) - `@zenvora/mfe-overview`: Home overview page, role-aware focus panels, ROI panel, attention feed, freshness/fleet cards, and setup checklist.
- **mfe-service-health**: [./mfe-service-health/README.md](./mfe-service-health/README.md) - `@zenvora/mfe-service-health`: business services CRUD, SLOs and burn-rate charts, OLS capacity forecasts, change correlation, executive summaries, and `StatusPageView`.
- **mfe-storage**: [./mfe-storage/README.md](./mfe-storage/README.md) - `@zenvora/mfe-storage`: storage overview, array inventory/detail views, capacity forecasts with CSV export, multipathing triage, and initiator logins.
- **mfe-topology**: [./mfe-topology/README.md](./mfe-topology/README.md) - `@zenvora/mfe-topology`: Cytoscape.js 2D service map, lazy Babylon.js 3D twin with 2D fallback, inspection drawer, blast-radius/path overlays, and CMDB Inventory Check.
- **mfe-traces**: [./mfe-traces/README.md](./mfe-traces/README.md) - `@zenvora/mfe-traces`: distributed Trace Explorer and hierarchical span waterfall visualization.
- **shell**: [./shell/README.md](./shell/README.md) - `@zenvora/shell`: Redux Toolkit `combineSlices` store, lazy React Router table, auth/SSO/invite flows, i18n (`en`/`es`), offline help center, wallboard, and enterprise chrome.
