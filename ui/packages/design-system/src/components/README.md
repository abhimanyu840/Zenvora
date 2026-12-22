# Design System Components

## Overview
Domain-oriented composite UI components built on top of `@zenvora/design-system` primitives for resource activity audit feeds and key=value tag editing.

## Interface
- `[ActivityFeedPanel.tsx:ActivityResourceType]` — Union `'host' | 'alert_rule' | 'incident' | 'dashboard' | 'service'`.
- `[ActivityFeedPanel.tsx:ActivityFeedItem]` — Interface `{ id, resource_type, resource_id, actor, action, summary, created_at, metadata? }`.
- `[ActivityFeedPanel.tsx:ActivityFeedPanelProps]` — Interface `{ resourceType, resourceId, token?, demoEntries?, onLoadError?, title? }`.
- `[ActivityFeedPanel.tsx:ActivityFeedPanel]` — Renders a resource activity history card (`data-testid="activity-feed-panel"`) with loading skeleton, empty state, action-tone badges, relative timestamps, and expandable JSON metadata diffs.
- `[TagEditorBar.tsx:TagTeamOption]` — Interface `{ id: string; name: string }`.
- `[TagEditorBar.tsx:TagEditorBarProps]` — Interface `{ tags, ownerTeam?, teams?, maxTags?, maxLength?, disabled?, onChange, onFilterTagClick? }`.
- `[TagEditorBar.tsx:isValidKeyValueTag]` — `(raw: string, maxLength?: number) => boolean`; validates trimmed `key=value` tags with non-empty key/value segments each bounded by `maxLength` (default `128`).
- `[TagEditorBar.tsx:TagEditorBar]` — Interactive tag chip bar (`data-testid="tag-editor-bar"`) with add/remove controls, optional clickable filter chips, and optional owner team selector.

## Invariants
- `[ActivityFeedPanel.tsx:ActivityFeedPanel]` — If `demoEntries` is provided, skips network fetch and renders `demoEntries` directly; if `resourceId` is empty, renders empty list without fetching.
- `[ActivityFeedPanel.tsx:actionTone]` — Maps actions containing `delete`/`remove` to `'crit'`, `create`/`resolve` to `'ok'`, `update`/`ack` to `'warn'`, else `'neutral'`.
- `[TagEditorBar.tsx:TagEditorBar]` — Defaults to `maxTags = 16` and `maxLength = 128` (`DEFAULT_MAX_TAGS`, `DEFAULT_MAX_LENGTH`), aligning with platform label budgets. Rejects duplicates, invalid `key=value` syntax, and additions at or above `maxTags`.
- `[TagEditorBar.tsx:isValidKeyValueTag]` — Requires `=` at index `> 0` and `< trimmed.length - 1`, non-empty trimmed key and value, and both lengths `<= maxLength`.

## Side Effects
- `[ActivityFeedPanel.tsx:ActivityFeedPanel]` — Performs `fetch('/api/v1/activity?resource_type=...&resource_id=...')` with optional `Authorization: Bearer <token>` header; clears entries and invokes `onLoadError` on failure; guards state updates with a `cancelled` cleanup flag.
- `[TagEditorBar.tsx:TagEditorBar]` — Invokes `onChange({ tags, ownerTeam })` on add, remove, or team selection changes, and `onFilterTagClick(tag)` when clicking a filterable chip.

## Verification
```bash
npm --prefix ui test
```
