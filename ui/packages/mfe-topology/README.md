# mfe-topology

## Overview

Workspace package `@zenvora/mfe-topology` (`package.json`, v0.1.0, private ESM). Provides the unified Service Map & CMDB Inventory Check micro-frontend using Cytoscape.js (2D) and lazy-loaded Babylon.js (3D). Direct dependencies include `@zenvora/design-system`, `@zenvora/shell`, `@reduxjs/toolkit`, `@stylexjs/stylex`, `cytoscape`, `react`, and `react-redux` (Babylon modules are imported dynamically inside `BabylonTopologyTwin.tsx`). Both `main` and `types` point to `./src/index.ts`.

## Subdirectories & Boundaries

- [`./src/README.md`](./src/README.md) — `TopologyView`, `TopologyGraph`, `BabylonTopologyTwin`, `TopologyDrawer`, `CmdbDiffTab`, graph/icon utilities, API client, and lazy-injected `topology` Redux slice.
