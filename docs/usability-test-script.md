# Zenvora Usability Test Script & Recording Template

**Requirement:** U18-06  
**Target:** ≥ 5 of 6 tasks completed unaided per participant (`>= 83%` unaided completion rate) across 5 representative users.

---

## 1. Facilitator Instructions

1. **Environment setup:** Start Zenvora in `lite` or `standard` profile with seeded demo telemetry (hosts, services, metrics, logs, problems, and alert rules). Ensure the participant is logged in as an `operator` (or `admin` for Task 6) on `#/home`.
2. **Think-aloud protocol:** Ask the participant to narrate what they are looking for and why they click each control.
3. **Unaided rule:** Do **not** hint, point, or name menu items while the timer is running. Only intervene if the participant explicitly gives up or asks to skip; mark that task as **Assisted / Failed** in the recording table.
4. **Timing & errors:** Start the stopwatch when the task prompt is read aloud. Stop when the participant reaches the target state or gives up. Count every wrong-turn navigation, dead-end click, or misread label as an **Error**.

---

## 2. Representative User Profiles (5 Participants)

| ID | Role | Background | Primary Focus |
|---|---|---|---|
| **P1** | SRE / On-Call Engineer | 4 yrs experience with Prometheus & Grafana | Fast triage from `#/home` to `#/problems` and root cause |
| **P2** | NOC Operator | 2 yrs experience with ManageEngine / SolarWinds | Monitoring `#/servers`, `#/service-map`, and alert acknowledgements |
| **P3** | Platform / Infra Engineer | 5 yrs Linux & Kubernetes | Exploring `#/metrics`, `#/logs`, and `#/integrations` |
| **P4** | Enterprise IT Admin | 6 yrs ServiceNow CMDB & IAM administration | User roles, privacy settings, and audit logs under `#/admin/*` |
| **P5** | Application Developer | 3 yrs backend services, minimal ops tooling | Finding service health (`#/slos`) and correlated logs (`#/logs`) |

---

## 3. Core Usability Tasks (6 Tasks)

| Task | Prompt Read to Participant | Success Criteria (Unaided) | Target Time |
|---|---|---|---|
| **T1** | "From the Home overview, find which server currently has the highest CPU or memory pressure and open its detail view." | Navigates to `#/servers/:hostId` for the degraded host. | ≤ 45 s |
| **T2** | "Open the active problem affecting the checkout or payment path and identify the suspected root cause." | Opens `#/problems/:id` and reads the deterministic RCA / evidence drawer. | ≤ 60 s |
| **T3** | "Inspect the dependency map around the impacted service to see which downstream nodes are affected." | Opens `#/service-map` and locates the impacted service node and its neighbors. | ≤ 45 s |
| **T4** | "Query CPU utilization over the last 15 minutes for the affected host in Metrics." | Opens `#/metrics`, selects or filters the host/metric, and views the time-series chart. | ≤ 60 s |
| **T5** | "Find recent error logs for that host or service in the Log Explorer." | Opens `#/logs`, applies a severity or host filter, and locates matching log rows. | ≤ 60 s |
| **T6** | "Create or inspect an alert rule, or (for Admin) verify where privacy & local analytics settings live." | Opens `#/alert-rules` (or `#/admin/privacy`) and locates the target control. | ≤ 45 s |

---

## 4. Session Recording Template

Duplicate this table for each participant (`P1`–`P5`).

**Participant ID:** `____` | **Date:** `____-__-__` | **Facilitator:** `________`

| Task | Completed Unaided? (Y/N) | Time (sec) | Error Count | Notes / Friction Observed |
|---|---|---|---|---|
| **T1** | | | | |
| **T2** | | | | |
| **T3** | | | | |
| **T4** | | | | |
| **T5** | | | | |
| **T6** | | | | |

**Participant Summary:**
- **Unaided tasks completed:** `___ / 6` (Target: `>= 5 / 6`)
- **Total errors:** `___`
- **Top 3 friction points:**
  1. 
  2. 
  3. 
