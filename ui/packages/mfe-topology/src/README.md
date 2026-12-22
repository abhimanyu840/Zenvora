# mfe-topology/src

## Overview

Source implementation for `@zenvora/mfe-topology`, providing the unified service map (2D Cytoscape.js graph and lazy-loaded 3D Babylon.js twin with 2D fallback), blast-radius and cause-to-impact overlays, entity/edge inspection drawer with live CPU sparkline, CMDB inventory diff & ServiceNow write-back tab, graph utilities, SVG entity icon generator, API client, and lazy-injected Redux Toolkit slice.

## Interface

- **Public entry (`index.ts`)**: Re-exports `TopologyView`, `TopologyGraph`, `buildCytoscapeStyle`, `CmdbDiffTab`, API functions/types, and `topologySlice` reducer/actions/types.
- **Views & components**:
  - `[TopologyView.tsx:TopologyView]`: Main Service Map page orchestrating `map`/`cmdb-diff` tabs, 2D/3D renderer toggle, layout/group-by controls, entity search/type/health/environment/tag filters, problem-path banner, and blast-radius loading (API with local BFS fallback).
  - `[TopologyGraph.tsx:TopologyGraph]`, `[TopologyGraph.tsx:TopologyGraphProps]`, `[TopologyGraph.tsx:buildCytoscapeStyle]`: Cytoscape.js graph with zoom/fit toolbar, legend, grouping collapse/expand, hover labels, blast-radius dimming, and cause-to-impact path highlighting.
  - `[BabylonTopologyTwin.tsx:BabylonTopologyTwin]`, `[BabylonTopologyTwin.tsx:BabylonTopologyTwinProps]`: Lazy-loaded Babylon.js WebGL 3D topology scene with automatic 2D `<canvas>` + button-list fallback when WebGL is unavailable or in jsdom.
  - `[TopologyDrawer.tsx:TopologyDrawer]`, `[TopologyDrawer.tsx:TopologyDrawerProps]`, `[TopologyDrawer.tsx:TopologyDrawerIncident]`: Non-blocking right-side drawer displaying entity metadata, tags, open problems, live 15m CPU sparkline (for `host`/`server` nodes in live mode), upstream/downstream neighbors, affected services, and blast-radius toggle.
  - `[CmdbDiffTab.tsx:CmdbDiffTab]`, `[CmdbDiffTab.tsx:CmdbDiffTabProps]`: Dual `DataTable` view comparing monitored hosts missing from CMDB vs. unmonitored CMDB CIs, with CSV/JSON exports and audited ServiceNow CI creation modal.
- **Graph & icon utilities**:
  - `[topologyGraphUtils.ts:resolveNodeHealth]`, `[topologyGraphUtils.ts:worstHealth]`, `[topologyGraphUtils.ts:computeNodeImportanceSize]`, `[topologyGraphUtils.ts:computeBlastRadiusLocal]`, `[topologyGraphUtils.ts:computeCauseToImpactPath]`, `[topologyGraphUtils.ts:buildGroupedElements]`.
  - `[topologyIcons.ts:normalizeEntityCategory]`, `[topologyIcons.ts:getEntityIconDataUri]`, `[topologyIcons.ts:EntityIconCategory]`.
- **API client (`topologyApi.ts`)**:
  - `[topologyApi.ts:severityToHealth]`, `[topologyApi.ts:normalizeTopologyNode]`.
  - `[topologyApi.ts:fetchTopology]`, `[topologyApi.ts:fetchBlastRadius]`, `[topologyApi.ts:fetchNodeCpuSparkline]`, `[topologyApi.ts:createCmdbRecord]`, `[topologyApi.ts:fetchCmdbDiff]`, `[topologyApi.ts:triggerServiceNowSync]`.
