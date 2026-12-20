# Zenvora Pitch & Guided Demo Script

This guide provides repeatable, audience-tailored walkthroughs of Zenvora using **Demo Mode**, the **10-minute `"Checkout is slow"` scripted scenario**, and **Presenter Mode**.

---

## 1. Launching Demo Mode & Presenter Mode

### Option A — Evaluation Workspace from Sign-In (Recommended for Live Pitches)
1. Open the Zenvora UI at `/#/login`.
2. Click **`Try with sample data`** (`[data-testid="try-sample-data-btn"]`).
3. Zenvora enters an isolated evaluation workspace (`dataMode = 'demo'`), navigates to `/#/home`, and displays the permanent top banner: **`DEMO DATA, not your production environment`**.

### Option B — Explicit Opt-In from Admin Settings
1. Navigate to **`Admin` -> `Data & Privacy`** (`/#/admin/privacy`).
2. Locate the **`Demo & Evaluation Workspace`** card and toggle **Demo Mode** on.
3. Use **`Reset sample workspace`** at any time to restore the scenario to `Step 1/6` (`t=0m`).

### Enabling Presenter Mode
1. In the permanent Demo Banner at the top of the shell, click **`Presenter`** (`[data-testid="demo-presenter-toggle-btn"]`).
2. A floating, non-blocking **Presenter Mode** overlay appears in the bottom-right corner (`[data-testid="presenter-overlay"]`).
3. Select the target audience (**`NOC`**, **`SRE`**, **`Executive`**, or **`Security`**) to tailor talking points and use **`Jump to ...`** / **`Next step`** to advance through the 6 stages.

---

## 2. The 10-Minute `"Checkout is slow"` Scripted Scenario

| Stage | Timeline | Demo Banner Step | Key State & What Happens |
|---|---|---|---|
| **1. Baseline** | `t = 0m` | `Step 1/6` | Fleet healthy across 1,248 hosts (Rust agents + agentless collectors); 48.6k metrics/sec streaming; zero critical problems. |
| **2. Latency Spike** | `t = 2m` | `Step 2/6` | `checkout-api-01` p99 latency jumps above threshold (`2,450 ms` vs `800 ms`) following `v2.14.8` rollout. |
| **3. Alerts Storm** | `t = 4m` | `Step 3/6` | 14 raw symptom alerts fire across upstream/downstream services (`pg.connections.active`, `http.server.latency_p99`). |
| **4. Grouped Problem** | `t = 6m` | `Step 4/6` | Deterministic 5-minute + 2-hop BFS correlation collapses 14 raw alerts into 1 actionable Problem: **`Checkout API is responding slowly`** (`inc-demo-101`). |
| **5. Root Cause & Ticket Draft** | `t = 8m` | `Step 5/6` | Deterministic RCA pinpoints **`pg-primary-01`** DB connection pool exhaustion (`198/180` active connections) after deployment `v2.14.8`; 1-click ServiceNow/Slack draft ready for approval. |
| **6. Resolved** | `t = 10m` | `Step 6/6` | Rollback/mitigation verified, problem status transitions, and **`How it works`** (`/#/help/status`) confirms end-to-end platform health. |

> **Demo Banner Controls:** Use **`Play`** / **`Pause`** to auto-advance every 5 seconds, **`Step`** to advance manually on cue, **`Reset`** to return to `Step 1/6`, and **`Exit Demo`** to return to `live` mode.

---

## 3. Audience-Specific Demo Flows

### Flow 1: NOC / Operations (5–7 Minutes)
**Focus:** Alert noise reduction, single-pane triage, and 1-click ServiceNow/Slack escalation.

| Timing | Exact Click / Navigation | Expected Screen State | Talking Points |
|---|---|---|---|
| `0:00–1:00` | On `/#/login`, click **`Try with sample data`**. In Demo Banner, click **`Presenter`** -> select **`NOC`**. | `/#/home` loads with Demo Banner (`Step 1/6`) and Presenter Overlay (`NOC`). | Single pane across Rust agents and agentless collectors without console hopping. |
| `1:00–2:30` | Click **`Step`** 3 times to reach **`Step 4/6`**, then click **`Problems`** in left nav (`/#/problems`). | Problem **`inc-demo-101`** (`Checkout API is responding slowly`, `critical`, `open`, `14` alerts grouped) sits at the top. | 14 raw alerts collapsed into 1 Problem; L1/L2 operators acknowledge one root incident instead of chasing 14 duplicates. |
| `2:30–4:30` | Click **`Checkout API is responding slowly`** (`/#/problems/inc-demo-101`). | Problem Detail opens with affected entities (`pg-primary-01`, `checkout-api-01`), timeline, and RCA evidence. | Upstream dependency edge (`hop_distance: 1`) separates root cause from downstream symptoms. |
| `4:30–6:00` | Scroll to **Tickets / Escalation** and click **`Draft ServiceNow Ticket`** (or **`Draft Slack Update`**). | Pre-populated incident draft referencing `inc-demo-101`, `pg-primary-01`, and `alerts_grouped: 14` (approval-gated). | 1-click escalation with zero manual copy-paste; human approval gate before external ticket creation. |

---

### Flow 2: SRE / Platform Engineering (7–10 Minutes)
**Focus:** Deterministic-first RCA, topology blast radius, and Metrics + Logs correlation.

