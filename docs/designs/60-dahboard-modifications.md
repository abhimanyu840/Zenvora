# Zenvora Dashboards v2: Rich Multi-Series Charts, `.znv` Export/Import, and Built-in Dashboards

> Give this file to the AI agent with `CLAUDE.md` / `AGENTS.md` and `UI-IMPROVEMENTS.md`.
> Scope: the `mfe-dashboards` package, the dashboards API, the dashboard storage model, chart rendering, a new portable file format (`.znv`), and a set of built-in dashboards stored in the codebase.
> **Review status:** nothing in this file has been human-reviewed or approved. Every item tagged **[HUMAN REVIEW]** is a gate the project owner will complete later; the AI must stop at these gates and must not mark them approved.
> **Assumption notice:** written from screenshots and project summaries, not from reading the current source. Paths, table names, and endpoint names are illustrative; the AI must audit the real code first (Phase DB0) and adapt.

---

## 0. Goals and Non-Goals

### Goals
1. **One chart can show many things:** several servers, several metrics, mixed chart styles, two y-axes, formulas, thresholds, and event markers.
2. **Dashboards that feel rich and readable**, not monotone: better chart styling, legends with values, shared hover, stat/gauge/heatmap/status widgets.
3. **Build a dashboard once, use it anywhere:** export to a single `.znv` file and import it into another workspace or another Zenvora installation.
4. **Built-in dashboards** shipped in the codebase (like Grafana's ready-made dashboards), so a new customer sees value immediately.
5. **Simple by default:** start from a template, tweak, done. Advanced options stay hidden until asked for.
6. **Safe by design:** an imported `.znv` file is untrusted input and must never be able to run code, leak data, or cross tenants.

### Non-goals (for now)
- No template gallery, marketplace, or "download templates" page. Built-ins live only in the repository and appear in a simple "Start from a template" list inside the New Dashboard flow.
- No Grafana JSON import in v1 (a best-effort converter may come later; see Section 9).
- No public/anonymous dashboard sharing across tenants.
- No new storage engine; reuse ClickHouse and the existing query layer.
- Telegraf/Influx-specific dashboards depend on the Influx ingest feature, which is not built yet (see Section 8.3).

---

## 1. What We Saw in the Current Dashboard (Problems to Fix First)

| ID | Observation | Fix |
|---|---|---|
| DB-F1 | Chart legend text overlaps the x-axis time labels | Place the legend outside the plot area; reserve space |
| DB-F2 | Widget title is cut off ("CPU u…") | Allow two-line titles with tooltip; give the header more room |
| DB-F3 | Every widget shows about 12 buttons (Export PNG/CSV/JSON, Edit, Remove, Move left/right/up/down, Wider, Narrower, Taller, Shorter) | One "⋯" menu (Edit, Duplicate, Export, Remove) plus drag handles for move and resize |
| DB-F4 | "Add widget" form uses a free-text metric name, one metric only, fixed unit field | Reuse the Metrics page's metric and target pickers; allow multiple queries |
| DB-F5 | Only one metric (CPU utilization) can be added; "it is also breaking" | Find the root cause (see DB0-03) and fix |
| DB-F6 | Single flat teal area chart; no axis units, thresholds, or stats | Rich chart engine (Section 4) |
| DB-F7 | Edit mode and view mode look the same (top bar crowded: Back, Private, v1, Updated, Add widget, Cancel, Save, Help; plus Refresh, Duplicate, Share, Version history, Kiosk, Fullscreen) | Separate view and edit modes; group secondary actions under a "More" menu |
| DB-F8 | The "Updated 16m ago" warning appears on a dashboard that was just created | Show staleness only for live data, with a clear meaning |

---

## 2. Widget Data Model v2

### 2.1 Principles
- A widget holds a **structured query spec**, not raw query text. The server compiles it to the existing query layer (PromQL subset or ClickHouse). Raw PromQL is an optional "Advanced" mode, validated by the same cost limits as the Metrics page.
- A widget can contain **multiple queries** (A, B, C) and **formulas** between them.
- Everything is **JSON-serializable** and described by a JSON Schema in `contracts/v1/` (see Section 6).
- **Backward compatible:** existing v1 widgets are upgraded automatically on read (and on save), with a tested migration.

### 2.2 Example widget (illustrative)
```json
{
  "id": "w-cpu-fleet",
  "type": "timeseries",
  "title": "CPU usage by server",
  "grid": { "x": 0, "y": 0, "w": 6, "h": 4 },
  "queries": [
    {
      "ref": "A",
      "metric": "system.cpu.utilization",
      "agg": "avg",
      "filters": { "host": "$host", "tag.env": "$env" },
      "split_by": ["host"],
      "top_n": { "n": 10, "by": "max" }
    },
    {
      "ref": "B",
      "metric": "system.load.average.1m",
      "agg": "avg",
      "split_by": ["host"]
    },
    { "ref": "C", "formula": "A / 100" }
  ],
  "series_overrides": [
    { "match": { "ref": "B" }, "axis": "right", "style": "line", "unit": "load" }
  ],
  "display": {
    "mode": "area",
    "stack": false,
    "smooth": true,
    "legend": { "placement": "bottom", "mode": "table", "values": ["last", "min", "max", "avg"] },
    "tooltip": "shared",
    "thresholds": [ { "value": 85, "color": "critical", "style": "line", "label": "High" } ],
    "y_axes": [ { "id": "left", "unit": "percent", "min": 0, "max": 100 }, { "id": "right", "unit": "short" } ],
    "null_handling": "gap",
    "compare": { "enabled": false, "offset": "1d" }
  },
  "annotations": [ "problems", "alerts" ]
}
```

### 2.3 Query spec fields
| Field | Meaning | Rules |
|---|---|---|
| `metric` | Metric id from the catalog | Picked from the catalog; free text only in Advanced mode |
| `agg` | `avg`, `min`, `max`, `sum`, `p50`, `p95`, `p99`, `last`, `rate` (for counters) | Allowed set only |
| `filters` | label equals / not equals / regex / in-list; can use dashboard variables | Regex length and complexity limited |
| `split_by` | labels to produce one series per value (e.g., `host`) | Max 3 labels |
| `top_n` | keep top N series by `max`/`avg`/`last` | Default N = 10; hard cap 50 |
| `formula` | arithmetic over query refs | Safe grammar only (Section 2.4) |
| `interval` | `auto` (default) or fixed | Server clamps to rollup tiers |
| `time_shift` | compare to earlier period | Limited set (1h, 1d, 7d) |

### 2.4 Formula grammar (safe)
Allowed: numbers, query refs (`A`, `B`), `+ - * /`, parentheses, and a small function list (`abs`, `min`, `max`, `clamp`). **Not allowed:** variable assignment, loops, string ops, I/O, anything else. Use a hand-written, bounded parser (limits: length, depth, node count) or the existing sandboxed expression engine with strict cost limits. Division by zero yields a gap, not an error.

### 2.5 Dashboard-level model
```json
{
  "znv": "1", "kind": "dashboard",
  "variables": [ { "name": "host", "label": "Server", "type": "label_values", "label": "host", "multi": true, "include_all": true } ],
  "time": { "range": "1h", "refresh": "30s" },
  "widgets": [ ... ]
}
```
Variable types: `label_values` (servers, groups, tags, environments), `custom` (fixed list), `interval`. Variables are **always optional in imports**: if unresolved, they fall back to "All".

### 2.6 Storage and migration **[HUMAN REVIEW]**
- Add `schema_version` to the dashboards table (or inside the JSON body) and store widgets in v2 form.
- Write a reversible migration with RLS preserved. Keep reading v1 widgets for at least two releases, converting on read.
- Add `template_id` and `template_version` (nullable) to record built-in origin.
- Preserve version history and kiosk tokens; test that existing dashboards render identically after migration.

---

## 3. Widget Types

| Widget | Purpose | Notes |
|---|---|---|
| **Time series** | Lines, areas, bars, steps, stacked; multiple series, dual axis | Main chart (Section 4) |
| **Stat** | One big number with trend sparkline, unit, thresholds | e.g., servers online, error rate |
| **Gauge / Bar gauge** | Value against a range or limit | CPU %, disk %, pool used % |
| **Top N** | Ranked horizontal bars with values | Top servers by CPU, memory, disk |
| **Heatmap (fleet)** | Servers on one axis, time on the other, color = value | Spot outliers across many servers |
| **Status grid** | Tiles per server/service colored by health | Click to open the item |
| **Table** | Latest/min/max/avg per series, with inline sparkline | Sortable, column chooser |
| **Distribution/histogram** | Value distribution across servers | Optional in v1 |
| **Problems list** | Open problems, filtered by dashboard variables | Links to Problems |
| **Alerts list** | Firing alerts | |
| **Logs panel** | Recent log lines or severity histogram | Uses existing logs API |
| **SLO / service health** | SLO status and burn rate | Uses service health API |
| **Text / notes** | Markdown (sanitized) | No raw HTML, no scripts, no remote images |

Every widget supports: title, optional description (tooltip), links (drill-down to Metrics, Server detail, Logs, Problems with the current time range and variables), and **"Explore"** (open the same query in the Metrics page).

---

## 4. Richer, Less Monotone Charts

### 4.1 Visual and interaction features
| Feature | Details | Acceptance |
|---|---|---|
| **Multi-series** | Many servers and/or metrics in one chart; distinct, color-blind-safe palette (reuse `chartTheme.ts`) | 20 series render clearly; palette passes contrast checks |
| **Chart modes per series** | Line, area, bars, steps, points; mix in one chart (e.g., area for CPU + line for load) | Overrides saved in the widget |
| **Stacking** | Stacked area/bars, 100% stacked | Totals correct; legend explains |
| **Dual y-axes** | Left/right with different units | Units labeled; scales independent |
| **Units and formats** | percent, bytes (binary/decimal), bits/s, ms/s, count, short; decimals control | Formatting consistent in axis, tooltip, legend, exports |
| **Legend** | Bottom/right, list or **table legend with last/min/max/avg**; click to isolate/toggle a series; hover highlights the line | Legend never overlaps axes (fixes DB-F1) |
| **Shared tooltip and crosshair** | One vertical line across all series; optional **synchronized crosshair across all charts** on the dashboard | Works with 20 series without lag |
| **Thresholds** | Lines and shaded bands (warning/critical) | Colors use semantic tokens plus text labels |
| **Min/max bands** | Optional shaded band between min and max (or p5/p95) around the average | Toggle per query |
| **Annotations** | Vertical markers for Problems, firing alerts, deployments/changes; hover shows details; click opens the item | Uses existing problems/changes data |
| **Compare to previous period** | Dashed overlay of "same time yesterday/last week" | Offset configurable |
| **Zoom and pan** | Drag to zoom; zoom applies to the dashboard time range (optional) | Reset button |
| **Null handling** | Gap, connect, or zero | Per widget |
| **Smoothing** | Optional, off by default for accuracy | |
| **Log scale** | Optional y-axis log scale | |
| **Gradients and subtle fills** | Area gradient fade, line width, rounded caps; hover emphasizes one series and dims others | Respects reduced-motion; high-contrast theme still readable |
| **Empty/loading/error states** | Skeleton, "No data for this metric — here is how to collect it" with link, specific error text | Never a blank chart |
| **Large-range sanity** | Automatic use of 1m/5m/1h rollups; downsample for display (e.g., LTTB) | Point cap per widget (default 50,000) |

### 4.2 Visual design rules
- Default to **fewer, clearer** visuals: a dashboard of eight well-chosen widgets beats thirty.
- Use consistent widget header (title, small "⋯" menu, optional link icon).
- Dark and light themes both tested; screenshots updated.
- Keyboard accessibility: focus order, legend toggles by keyboard, data table alternative for each chart (a "View as table" option in the "⋯" menu).

---

## 5. Editor UX (Make It Simple)

| Area | Requirement |
|---|---|
| **Add widget** | Step 1: choose type (visual cards with previews). Step 2: choose data (metric picker + servers/groups/tags, "Split by server" toggle, Top N). Step 3: live preview and display options. "Advanced" reveals formulas, raw query, overrides |
| **Live preview** | Chart updates as options change, with debounced queries and a visible loading state |
| **Series list** | Table of queries (A, B, C) with color swatch, display mode, axis, unit; add/remove/reorder; duplicate query |
| **Smart defaults** | Choosing "CPU" picks sensible unit, y-range 0-100, 85% threshold suggestion; choosing bytes picks binary units |
| **Layout** | Drag to move and resize on a 12-column grid; snap; auto-pack; no more Move/Wider/Narrower buttons |
| **Widget menu "⋯"** | Edit, Duplicate, Explore in Metrics, View as table, Export CSV/PNG, Remove |
| **Edit vs view mode** | View mode is clean (title, time range, variables, Refresh, "Edit"); Edit mode shows palette and Save/Cancel; unsaved-changes warning |
| **Templates entry point** | New Dashboard dialog: "Blank" or "Start from a template" (built-in list with preview image and a one-line description) |
| **Undo/redo** | In edit mode |
| **Help** | In-context "?" explaining variables, Top N, formulas (links to docs) |

All text through the i18n file; plain language ("Show one line per server", "Show only the 10 highest").

---

## 6. The `.znv` Format (Portable Zenvora Files)

### 6.1 Is a custom format a good idea? (Answer to "tell me if I am wrong")
**A custom file extension is a good idea. A custom *syntax* is not.**

| Option | Verdict |
|---|---|
| New text language with its own grammar | **Avoid.** You must write and secure a parser, fuzz it, version it, and build tooling, with no user benefit |
| JSON content inside a branded `.znv` file with a defined envelope | **Recommended.** Branding, file association ("opens in Zenvora"), versioning, integrity check, and optional signing; but parseable by every tool, diff-able in git, schema-validatable |
| Zip container (`.znv` = zip of JSON + images) | Possible later for **bundles** with assets (e.g., a pack of dashboards). Adds zip-slip and decompression-bomb risks, so keep v1 simple |
| Binary custom format | Avoid: not reviewable in git, harder to debug |

Notes:
- `.znv` does **not** make dashboards secure or secret. Treat every imported file as hostile input.
- Because built-in dashboards live in the repository, they must be **text and diff-friendly** so reviewers can read changes in pull requests. This is another reason to keep JSON inside.
- "Only compatible with Zenvora" is achieved by the `znv` marker, `kind`, versioned schema, and Zenvora-specific widget/query semantics. It does not need an invented grammar.

### 6.2 Format v1 (envelope)
UTF-8 JSON, canonical key order when written by Zenvora (stable diffs), max size limits (Section 6.4).

```json
{
  "znv": "1",
  "kind": "dashboard",
  "id": "zenvora.builtin.fleet-overview",
  "title": "Fleet Overview",
  "description": "Health, top offenders, problems and alerts across all servers.",
  "version": "1.0.0",
  "min_app_version": "0.0.0",
  "tags": ["fleet", "overview"],
  "requires": {
    "metrics": ["system.cpu.utilization", "system.memory.utilization", "system.filesystem.utilization"],
    "sources": ["zenvora-agent"]
  },
  "variables": [ ],
  "time": { "range": "1h", "refresh": "30s" },
  "widgets": [ ],
  "integrity": { "sha256": "<hash of canonical body>", "signature": { "alg": "ed25519", "key_id": "zenvora-builtin-1", "sig": "<base64>" } }
}
```
- `integrity.sha256` covers the canonical body (everything except `integrity`). `signature` is **optional**: built-ins are signed with a Zenvora key (reuse the existing signing infrastructure), user exports are unsigned by default.
- **Extensibility:** unknown top-level fields are rejected; unknown fields inside `x-*` extension objects are preserved and ignored.
- Future kinds: `dashboard-bundle` (several dashboards), `view`, `report`. Not in v1.

### 6.3 Schema and fixtures
- JSON Schema in `contracts/v1/znv-dashboard.schema.json` (Draft 2020-12, consistent with existing contracts).
- Conformance fixtures under `tests/contracts/fixtures/v1/znv/`: valid, invalid, oversized, deep nesting, unknown fields, wrong version, tampered hash, bad signature, XSS strings, huge regex, 10,000 widgets.
- A CLI/script `scripts/znv validate <file>` and `scripts/znv sign <file>` used in CI for built-ins.

### 6.4 Limits (enforced on import **and** on load of built-ins)
| Limit | Default |
|---|---|
| File size | 1 MiB per dashboard |
| Widgets per dashboard | 60 |
| Queries per widget | 8 |
| Series per widget (render) | 50 hard cap, 20 default |
| Variables | 20 |
| Text widget length | 10,000 chars |
| JSON nesting depth | 12 |
| Regex length/complexity | bounded (reject catastrophic patterns) |
| Strings | max lengths per field; Unicode normalized; control characters rejected |

### 6.5 Export
- Menu: **Dashboard > Export (.znv)**. Downloads `<slug>-<date>.znv`.
- Contains **configuration only**: no metric data, no tenant IDs, no user IDs, no secrets, no kiosk tokens, no share links, no version history.
- Option **"Make portable"** (default on): replaces environment-specific values (specific host IDs/hostnames in filters) with variables or removes them, and lists what it changed. Option off keeps them as-is with a warning.
- Records an audit event (who, what, when).
- Permission: `dashboards:read` on that dashboard (shared dashboards follow existing visibility rules).

### 6.6 Import
Flow: **Import (.znv)** > choose file (or drag-drop) > **preview** > confirm.
1. **Validate** (size, schema version, schema, limits, integrity hash, signature if present). On failure: precise, friendly error (which field, which limit); nothing is saved.
2. **Preview screen:** title, description, number of widgets, widget thumbnails/list, variables, **required metrics and whether they exist in this workspace** (green/amber), signature status ("Built-in, signed", "Imported, unsigned"), warnings (missing metrics, unsupported widget version, environment-specific filters).
3. **Conflict handling:** if the same `id` exists: *Create a copy* (default), *Replace* (only for dashboards the user can edit; creates a new version in history), *Cancel*.
4. **Remap helper (simple):** unresolved variables default to "All"; missing metrics keep the widget but show the "no data, here's how to collect" state.
5. Save as **private** by default; sharing is a separate, explicit action.
6. Audit event; rate limit on imports per user.
- Permission: `dashboards:write`. Importing into shared scope requires the same permission as creating shared dashboards.
- No automatic execution of anything in the file.

### 6.7 Security requirements **[HUMAN REVIEW]**
1. **Untrusted input:** strict schema validation, size/depth/count limits, safe parsing; reject duplicate keys; no `eval`, no dynamic code, no HTML rendering of any field.
2. **No raw SQL.** Imports may never contain ClickHouse SQL. Advanced PromQL is allowed only if it passes the compiler and cost limits; otherwise the widget is imported disabled with a warning.
3. **Text widgets:** sanitized Markdown subset; links open with `rel="noopener noreferrer"`; no remote images or iframes (air-gap and tracking safety).
4. **No secrets** in exports; scanner rejects strings that look like tokens or secrets on import and export.
5. **Tenant isolation:** imported content cannot reference other tenants' resources; IDs in the file are never trusted as foreign keys; all lookups go through the importing tenant's scope.
6. **Integrity vs authenticity:** hash proves integrity only; signature proves origin. UI must clearly distinguish signed built-ins from unsigned imports. Verify signature with pinned public keys shipped in the app; unknown `key_id` = unsigned.
7. **Denial of service:** bound CPU/memory during validation; run validation with timeouts; cap concurrent imports.
8. **Audit and RBAC** on export, import, replace, and template instantiate.
9. Fuzz test the validator (Go/Python fuzzers) and include the hostile fixtures above in CI.

---

## 7. Built-in Dashboards (Stored in the Codebase)

### 7.1 Location and loading
- Source files: `dashboards/builtin/*.znv` (text, reviewed in PRs).
- Loaded at API startup, **validated and signature-checked**; invalid files fail the build/CI and are skipped at runtime with an error log.
- **Not copied into every tenant.** They appear in the "Start from a template" list; choosing one creates a **private copy** in the user's workspace (`template_id`, `template_version` recorded).
- Built-ins are **read-only**; users customize copies. When the app ships a newer template version, existing copies are untouched; the UI may offer "A newer version of this template exists: view changes / create new copy" (later enhancement).
- Where they live long term (a repository, a download location, or a catalog) is **decided later**; keep the loader behind an interface (`TemplateSource`) so the source can change without UI changes.

### 7.2 Initial set (target 8; each must work with real data paths)
| # | Dashboard | Main widgets | Data needed |
|---|---|---|---|
| 1 | **Fleet Overview** | Servers online (stat), problems and alerts (stats), top 10 CPU, top 10 memory, disk space (top N bar), fleet heatmap, status grid, recent problems | Zenvora agent host metrics |
| 2 | **Server Detail** (`$host` variable) | CPU (user/system/iowait stacked), load average, memory used/cache, swap, disk usage per mount, disk IO, network in/out, top processes (table), recent logs | Zenvora agent |
| 3 | **Windows Server** (`$host`) | CPU, memory, disk, network, services status | Zenvora agent on Windows |
| 4 | **Network Devices** (`$device`) | Interface traffic in/out (dual series), errors/discards, device CPU/memory, up/down status grid | SNMP collector |
| 5 | **Storage Capacity** | Pool used %, subscription, growth, days-to-full (table with sparklines), path health | Storage module data |
| 6 | **Problems & Alerts** | Problems by severity, MTTR, noise reduction (real counts), firing alerts table | Platform data |
| 7 | **Platform Health** | Ingest rate, queue lag, writer lag, ClickHouse/Postgres health, collector status | Self-monitoring metrics |
| 8 | **Telegraf Host Overview** | CPU (100 - idle), memory used %, disk used %, disk IO, network rate, system load, processes | **Requires Influx-compatible ingest (not built yet)**; keep the file in the repo marked `requires.sources: ["influx-telegraf"]` and **hide it** until that source exists |

Each built-in declares `requires.metrics`. If a required metric is missing in the workspace, the dashboard still opens and affected widgets show the helpful "no data" state with a "How to collect this" link (not a blank chart).

### 7.3 Quality bar for built-ins
- Designed for at most 10 widgets above the fold; clear titles in plain language; sensible units and thresholds.
- Use variables (host, group, env) instead of hardcoded names.
- Screenshots generated for docs (Playwright) from seeded data.
- Reviewed by a person who is not the author (design and correctness).

---

## 8. Data and Naming Considerations

### 8.1 Metric catalog
Use the existing metric catalog and pickers from the Metrics page (units, categories, friendly names). Add missing metadata (unit, type gauge/counter, description) so widgets can pick the right `agg`, unit, and `rate` handling automatically.

### 8.2 Counters
Counters (network bytes, disk IO bytes) need `rate`. The editor should detect counters from catalog metadata and apply `rate` by default; formulas can then build "bytes/s" to "bits/s".

### 8.3 Telegraf compatibility (future dependency)
Your workflow (Telegraf → Influx-style write → ready-made dashboard) depends on the **Influx-compatible ingest** described in `LDAP-AND-INFLUX.md`, which is **not built yet**.
- Telegraf's CPU metric is idle percentage; the dashboard needs `100 - cpu_usage_idle`, which the formula feature supports.
- Telegraf names and tags (`cpu_usage_idle{cpu="cpu-total",host}`, `mem_used_percent`, `disk_used_percent{path}`, counters for `net_bytes_recv`) depend on the mapping decisions in INF-05 (metric naming, counter hints).
- Decision needed later: a **metric alias layer** (a dashboard asks for a canonical metric like `host.cpu.utilization`, and each source maps to it) versus separate dashboards per source. For v1, ship separate dashboards per source and revisit.
- Until the ingest exists, the Telegraf dashboard is kept in the repo and hidden; its tests use fixtures.

---

## 9. Later / Optional
- Grafana JSON to `.znv` converter (best effort; many Grafana community dashboards use InfluxQL/Flux queries that cannot be translated 1:1).
- `.znv` bundles with assets (zip) and dashboard packs.
- Template update notifications and "reset to template".
- Repeat-by-variable panels (one panel per server).
- Scheduled report from a dashboard (already partly present in reports).
- Per-widget alerting ("create alert from this chart" using the same query spec).

---

## 10. API (illustrative; reconcile with existing routes)

| Endpoint | Purpose | Permission |
|---|---|---|
| `POST /api/v1/dashboards/query` | Batch-execute multiple widget queries for one dashboard render; returns series and metadata; applies caps and caching | `metrics:read` |
| `GET /api/v1/dashboards/templates` | List built-in templates (metadata, preview, requirements met or not) | `dashboards:read` |
| `POST /api/v1/dashboards/templates/{id}/instantiate` | Create a private copy from a template | `dashboards:write` |
| `GET /api/v1/dashboards/{id}/export` | Download `.znv` (`portable=true|false`) | `dashboards:read` |
| `POST /api/v1/dashboards/import/preview` | Validate and preview a `.znv` without saving | `dashboards:write` |
| `POST /api/v1/dashboards/import` | Save an imported dashboard (copy or replace) | `dashboards:write` |
| `GET /api/v1/metrics/catalog` | Metrics with units/types for pickers (reuse existing if present) | `metrics:read` |

All endpoints: tenant-scoped, RBAC-gated, audited for mutations and exports, shared error envelope, rate limited, covered by the API E2E suite (cross-tenant, RBAC matrix, hostile `.znv` fixtures).

---

## 11. Performance and Limits
- **One batched query request per dashboard render**, not one per widget; the server deduplicates identical queries.
- Cache results in Valkey keyed by tenant + normalized query + time bucket; short TTL (about the refresh interval).
- **Default caps:** 20 series per widget (50 max), 50,000 points per widget; automatically choose rollup tier by time range; downsample for display.
- **Lazy-load** widgets that are outside the viewport; cancel in-flight requests when filters change.
- Minimum auto-refresh 10 seconds; pause refresh on hidden tabs.
- ClickHouse protections: per-query memory/time limits and a concurrency cap (from the FINDING-10 fix); on limits, return a clear 503/422 with a friendly message, never a 500.
- Report p95 render times for the built-in Fleet Overview with 100 and 1,000 simulated servers.

---

## 12. Phases and Tasks

### Phase DB0: Audit and Quick Fixes (1-3 days)
| ID | Task | Acceptance |
|---|---|---|
| DB0-01 | Audit `mfe-dashboards`, dashboards API, DB schema, current widget JSON, chart component, existing export features, and tests; write `docs/designs/dashboards-v2-audit.md` | Gap list against this spec |
| DB0-02 | Fix legend/axis overlap, title truncation, and toolbar clutter (move actions to a "⋯" menu) | Visual tests pass in dark/light, at 1280 and 1920 widths |
| DB0-03 | Find and fix why only the CPU widget works and why it "breaks" (identify exact failure: metric picker, request, rendering, or data) | Any catalog metric can be added; root cause written in the audit doc |
| DB0-04 | Separate view and edit modes; remove the false "Updated 16m ago" warning behavior | UI truth tests |

### Phase DB1: Model v2 and Query Layer
| ID | Task | Acceptance |
|---|---|---|
| DB1-01 | JSON Schema for widget/dashboard v2 and `.znv` v1 in `contracts/v1/`; fixtures | Conformance tests pass |
| DB1-02 | Structured query spec compiler (metric, agg, filters, split_by, top_n, interval, time_shift) to the existing query layer; limits enforced | Unit tests; compare against PromQL results for the same queries |
| DB1-03 | Formula engine (safe grammar, bounded) | Fuzz tests; division by zero handled |
| DB1-04 | Batched dashboard query endpoint with caching, caps, downsampling | Load test: 12 widgets x 20 series within budget |
| DB1-05 | Migration: v1 to v2 widgets, `schema_version`, `template_id/template_version` **[HUMAN REVIEW]** | Existing dashboards unchanged visually; down-migration documented |
| DB1-06 | Variables (label_values, custom, interval) with multi-select and "All" | Variables drive all widgets; URL state preserved |

### Phase DB2: Chart Engine and Widgets
| ID | Task | Acceptance |
|---|---|---|
| DB2-01 | Time series v2: multi-series, per-series style, stacking, dual axis, units, null handling, thresholds, bands | Section 4 acceptance table |
| DB2-02 | Legend table (last/min/max/avg), click-to-isolate, hover emphasis, shared tooltip, synced crosshair | Works with 20 series; keyboard accessible |
| DB2-03 | Annotations (problems, alerts, changes) | Markers match source data; click opens item |
| DB2-04 | Compare to previous period | Overlay correct across DST changes |
| DB2-05 | Stat, gauge/bar gauge, Top N, table with sparklines | Visual and unit tests |
| DB2-06 | Fleet heatmap and status grid | Handles 1,000 servers (virtualized/aggregated) |
| DB2-07 | Problems/alerts/logs/SLO widgets, sanitized text widget | Reuse existing APIs; Markdown sanitized |
| DB2-08 | "View as table", Export PNG/CSV/JSON from the widget menu | Matches rendered data |

### Phase DB3: Editor UX
| ID | Task | Acceptance |
|---|---|---|
| DB3-01 | Add-widget wizard with type cards, data step (metric/target pickers, split by, Top N), live preview | Create a multi-server CPU chart in under 1 minute |
| DB3-02 | Series list editor (add/remove/reorder, color, style, axis, unit) | Multiple queries per widget |
| DB3-03 | Drag/resize grid, "⋯" widget menu, undo/redo, unsaved-changes guard | No more Move/Wider buttons |
| DB3-04 | Smart defaults per metric (unit, range, threshold suggestions) | Tested for CPU, memory, disk, network |
| DB3-05 | Template picker in New Dashboard dialog | Lists built-ins with preview and readiness |
| DB3-06 | i18n, plain-language copy, in-context help | Passes content lint |

### Phase DB4: `.znv` Export and Import **[HUMAN REVIEW]**
| ID | Task | Acceptance |
|---|---|---|
| DB4-01 | Canonical writer and strict validator (limits, hash, optional signature) | Fuzz and hostile fixtures pass |
| DB4-02 | Export endpoint and UI with "Make portable" | Re-import into a different workspace works; no tenant or secret data in file |
| DB4-03 | Import preview and import flow with conflict handling and requirement checks | Preview lists missing metrics; copy/replace work |
| DB4-04 | Signing tooling for built-ins and pinned verification keys | Tampered built-in rejected |
| DB4-05 | Audit, RBAC, rate limits, cross-tenant tests | API E2E suite extended |
| DB4-06 | `scripts/znv` validate/sign tools and CI step | CI fails on invalid built-ins |

### Phase DB5: Built-in Dashboards
| ID | Task | Acceptance |
|---|---|---|
| DB5-01 | `TemplateSource` interface and codebase loader; instantiate-on-demand | New workspace shows templates without copying them |
| DB5-02 | Author dashboards 1-7 in Section 7.2 using seeded real data | Each renders with real data; "no data" states verified |
| DB5-03 | Author the hidden Telegraf dashboard with fixtures and `requires` guard | Hidden until the source exists |
| DB5-04 | Screenshot pipeline hooks for docs | Screenshots in the docs workspace |
| DB5-05 | Peer review of every built-in (not the author) **[HUMAN REVIEW]** | Review recorded |

### Phase DB6: Quality
| ID | Task | Acceptance |
|---|---|---|
| DB6-01 | Unit tests: query compiler, formula, schema, migration, validators | Coverage on security-critical paths |
| DB6-02 | Playwright: create multi-server chart; export from workspace A and import into workspace B; use a template; edit/resize/save; variables | Passes in CI |
| DB6-03 | Visual regression: all widget types, dark/light, empty/error/loading | Baselines reviewed |
| DB6-04 | Performance tests (Section 11), including 1,000-server fleet widgets | Budgets met or documented |
| DB6-05 | Accessibility: axe, keyboard, table alternative, reduced motion, high contrast | No serious violations |
| DB6-06 | Cross-installation test: export from one running instance, import into a clean second instance | Works with no manual edits |

---

## 13. Human Review Gates (to be completed by the project owner)

> Status of every gate below: **NOT REVIEWED.** The AI must list changes for each gate in its phase report and must not mark any as approved.

| Gate | What to review | Checklist |
|---|---|---|
| HR-D1 | Migration v1 to v2 (DB1-05) | RLS preserved; reversible; data-preserving; tested with real dashboards; no widened grants |
| HR-D2 | `.znv` validator and import path (DB4-01, DB4-03) | Limits enforced; no code execution; no HTML rendering; no raw SQL; hostile fixtures all rejected; cross-tenant references impossible |
| HR-D3 | Signing and verification (DB4-04) | Keys pinned; unsigned clearly labeled; no downgrade path; private key not in repo |
| HR-D4 | Export contents (DB4-02) | No tenant IDs, user IDs, tokens, kiosk tokens, secrets, or data in files; "portable" behavior documented |
| HR-D5 | New API endpoints (Section 10) | RBAC matrix, tenant isolation, rate limits, audit events, error envelope |
| HR-D6 | Query compiler and formula engine (DB1-02, DB1-03) | Injection-safe; bounded cost; no raw SQL path from user input; regex limits |
| HR-D7 | Text widget sanitization (DB2-07) | XSS test suite passes; links safe; no remote content |
| HR-D8 | Built-in dashboards (DB5-05) | Correct metrics, units, thresholds; plain language; no hardcoded hostnames |
| HR-D9 | Cache keys and batch endpoint (DB1-04) | Tenant always part of cache key; no cross-tenant result reuse |

---

## 14. Rules for the AI Agent

### DO
1. Start with Phase DB0 and report findings before building.
2. Work one task ID at a time; reference it in commits (`feat(DB2-01): multi-series time series`).
3. Reuse existing pickers, catalog, chart theme, i18n, and API patterns; do not duplicate.
4. Keep `.znv` content as **JSON with an envelope**, strictly validated; keep built-ins text and diff-friendly.
5. Treat every import as hostile; add tests for every limit.
6. Provide all six data states (loading, empty, partial, error, stale, populated) for every widget.
7. Add tests, screenshots (dark/light), and docs updates with each phase; update the docs prompt's screenshot manifest.
8. Mark **[HUMAN REVIEW]** items and stop; never self-approve.
9. Record real measurements (hardware, series count, p95) for performance claims.
10. List any assumptions and anything unverified in each phase report.

### DON'T
1. Don't invent a new text syntax or binary format; no custom parser beyond the bounded formula grammar.
2. Don't allow raw SQL, HTML, scripts, remote images, or iframes in dashboards or imports.
3. Don't include tenant IDs, user IDs, tokens, kiosk tokens, or secrets in exports.
4. Don't copy built-in dashboards into every tenant; instantiate on demand.
5. Don't build a template gallery or marketplace page (out of scope).
6. Don't show hardcoded numbers or fake data in any widget (UI truth rules apply).
7. Don't render more than the caps without a clear "showing top N" message.
8. Don't ship the Telegraf dashboard as visible until the Influx-compatible ingest exists.
9. Don't break existing dashboards: v1 must keep working through the migration window.
10. Don't claim performance or accessibility results without running the tests.

---

## 15. Open Questions

1. **Metric naming for Telegraf:** keep Telegraf names as `<measurement>_<field>` and build separate dashboards, or build a metric alias layer so one dashboard works for both the Zenvora agent and Telegraf?
2. **Template updates:** when a built-in template improves, should existing copies be left alone (default), offer a "new version available" prompt, or auto-update unmodified copies?
3. **Signing user exports:** keep unsigned (default), or let admins sign exports with a workspace key?
4. **Limits:** are 60 widgets, 50 series, and 1 MiB per file acceptable for your largest customers?
5. **Dashboard sharing across workspaces:** only through `.znv` files (default), or also a workspace-to-workspace "publish" later?
6. **Which dashboards matter most for the first demo** (so they get designed and polished first)?
7. **Multiple dashboards per file** (`dashboard-bundle`) needed soon?
8. Should "Explore" and "Create alert from this chart" be in v1 of the editor?

---

*Update this file as tasks complete. Mark done items with date, commit hash, and evidence; mark human review gates only when the owner has signed them off.*