- **State (`topologySlice.ts`)**: `[topologySlice.ts:topologySlice]`, `[topologySlice.ts:injectedTopologyReducer]`, action creators (`setTopologyLoading`, `setTopologyData`, `setTopologyError`, `setActiveTab`, `setSelectedNodeId`, `setSelectedEdgeId`, `setLayoutName`, `setSearchQuery`, `setHealthFilter`, `setTypeFilter`, `setEnvironmentFilter`, `setTagFilter`, `setGroupBy`, `toggleExpandedGroup`, `setBlastRadius`, `clearBlastRadius`, `setProblemPath`, `resetFilters`, `clearSelection`), and types.
- **Styles (`topology.stylex.ts`)**: `[topology.stylex.ts:topologyStyles]`.

## Invariants

- **Bounded node sizing**: `[topologyGraphUtils.ts:computeNodeImportanceSize]` clamps rendered node size to `[28, 48]` px; grouped nodes render at `44` px in `[TopologyGraph.tsx:TopologyGraph]`.
- **Health rollup priority**: `[topologyGraphUtils.ts:HEALTH_PRIORITY]` orders `critical (3) > warning (2) > healthy (1) > unknown (0)`.
- **Zoom bounds**: `[TopologyGraph.tsx:TopologyGraph]` configures Cytoscape `minZoom: 0.2`, `maxZoom: 2.0`, clamps manual zoom buttons to `[0.2, 2.5]`, and hides labels below `0.65` zoom via `zoom-compact`.
- **Selection exclusivity**: `[topologySlice.ts:setSelectedNodeId]` clears `selectedEdgeId` when non-null, and `[topologySlice.ts:setSelectedEdgeId]` clears `selectedNodeId` when non-null; `[topologySlice.ts:setGroupBy]` clears `expandedGroupIds`.
- **CMDB write-back gating & CSV safety**: `[CmdbDiffTab.tsx:CmdbDiffTab]` disables CI creation in `demo` mode or when `onCreateCmdbRecord` is absent; `[TopologyView.tsx:TopologyView]` sets `canWriteCmdb = authRole === 'operator' || authRole === 'admin'`; `[CmdbDiffTab.tsx:escapeCsvCell]` neutralizes leading `=`, `+`, `-`, `@`.
- **WebGL fallback**: `[BabylonTopologyTwin.tsx:hasWebGLContext]` detects jsdom or missing WebGL contexts and switches to the 2D fallback UI; respects `prefers-reduced-motion` for camera rotation.
- **Icon memoization**: `[topologyIcons.ts:getEntityIconDataUri]` caches encoded SVG data URIs by `${category}:${theme}` in `iconCache`.
- **Stale response suppression**: `[TopologyView.tsx:loadTopology]` uses `AbortController` and `epochRef`.

## Side Effects

- **Network HTTP calls**: `GET /api/v1/topology`, `GET /api/v1/topology/blast-radius`, `GET /api/v1/metrics/query?metric_name=system.cpu.utilization...`, `GET /api/v1/topology/cmdb-diff`, `POST /api/v1/topology/cmdb-diff/create-record`, and `POST /api/v1/connectors/servicenow/sync` in `[topologyApi.ts]`.
- **Lazy dynamic import**: `[TopologyView.tsx:TopologyView]` dynamically imports `./BabylonTopologyTwin` via `React.lazy`.
- **WebGL / Canvas / Cytoscape lifecycle**: Creates and disposes Cytoscape `Core` instances in `[TopologyGraph.tsx]`, Babylon.js `Engine`/`Scene` + `ResizeObserver` and 2D `<canvas>` drawing in `[BabylonTopologyTwin.tsx]`.
- **File downloads & DOM mutation**: `[CmdbDiffTab.tsx:triggerClientDownload]` appends/clicks/removes an `<a>` element using `URL.createObjectURL` / `URL.revokeObjectURL`.
- **Hash navigation & Redux mutations**: Writes `window.location.hash` (`#/metrics`, `#/integrations`, `#/servers/{id}`, `#/storage/arrays/{id}`) and dispatches into `topologySlice` and `@zenvora/shell`.

## Verification

Run the UI test suite from the repo root:

```powershell
npm --prefix ui test
```
