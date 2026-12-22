# mfe-logs/src

## Overview

Core implementation of the `@zenvora/mfe-logs` micro-frontend providing live-streaming and historical log exploration, stacked severity histogram visualization, surrounding log context inspection, role-gated ephemeral PII reveal, saved searches, hash-synced shareable filters, and sanitized CSV/JSONL export.

## Interface

- `[index.ts:LogExplorerView]` — Main log explorer view with hash-hydrated filters, debounced queries, SSE live tailing with pause/buffer queue, severity histogram, saved searches, CSV/JSONL export, setup snippets, virtualized `DataTable`, and synthetic demo mode (120 entries).
- `[index.ts:logsSlice]`, `[index.ts:setLogs]`, `[index.ts:setLogSeverity]`, `[index.ts:setLogSearch]` — Redux Toolkit slice lazy-injected into `@zenvora/shell` `rootReducer` (`[logsSlice.ts:injectedLogsReducer]`) and exported action creators.
- `[index.ts:fetchLogs]`, `[index.ts:LogEntry]`, `[index.ts:LogSeverity]`, `[index.ts:LogsQueryParams]` — Re-exported log query wrapper and core DTO types (internal helpers include `[logsApi.ts:fetchLogsQuery]`, `[logsApi.ts:streamLogs]`, `[logsApi.ts:fetchLogContext]`, `[logsApi.ts:revealLogPii]`, `[LogDetailDrawer.tsx:LogDetailDrawer]`, `[LogHistogram.tsx:LogHistogram]`, and `[logsUtils.ts]` utilities).

## Invariants

- `[logsSlice.ts:logsSlice]` — Caps stored entries at `MAX_LOG_ENTRIES = 500`, deduplicates live logs by `timestamp|host_id|source|body`, sorts newest-first, resets `paused` and `pausedBufferedCount` when `setLive(false)` is dispatched, and persists tenant-scoped saved searches (name capped at `80` chars, list capped at `50`) under `hb.logs.savedSearches.<tenantId>`.
- `[logsApi.ts:streamLogs]` — Processes only SSE events where `event.event === 'log'`, silently ignores malformed JSON payloads, and sets `openWhenHidden: false`.
- `[logsUtils.ts:parseLogsHashParams]` — Validates identifiers against `SAFE_ID_RE = /^[a-zA-Z0-9._:@/-]{1,128}$/`, sanitizes host/service/source/ISO timestamps, validates levels/windows, caps `search` at `256` chars, and defaults window to `'custom'` when `start`/`end` are present (`T-28-06`).
- `[logsUtils.ts:sanitizeCsvCell]` — Prefixes spreadsheet formula trigger characters with `'` and applies RFC-4180 quoting (`T-28-07`).
- `[logsUtils.ts:splitHighlightParts]` — Performs literal case-insensitive substring splitting without regex or raw HTML injection.
- `[LogDetailDrawer.tsx:LogDetailDrawer]` — Holds PII reveal state strictly in ephemeral local React state (never Redux or `localStorage`, cleared whenever `entry` changes, `T-28-10`), allows reveal only for roles `'admin'` or `'auditor'`, and requires a reveal reason length `>= 5`.
- `[LogExplorerView.tsx:LogExplorerView]` — Debounces queries (`DEBOUNCE_MS = 300`, `0ms` on initial load) with `epochRef` and `queryAbortRef`, flushes live SSE batches every `FLUSH_INTERVAL_MS = 200` up to `MAX_FLUSH_BATCH = 100` (queue capped at `MAX_LOG_ENTRIES = 500`), and paginates `DataTable` via `paginateArray` (`50` rows/page).
- `[LogHistogram.tsx:LogHistogram]` — Renders 6 severities (`FATAL`, `ERROR`, `WARN`, `INFO`, `DEBUG`, `TRACE`), observes container resizing via `ResizeObserver`, and disposes the ECharts instance on unmount.

## Side Effects

- `[logsSlice.ts:injectedLogsReducer]` — Mutates the `@zenvora/shell` Redux store root reducer on module load via `logsSlice.injectInto(rootReducer)`.
- `[logsSlice.ts:logsSlice]` — Reads/writes tenant-scoped saved searches in `localStorage` (`hb.logs.savedSearches.<tenantId>`).
- `[logsApi.ts:fetchLogsQuery]`, `[logsApi.ts:streamLogs]`, `[logsApi.ts:fetchLogContext]`, `[logsApi.ts:revealLogPii]` — Issue authenticated HTTP/SSE requests to `/api/v1/logs/query`, `/api/v1/logs/stream`, `/api/v1/logs/context`, and `/api/v1/logs/reveal` (using `@microsoft/fetch-event-source` for SSE).
- `[LogExplorerView.tsx:LogExplorerView]` — Fetches fallback host list from `GET /api/v1/hosts` when `facets.hosts` is empty, reads/writes `window.location.hash` and listens to `hashchange`, triggers Blob downloads (`logs.csv`, `logs.jsonl`), and copies share links/snippets via `navigator.clipboard.writeText`.
- `[LogDetailDrawer.tsx:LogDetailDrawer]` — Copies message/JSON via `navigator.clipboard.writeText`, aborts context fetches on entry change/unmount, and renders hash links to `#/servers/<host_id>` and `#/metrics?hosts=...`.
- `[LogHistogram.tsx:LogHistogram]` — Invokes `onSelectBucket(startIso, endIso, severity)` on ECharts bar click.

## Verification

- `npm --prefix ui test`