| Timing | Exact Click / Navigation | Expected Screen State | Talking Points |
|---|---|---|---|
| `0:00–1:30` | Enter Demo Mode via **`Try with sample data`**, open **`Presenter`** -> select **`SRE`**, and click **`Service Map`** (`/#/service-map`). | Dependency graph highlights `checkout-api-01` -> `pg-primary-01` degraded edge. | 2-hop BFS traversal links infrastructure, DB, and app tiers; weighted entity resolution merges CMDB + agent telemetry. |
| `1:30–3:30` | Advance to **`Step 5/6`** (`Step` button) and navigate to **`Problems`** -> **`Checkout API is responding slowly`** (`/#/problems/inc-demo-101`). | Timeline shows `Deployment v2.14.8 rolled out to checkout-api` (`00:05:00Z`) followed by `pg.connections.active crossed 180 (observed 198)` (`00:08:12Z`). | Deterministic graph + z-score/EWMA RCA runs first; local LLM only summarizes with citation-verified evidence. |
| `3:30–5:30` | Click **`Metrics`** (`/#/metrics`) in the left nav. | Time-series charts render latency & connection pool saturation (ClickHouse `Gorilla+ZSTD` rollups). | PromQL compiles directly to ClickHouse `metrics_samples` / `1m` / `5m` / `1h` tables; optional Live Push SSE from gateway. |
| `5:30–7:30` | Click **`Logs`** (`/#/logs`) in the left nav and filter by `checkout-api` / `pg-primary-01`. | Structured log stream surfaces connection pool timeout entries aligned with `00:08:12Z`. | Sub-10 MB Rust agent (`< 10 MB` RSS) ships metrics and logs over mTLS without touching any DB directly. |

---

### Flow 3: Executive / VP Engineering (4–5 Minutes)
**Focus:** Measurable ROI, zero rip-and-replace, and predictable self-hosted economics.

| Timing | Exact Click / Navigation | Expected Screen State | Talking Points |
|---|---|---|---|
| `0:00–1:15` | Enter Demo Mode via **`Try with sample data`**, open **`Presenter`** -> select **`Executive`**. Stay on **`Home`** (`/#/home`). | **`Operational Value`** (`RoiValuePanel`) shows **`Demo sample`** badge, **Alerts grouped**, **Time to find cause**, and **Servers covered**. | Truthful by design: hidden in empty live workspaces, badged `Demo sample` in evaluation, and computed from real telemetry in production. |
| `1:15–2:45` | Click **`Next step`** in Presenter Overlay to step through **`Service Map`** (`/#/service-map`) and **`Problems`** (`/#/problems`). | Shows blast radius and `14 -> 1` problem grouping without war-room finger-pointing. | Sits on top of existing ServiceNow, Dynatrace, and ManageEngine investments—no rip-and-replace project. |
| `2:45–4:30` | Click **`Jump to How it works`** at Step 6 (`/#/how-it-works`). | 4-stage architecture diagram (`Collection` -> `Ingestion Gateway` -> `Storage & Stream` -> `Deterministic RCA & Air-Gapped AI`). | Single Helm chart (`standard`, `lite`, `openshift`) or air-gap bundle deploys in under 30 minutes with zero external SaaS lock-in. |

---

### Flow 4: Security / CISO & Compliance (5–6 Minutes)
**Focus:** Zero-egress architecture, mTLS agent isolation, PostgreSQL RLS, Ed25519 signed checks, and PII-masked AI.

| Timing | Exact Click / Navigation | Expected Screen State | Talking Points |
|---|---|---|---|
| `0:00–1:30` | Enter Demo Mode, open **`Presenter`** -> select **`Security`**, and navigate directly to **`How it works`** (`/#/how-it-works` or `/#/help/status`). | Interactive 4-stage pipeline diagram renders component statuses (`Demo sample` in demo mode; bound to `GET /api/v1/workspace-status` in live mode). | Agents talk **only** to `gateway/` over mTLS SPIFFE SAN (`:9443`); zero DB drivers or credentials ever ship in the Rust agent binary. |
| `1:30–3:00` | Click each stage card (**`Collection`**, **`Ingestion Gateway`**, **`Storage & Stream`**, **`Deterministic RCA & Air-Gapped AI`**). | Detail panel updates with component-level reachability and security controls. | Every Postgres table enforces `FORCE ROW LEVEL SECURITY` scoped to `tenant_id`; Ed25519 signatures gate all server-pushed checks and updates (`SEC-15`). |
| `3:00–4:30` | Navigate to **`Problems`** -> **`Checkout API is responding slowly`** (`/#/problems/inc-demo-101`) and open **AI Evidence**. | AI summary renders with cited evidence and zero raw secrets/PII. | PII masking scrubs credentials and identifiers before local `vLLM`/`Ollama` inference—zero telemetry leaves the customer network. |
| `4:30–5:30` | Navigate to **`Admin` -> `Audit Log`** (`/#/admin/audit`) or **`Data & Privacy`** (`/#/admin/privacy`). | Immutable audit log view and 1-click **`Reset sample workspace`** control. | Append-only `trg_audit_logs_immutable` audit trail tracks every acknowledgement, RBAC change, and ticket approval. |

---

## 4. Generating Pitch Deck Screenshots

To regenerate all 7 high-DPI (`1440x900`, `deviceScaleFactor: 2`) pitch screenshots into `ai-workspace/screenshots/pitch/`:

```powershell
Push-Location ui
$env:NODE_PATH = (Resolve-Path node_modules).Path
npx playwright test ../e2e/pitch-screenshots.spec.ts
Pop-Location
```
