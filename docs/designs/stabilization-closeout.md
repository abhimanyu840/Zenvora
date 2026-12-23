# Zenvora Stabilization Closeout

*   **Author:** Abhimanyu Kumar
*   **Status:** Executed (`6178eef`, `f24793a`, `4cbd153`, `25d03bd` committed on `main`; `143` validated READMEs shipped; `gateway/cmd/gateway/README.md:28` synced on `2026-12-24`). See `docs/designs/2026-12-24_DRIFT_REPORT.md` for post-execution deltas (`api/tests/` now has `35` `.py` files).
*   **Date:** 2026-12-22
*   **Baseline Commit:** `e4cd2d8` (historical closeout baseline: `main` at `8e18c2c`)
*   **Source Spec:** [09-Stablisation-Closeout-1.md](../../ai-workspace/prompts/specs/09-Stablisation-Closeout-1.md)

--------------------------------------------------------------------------------

## Overview

This document defines the plan to close Zenvora's engineering stabilization pass (`ZV-FIX-01..07`) before starting Phase 55 implementation. It turns the five workstreams in [09-Stablisation-Closeout-1.md](../../ai-workspace/prompts/specs/09-Stablisation-Closeout-1.md) into concrete, auditable deliverables without changing Phase 55–57 code, removing `[HUMAN REVIEW]` gates, deleting files, or committing unapproved changes.

### Context Glossary

*   **`ZV-FIX-01..07`:** Stabilization fix IDs tracked in [engineering-stabilization-report.md](../validation/engineering-stabilization-report.md) covering Phase 54 UAT, API test isolation, idempotency/dedup, and topology provenance/freshness.
*   **Deployment profiles (`lite` / `standard` / `distributed`):** Control-plane modes selected by `ZENVORA_DEPLOYMENT_PROFILE` (`api/app/config.py:192-194`); `lite` targets single-node Kafka-free deployments (`<= 100` hosts, `<= 10,000` mps), while `standard`/`distributed` use Kafka.
*   **`QUEUE_BACKEND`:** Gateway ingestion backend (`kafka`, `lite`, or `none`) read at `gateway/cmd/gateway/main.go:64`.
*   **`flows` / `flows_ingest`:** Network flow telemetry (`NetFlow`/`IPFIX`/`sFlow`) accepted on the gateway via `POST /v1/flows` (`flows_ingest` governs gateway ingestion, not control-plane read endpoints under `/api/v1/flows/*`).
*   **`Hummingbird`:** Legacy product name preserved only in historical shipped decision logs (do not rewrite historical v1/v2 records).

## The Problem

Starting Phase 55 on the current working tree carries forward five integrity gaps verified on `main` at `8e18c2c`:

1.  **Incomplete post-fix API regression record:** [engineering-stabilization-report.md](../validation/engineering-stabilization-report.md#L34) records `299 passed, 1 failed` in `192.21s` before the `api/app/routers/flows.py` fix, followed by only the targeted `api/tests/test_flows.py` rerun (`9 passed in 13.06s`), while line 72 prints an earlier `296 passed, 18 warnings in 71.98s` run. There are `32` `.py` test files under `api/tests/` without a single recorded full post-fix run.
2.  **Capability advertisement contradicts gateway runtime in `lite` mode:** [config.py](../../api/app/config.py#L40) reports `"flows_ingest": False` for `lite` (mirrored in [test_workspace_status_u15.py](../../api/tests/test_workspace_status_u15.py) and [lite-profile-validation.md](../implementation/phase-49/lite-profile-validation.md)), while [main.go](../../gateway/cmd/gateway/main.go#L156) unconditionally mounts `ingest.NewLiteFlowsHandler(...)` when `backend == "lite" || backend == "none"` and registers routes at [main.go](../../gateway/cmd/gateway/main.go#L354-L363) with a blind `specs[0]` fallback. In addition, `api` reads `ZENVORA_DEPLOYMENT_PROFILE` (`config.py:192-194`), `gateway` reads `QUEUE_BACKEND` (`main.go:64`), and `storage/cmd/writer/main.go:39-43` defaults `ZENVORA_FLOWS_ENABLED` to `"false"`.
3.  **Unclassified dirty working tree:** Before closeout edits, `git status --porcelain` reports `175` entries (`177` files under `git status --porcelain -uall`): `24` modified tracked files, `145` untracked `README.md` directory contracts, and remaining untracked files including `docs/designs/stabilization-closeout.md`, `.planning/phases/54-handoff-envelope-lite-spool-vertical-slice/54-VERIFICATION.md`, `docs/validation/` (`3` files: `engineering-stabilization-report.md`, `project-status-detailed.md`, `real-server-validation-register.md`), `storage/postgres/migrations/00027_entity_relationships_provenance.sql`, `storage/writer/writer_idemp_test.go`, and `test-results/.last-run.json` (`45` bytes: `{"status": "failed", "failedTests": []}`). [engineering-stabilization-report.md](../validation/engineering-stabilization-report.md#L6) is stale (`22 tracked files modified`), and line 12 falsely claims `.planning/phases/` is gitignored.
4.  **Contradictory project tracking documents:** [STATE.md](../../.planning/STATE.md#L5-L18) mixes `milestone: v2.3` with `current_phase: 54`, `Current focus: Phase 19a` (`:28-35`), v1 `6/6 phases` (`:104`), stale `Session Continuity` (`:112-114`), and `Execute Phase 54` (`:118`). [ROADMAP.md](../../.planning/ROADMAP.md#L34) and `:158` leave Phases `19a` and `54` unchecked despite executed plans on disk. [REQUIREMENTS.md](../../.planning/REQUIREMENTS.md#L49-L57) leaves `P54-01..P54-06` unchecked and line `49` still references `ad2a0f7`.
5.  **Verification drift risk without a commit split:** Functional edits in `api/app/routers/{flows,topology}.py`, `gateway/cmd/gateway/main.go`, `gateway/internal/{ingest,jsoningest}/`, `storage/writer/writer.go`, and `ui/packages/mfe-hosts/src/HostDetailView.tsx` sit mixed with regression tests (`gateway/internal/sink/parity_test.go`, etc.), planning docs, verification reports, and `145` untracked `README.md` files.

## Goals

*   Record one authoritative post-fix result for the full `api/tests/` suite (`32` `.py` files) including exact pass, fail, skip, warning counts, exit code, and elapsed duration.
*   Disable unspooled Lite `POST /v1/flows` in `gateway/cmd/gateway/main.go` so gateway route gating matches `api/app/config.py:40` (`"flows_ingest": False`) when `QUEUE_BACKEND` matches `ZENVORA_DEPLOYMENT_PROFILE` (`lite`/`none` ↔ `lite`, `kafka` ↔ `standard`/`distributed`), and eliminate the `specs[0]` listener leak when OTLP is disabled.
*   Classify every pre-closeout and closeout working-tree entry (`175` porcelain entries / `177` `-uall` files pre-closeout) into exactly one bucket in `docs/validation/stabilization-closeout-report.md`, including all `145` untracked directory `README.md` contracts and `test-results/.last-run.json`.
*   Reconcile `.planning/{STATE,ROADMAP,REQUIREMENTS}.md`, [engineering-stabilization-report.md](../validation/engineering-stabilization-report.md), and [real-server-validation-register.md](../validation/real-server-validation-register.md) around one verified fact table without inventing completion evidence.
*   Refresh automated verification evidence and `covered_digest` SHA-256 values for phases whose covered files changed (`16`, `17`, `18`, `19a`, `41`, `51`, `54`) while flagging frontmatter-vs-body contradictions and leaving every `[HUMAN REVIEW]` and real-server gate deferred.
*   Publish `docs/validation/stabilization-closeout-report.md` as the single source of truth for closeout counts, test results, and the proposed 4-commit + excluded-artifacts breakdown.

## Non-Goals

*   Starting any Phase 55, 56, or 57 implementation work.
*   Changing `storage/cmd/writer/main.go:39-43` (`ZENVORA_FLOWS_ENABLED=false` default) — tracked as an out-of-scope `standard`/`distributed` follow-up.
*   Approving, closing, or removing any `[HUMAN REVIEW]` gate or marking hardware, vendor sandbox, Linux `-race`, `buf`, `helm`, or cluster checks as passed without live evidence.
*   Creating Git commits, pushing branches, modifying `.gitignore`, or modifying Git history/config without explicit approval.
*   Performing destructive cleanup (deleting `test-results/`, `agent-buffer*.db*`, or untracked files).
*   Rewriting historical completed-phase decision logs beyond adding explicit historical labels.
*   Fixing non-regression Windows `vitest` parallel worker timeout noise, cleaning broken `ui/node_modules/@hummingbird/*` junctions, or fixing the `6` cross-subsystem bugs surfaced in root `README.md:44`.

## Resolved Decisions (Q1–Q5)

All five decisions were confirmed during `/egm-resolve` and `/gsd-discuss-phase 54` on `2026-12-22`:

*   **Q1 — Disable unspooled Lite `/v1/flows` (supersedes `P54-03` / `D-54-02` Lite `FlowsWriter` clause):** Remove the `ingest.NewLiteFlowsHandler(...)` mount in `gateway/cmd/gateway/main.go:156` so runtime behavior matches `api/app/config.py:40` (`"flows_ingest": False`). Update all `5` contradicting records: `.planning/REQUIREMENTS.md:54`, `.planning/ROADMAP.md:225,231,235`, `54-VERIFICATION.md`, `54-UAT.md`, and root `README.md:11` (plus `54-CONTEXT.md` `D-54-02`).
*   **Q2 — `145` untracked directory `README.md` contracts:** Run deterministic structural checks across all `145` files plus representative sampling across all `12` top-level directories, route valid contracts into Commit 4, and route any flagged outliers into a separate triage list without deleting files. Carry forward the `6` cross-subsystem bugs from root `README.md:44` as out-of-scope follow-ups.
*   **Q3 — `test-results/` and `.gitignore`:** Classify `test-results/.last-run.json` (`45` bytes) as an excluded uncommitted temporary artifact. Keep `.gitignore` untouched during this closeout and record adding root `/test-results/` (since `.gitignore:48` only ignores `ui/test-results/`) as a follow-up in `docs/validation/stabilization-closeout-report.md`.
*   **Q4 — Verification freshness bar:** Refresh verification only for phases whose `covered_files` intersect dirty/closeout files, recompute `covered_digest` (`gsd-tools.cjs query verification.fingerprint`) where YAML frontmatter tracks it, flag `17`/`18` frontmatter-vs-body contradictions honestly, and make zero hardware/vendor/human-approval claims.
*   **Q5 — Authoritative `.planning/` timeline:** Represent `v2.3` (Phase `19a`: `7/7` executed, `human_needed`) and `v3.0` (Phase `54`: stabilization closeout before Phase `55`) as parallel tracked states in `.planning/STATE.md`.

## Critical User Journeys (CUJs)

### CUJ 1: Operator Checks Whether Phase 55 Is Safe to Start

*   **Given**: The working tree sits on `main` at `8e18c2c` with unclassified dirty entries and contradictory tracking docs.
*   **When**: The operator reads `docs/validation/stabilization-closeout-report.md` and `.planning/STATE.md`.
*   **Then**: Both documents cite the same baseline commit, exact `-uall` dirty-tree counts (pointing to `stabilization-closeout-report.md` as the single count source), full post-fix `api/tests/` result, matched `lite` `flows_ingest` status, current automated verification status and `covered_digest` per affected phase, and an unambiguous list of deferred `[HUMAN REVIEW]` and real-server gates.

### CUJ 2: Client Probes `/api/v1/workspace-status` Under `lite` Profile

*   **Given**: The deployment pairs `ZENVORA_DEPLOYMENT_PROFILE=lite` with `QUEUE_BACKEND=lite` (no Kafka).
*   **When**: A client calls `GET /api/v1/workspace-status` and probes `POST /v1/flows` on the gateway HTTP listener.
*   **Then**: `capabilities.flows_ingest` is `false`, `POST /v1/flows` is unmounted (`404 Not Found`) on every gateway HTTP listener, and `POST /v1/flows` on `kafka` backends mounts only on the OTLP HTTP listener when `lcfg.enableOTLP()` is true (no `specs[0]` leak onto `ProfilePromWrite` or `ProfileJSON`).

### CUJ 3: Reviewer Audits the Proposed Commit Split

*   **Given**: All pre-closeout and closeout working-tree entries are classified under `git status --porcelain -uall`.
*   **When**: The repository owner reviews the proposed commit breakdown in `docs/validation/stabilization-closeout-report.md`.
*   **Then**: Every file belongs to **exactly one** named bucket (`Commit 1`, `Commit 2`, `Commit 3`, `Commit 4`, or `Excluded`). `Commit 1 + Commit 2` are explicitly documented as a single compile/revert unit where API/Go behavior changes pair with regression tests; `Commit 3` and `Commit 4` revert independently. No destructive cleanup or commit has executed.

## Technical Plan (Architecture)

The closeout runs as five ordered workstreams (`W2` before `W1` so the pre-closeout snapshot freezes before edits), feeding one single source of truth: `docs/validation/stabilization-closeout-report.md`.

```text
[Frozen Pre-Closeout Snapshot: main @ 8e18c2c + 175 porcelain / 177 -uall]
   |
   +--> W2: Working-Tree Integrity Inventory (read-only first)
   |      |-- Classify 24 modified + 145 untracked README.md + remaining untracked
   |      |-- Deterministic README checks + root README.md:44 (6 follow-ups)
   |      v
   +--> W1: Functional Regression Closure & Lite flows_ingest Gate
   |      |-- Full api/tests/ (32 .py files) from repo root
   |      |-- Remove NewLiteFlowsHandler mount in gateway/cmd/gateway/main.go:156
   |      |-- Replace specs[0] fallback at main.go:354-363 with lcfg.enableOTLP() gate
   |      |-- Go listener parity test + Python profile capability assertions
   |      v
   +--> W3: Documentation Reconciliation (supersedes P54-03 / D-54-02 Lite clause)
   |      |-- .planning/{STATE,ROADMAP,REQUIREMENTS}.md + 54-CONTEXT.md
   |      |-- docs/validation/{engineering-stabilization-report,real-server-validation-register}.md
   |      |-- docs/implementation/phase-49/lite-profile-validation.md + README.md:11
   |      v
   +--> W4: Verification Freshness & Digest Recomputation
   |      |-- Intersect dirty/closeout files with explicit 7 *-VERIFICATION.md paths
   |      |-- Rerun automated checks; recompute covered_digest; flag 17/18 contradictions
   |      v
   +--> W5: Commit Readiness & Final Report (no git commit/push/delete)
          |-- Single-source count table: Commit 1..4 + Excluded
          +--> docs/validation/stabilization-closeout-report.md
```

### Key Architectural Boundaries

*   **Minimal Go runtime diff:** Leave `gateway/cmd/gateway/listeners.go` untouched so `54-VERIFICATION.md`'s `covered_files` does not expand unnecessarily. `LiteSink` does not implement `ingest.FlowProducer`, and `sink.NewSink` already fails closed on unknown `QUEUE_BACKEND`, so removing line `156` in `main.go` cleanly prevents mounting `POST /v1/flows` on `lite`/`none` without adding a redundant `flowsIngestEnabled` helper.
*   **No `specs[0]` listener leak:** Replace the blind `specs[0]` fallback in `main.go:354-363` with an explicit `lcfg.enableOTLP()` check matching `lcfg.otlpHTTPAddr`.
*   **Deployment pairing invariant (honest parity scope):** Because `api` reads `ZENVORA_DEPLOYMENT_PROFILE` (`api/app/config.py:192-194`), `gateway` reads `QUEUE_BACKEND` (`main.go:64`), and `storage/cmd/writer/main.go:39-43` defaults `ZENVORA_FLOWS_ENABLED` to `"false"`, automated unit tests enforce *component contracts* rather than cross-process env pairing. Deployments must pair `lite` ↔ `QUEUE_BACKEND=lite` and `standard`/`distributed` ↔ `QUEUE_BACKEND=kafka` (with `ZENVORA_FLOWS_ENABLED=true` explicitly documented as a separate follow-up when flow storage is desired).
*   **Retained library code & read router:** Retain `ingest.NewLiteFlowsHandler` in `gateway/internal/ingest/flows_handler.go` (comment-only update marking it unmounted pending future WAL-backed flow support) and keep `api/app/routers/flows.py` mounted for control-plane read/policy endpoints.
*   **No brittle cross-language source-text grep:** Go tests verify gateway mux mounting directly; Python tests verify `profile_capabilities(...)` directly.

## Alternatives Considered

### Alternative A: Flip `api/app/config.py:40` to `"flows_ingest": True` for `lite`

*   **Pros:** Smallest diff (`config.py`, `test_workspace_status_u15.py`, `lite-profile-validation.md`); keeps already-mounted `NewLiteFlowsHandler` active.
*   **Cons:** Widens the `lite` support surface beyond the `54-04` contract (`100` hosts / `10k` mps) and sends flow batches directly to `writer.FlowsWriter` without `LiteSink`'s durable local WAL/spool on ClickHouse outages.
*   **Reason for Rejection:** Rejected in favor of keeping `lite` `flows_ingest: false` and disabling unspooled Lite `/v1/flows` at the gateway.

### Alternative B: Share an Explicit Flag or Reuse `ZENVORA_DEPLOYMENT_PROFILE` in Gateway

*   **Pros:** Eliminates separate `ZENVORA_DEPLOYMENT_PROFILE` vs `QUEUE_BACKEND` drift across services.
*   **Cons:** Adds cross-service config plumbing (or new env flags across Compose/Helm) during a stabilization closeout; mismatched deployments would still require startup validation across pods.
*   **Reason for Rejection:** Deferred out of stabilization closeout; the single-file `main.go` gate fixes the verified `lite` runtime mismatch with zero config-schema change.

### Alternative C: Delete `ingest.NewLiteFlowsHandler` and Its Unit Tests

*   **Pros:** Removes unmounted code from `gateway/internal/ingest/flows_handler.go`.
*   **Cons:** Touches `flows_handler.go` and `7` unit-test call sites without fixing a runtime defect and discards tested direct-ClickHouse writer mapping code.
*   **Reason for Rejection:** Out of scope for stabilization closeout; comment-only notes preserve the library helper for future WAL-backed Lite flows.

### Alternative D: Single Monolithic Commit or Automatic Deletion of `test-results/`

*   **Pros:** Fewer steps before Phase 55.
*   **Cons:** Prevents independent review/revert of functional, test, docs, and `145` directory `README.md` buckets, and violates the no-destructive-cleanup rule in [09-Stablisation-Closeout-1.md](../../ai-workspace/prompts/specs/09-Stablisation-Closeout-1.md#L28).
*   **Reason for Rejection:** Violates commit-readiness isolation and explicit safety constraints.

### Alternative E: Claim Full Verification Including Platform CI, Vendor Sandboxes, or `[HUMAN REVIEW]`

*   **Pros:** Clears open follow-up items on paper.
*   **Cons:** `buf`, `protoc`, `helm`, Linux `go test -race`, live vendor sandboxes, and soak hardware are unavailable on this Windows host, and human security sign-offs have not occurred.
*   **Reason for Rejection:** Prohibited by repository honesty rules and [09-Stablisation-Closeout-1.md](../../ai-workspace/prompts/specs/09-Stablisation-Closeout-1.md#L48-L49).

--------------------------------------------------------------------------------

## Risks & Mitigations

| Risk / Failure Mode | Impact / Limit | Mitigation |
|---|---|---|
| `ZENVORA_DEPLOYMENT_PROFILE` ↔ `QUEUE_BACKEND` mismatch at deploy time | API advertises `flows_ingest: false` while gateway runs `kafka` (or vice versa). | Document pairing invariant in `lite-profile-validation.md` and `stabilization-closeout-report.md`; log unified startup validation as a post-closeout follow-up. |
| `storage/cmd/writer/main.go:39-43` defaults `ZENVORA_FLOWS_ENABLED` to `"false"` | `standard`/`distributed` silently drop Kafka flows unless explicitly enabled. | Out of scope to flip default during closeout; document plainly in `stabilization-closeout-report.md` and `lite-profile-validation.md`. |
| `covered_digest` SHA-256 staleness in `*-VERIFICATION.md` | Verification reports appear fresh after tracked files change. | Recompute via `gsd-tools.cjs query verification.fingerprint` for every touched YAML verification report in W4. |
| `Commit 1` / `Commit 2` compile & test coupling | Reverting only Commit 1 breaks compilation or tests (`dlq.go` `DryRun`→`Execute`, `writer.go` dedup count, `flows.py`/`topology.py`). | Mark `Commit 1 + Commit 2` as a single compile/revert unit in CUJ 3 and `stabilization-closeout-report.md`. |
| Full `api/tests/` exposes new failures or hangs | Delays closeout or tempts broad speculative edits. | Run with `-o faulthandler_timeout=30` from repo root; fix only bounded regressions inside target files and stop-and-report failures outside scope. |
| Deferred platform checks (`-race`, `buf`, `helm`, vendor sandboxes, soak) | Cannot verify Linux/cluster behavior on Windows host. | Leave explicitly marked `NOT RUN` / `DEFERRED_TO_REAL_SERVER_VALIDATION` across all tracking docs. |
| Undocumented callers of Lite `POST /v1/flows` | Receive `404` once line `156` is removed in `lite`/`none`. | Update `54-VERIFICATION.md`, `54-UAT.md`, `lite-profile-validation.md`, `flows_handler.go` comments, and root `README.md:11`. |

--------------------------------------------------------------------------------

## Non-Functional Requirements

*   **Security & Tenancy:** No `[HUMAN REVIEW]` gate may be approved or removed. Tests must not embed credentials, DSNs, or tenant tokens. `POST /v1/flows` on `kafka` backends retains `DualAuthenticator` and `ZENVORA_JSON_MAX_BODY_BYTES` (`16 MiB` default, `gateway/cmd/gateway/main.go:173-176`).
*   **Safety & Reversibility:** Zero destructive filesystem actions (`Remove-Item` / `git clean` / `git checkout`), zero `.gitignore` edits, zero commits, and zero pushes. Disabling Lite `POST /v1/flows` is a single-line revert in `gateway/cmd/gateway/main.go:156`.
*   **Performance & Footprint:** Zero new dependencies in Python, Go, Rust, or npm. No `agent/` source files change.
*   **Honest Reporting:** Every test result cites exact command, exit code, pass/fail/skip/warning count, and elapsed time. Unavailable checks remain `NOT RUN` or `DEFERRED_TO_REAL_SERVER_VALIDATION`.

--------------------------------------------------------------------------------

## Additional Resources

*   Closeout spec: [09-Stablisation-Closeout-1.md](../../ai-workspace/prompts/specs/09-Stablisation-Closeout-1.md)
*   Prior stabilization report: [engineering-stabilization-report.md](../validation/engineering-stabilization-report.md)
*   Detailed status report: [project-status-detailed.md](../validation/project-status-detailed.md)
*   Deferred validation register: [real-server-validation-register.md](../validation/real-server-validation-register.md)
*   Lite capability contract: [lite-profile-validation.md](../implementation/phase-49/lite-profile-validation.md)
*   Repo rules & directory contracts: [AGENTS.md](../../AGENTS.md)

--------------------------------------------------------------------------------

## Detailed Implementation Plan

**Execution boundary:** No Phase 55–57 files are created or modified. No Git commits, pushes, `.gitignore` edits, or destructive file deletions execute. **Bounded regression rule:** If the full `api/tests/` run exposes a failure inside `api/app/routers/{flows,topology}.py` or their direct tests, apply the minimal fix and re-run; if a failure occurs outside the target files listed below, stop and report it rather than widening scope silently.

### Target Files and Read-Only Inputs

#### 1. `gateway/cmd/gateway/main.go` (Modify — only Go production edit)

*   Inside `if backend == "lite" || backend == "none"` (`main.go:144-157`), delete line `156` (`flowsHandler = ingest.NewLiteFlowsHandler(...)`). Leave `BatchWriter` and `TracesWriter` setup unchanged.
*   Leave `s.(ingest.FlowProducer)` at `main.go:168-172` intact (`LiteSink` does not implement `ingest.FlowProducer`).
*   Replace the blind `specs[0]` fallback at `main.go:354-363` so `flowsHandler.RegisterHTTP(specs[i].mux)` only mounts when `flowsHandler != nil && lcfg.enableOTLP()` and `specs[i].addr == lcfg.otlpHTTPAddr` (preventing `POST /v1/flows` from leaking onto `ProfilePromWrite` or `ProfileJSON` listeners when OTLP is off).

#### 2. `gateway/internal/ingest/flows_handler.go` & Root `README.md` (Comment/Doc-Only Updates)

*   Update comment-only notes at `gateway/internal/ingest/flows_handler.go:73,79-80,98,210-211` stating that `NewLiteFlowsHandler` is retained as an unmounted library helper pending future WAL-backed Lite flow support (do not delete code or its `7` unit-test call sites).
*   Update root `README.md:11` to stop describing Lite `FlowsWriter` ingestion as active.

#### 3. `gateway/cmd/gateway/listeners_test.go` (Modify)

*   Leave `gateway/cmd/gateway/listeners.go` untouched.
*   Add a route-mounting test covering `ProfileAll`, `ProfileIngest`, `ProfilePromWrite`, and `ProfileJSON`: assert `POST /v1/flows` returns exact `404` when unmounted (`flowsHandler == nil`, matching `lite`/`none`) and when OTLP is disabled, and returns exact `401` (with a non-nil `DualAuthenticator` wired via `ingest.NewFlowsHandler(nil)` + `SetAuthenticator`) when mounted on the OTLP HTTP listener.

#### 4. `api/tests/test_workspace_status_u15.py` (Modify)

*   Keep existing `lite` (`flows_ingest: False`), `standard` (`True`), and `distributed` (`True`) assertions intact. Do **not** read raw Go source text from Python.

#### 5. `api/app/routers/flows.py` and `api/tests/test_flows.py` (Verify Only)

*   Verify via the full `32`-file `.py` suite under `api/tests/`. Apply edits only under the bounded regression rule above.

#### 6. `docs/implementation/phase-49/lite-profile-validation.md` (Modify)

*   Record Q1 closure (`flows_ingest: false` enforced by removing the `lite`/`none` mount at `gateway/cmd/gateway/main.go:156` and guarding `main.go:354-363` with `lcfg.enableOTLP()`).
*   State the required `ZENVORA_DEPLOYMENT_PROFILE` ↔ `QUEUE_BACKEND` pairing invariant and note `storage/cmd/writer/main.go:39-43` (`ZENVORA_FLOWS_ENABLED=false` default) as an out-of-scope follow-up.
*   Note that `ingest.NewLiteFlowsHandler` remains defined (unmounted) in `gateway/internal/ingest/flows_handler.go`.

#### 7. `docs/validation/stabilization-closeout-report.md` (Create — Single Count Source)

*   Freeze pre-closeout snapshot (`main` at `8e18c2c`; `175` porcelain entries / `177` `-uall` files) with a separate closeout-delta table.
*   Record exact commands, exit codes, pass/fail/skip/warning counts, and durations for full `api/tests/` (`32` `.py` files), `ruff check`, Go `gateway` + `storage/writer` tests, and `ui` lint/vitest (or cite reused results clearly).
*   Record the `145` untracked `README.md` deterministic audit + sampling summary, any flagged outliers (excluded from `Commit 4`), and copy the `6` cross-subsystem bugs from root `README.md:44` as out-of-scope follow-ups.
*   Include the explicit `7`-report verification freshness matrix (`16`, `17`, `18`, `19a`, `41`, `51`, `54`) with `covered_digest` status.
*   Include the exact 5-bucket commit breakdown (`Commit 1`, `Commit 2`, `Commit 3`, `Commit 4`, `Excluded`):
    *   **Commit 1 — Functional fixes:** `api/app/routers/{flows,topology}.py`, `gateway/cmd/gateway/main.go`, `gateway/internal/ingest/dlq.go`, `gateway/internal/jsoningest/handler.go`, `storage/writer/writer.go`, `storage/postgres/migrations/00027_entity_relationships_provenance.sql`, `scripts/verify-vertical-slice.ps1`, `ui/packages/mfe-hosts/src/HostDetailView.tsx`.
    *   **Commit 2 — Regression and parity tests:** `api/tests/{test_alerts,test_dashboards_u13,test_flows,test_incidents_u9,test_topology,test_workspace_status_u15}.py`, `gateway/cmd/gateway/listeners_test.go`, `gateway/internal/ingest/dlq_test.go`, `gateway/internal/jsoningest/handler_test.go`, `gateway/internal/sink/parity_test.go`, `storage/writer/writer_idemp_test.go`, `ui/packages/shell/src/AppShell.test.tsx`. *(Note: `Commit 1 + Commit 2` form a single compile/revert unit.)*
    *   **Commit 3 — Docs, validation, and planning reconciliation:** `AGENTS.md`, `README.md`, `gateway/internal/ingest/flows_handler.go` (comments only — or kept in Commit 1 if diffed together; assign to **exactly one** bucket when generating the report), `.planning/{STATE,ROADMAP,REQUIREMENTS}.md`, `.planning/phases/54-handoff-envelope-lite-spool-vertical-slice/54-CONTEXT.md`, touched `*-VERIFICATION.md` / `54-UAT.md`, `docs/designs/stabilization-closeout.md`, `docs/implementation/phase-49/lite-profile-validation.md`, `docs/validation/{engineering-stabilization-report,project-status-detailed,real-server-validation-register,stabilization-closeout-report}.md`.
    *   **Commit 4 — Intentional directory `README.md` contracts:** Validated subset of the `145` untracked subdirectory `README.md` files (minus any flagged outliers).
    *   **Excluded (uncommitted):** `test-results/.last-run.json` (plus pre-existing gitignored artifacts such as `agent-buffer*.db*`). Note adding `/test-results/` to `.gitignore` as a follow-up.

#### 8. `docs/validation/engineering-stabilization-report.md` (Modify)

*   Update lines `6, 10, 12, 33, 34, 50, 53, 72, 98, 119`: fix stale `22 tracked files modified`, add missing doc references (`stabilization-closeout-report.md`, `project-status-detailed.md`), remove the inaccurate `.planning/phases/` gitignore claim, replace contradictory test totals (`299 passed, 1 failed`, `296 passed`, `40/40`, `281/281`) with pointers to `stabilization-closeout-report.md`, and mark the `flows_ingest` flag mismatch closed via Q1.

#### 9. `docs/validation/real-server-validation-register.md` (Verify / Light Cross-Ref Only)

*   Preserve all `9` numbered items (`13` rows including `3a–3e`) at `DEFERRED_TO_REAL_SERVER_VALIDATION` with zero approvals or sign-offs added.

#### 10. `.planning/STATE.md` (Modify)

*   Eliminate contradictions across frontmatter (`milestone: v2.3` vs `current_phase: 54`, `progress:`), `Current focus: Phase 19a` (`:28-35`), `Pending Todos` (`:104`), `Session Continuity` (`:112-114`), and `Operator Next Steps` (`:118`).
*   Represent `v2.3` (`Phase 19a`: `7/7` executed, `human_needed`) and `v3.0` (`Phase 54`: stabilization closeout) as parallel tracked states. Set `status` to `stabilization_closeout_complete` **only if** full `api/tests/`, `ruff`, and Go tests all exit `0`; otherwise keep `stabilization_in_progress`.
*   Keep historical v1/v2.1 entries (`HUMMINGBIRD_*`, `pgwire v3 + MD5`) verbatim under a clearly labeled historical subheading.

#### 11. `.planning/ROADMAP.md` (Modify)

*   Line `34` (Phase `19a`): keep `[ ]`, explicitly state `7/7 executed, human_needed`.
*   Line `158` & `224-237` (Phase `54`): keep `[ ]` until human sign-off / real-server gates close; update `225, 231, 235` to record Q1 superseding the Lite `FlowsWriter` clause of `P54-03` (`D-54-02`).
*   Leave Phases `55–57` unchecked.

#### 12. `.planning/REQUIREMENTS.md` (Modify)

*   Update line `49` (`ad2a0f7` → labeled historical baseline or updated to `8e18c2c` matching line `3`).
*   Update line `54` (`P54-03`) to note Q1 superseding the Lite `FlowsWriter` wiring clause (`flows_ingest: false` enforced in `lite`/`none`). Reconcile `P54-01..P54-06` accurately against verified artifacts while keeping deferred gates noted and Phases `55–57` unchecked.

#### 13. Explicit Phase Verification Reports (`7` paths)

Intersect each report's `covered_files` with the dirty/closeout file list, recompute `covered_digest` via `node "C:\Users\abhim\.gemini\antigravity\gsd-core\bin\gsd-tools.cjs" query verification.fingerprint` where YAML frontmatter tracks it, and apply targeted updates:

*   `.planning/phases/16-housekeeping-and-safety/16-VERIFICATION.md` — check `AGENTS.md` intersection; refresh note + digest if changed.
*   `.planning/phases/17-agent-on-linux-packaging/17-VERIFICATION.md` — intersects `HostDetailView.tsx`; flag frontmatter (`status: passed` / `human_approved: true`) vs body (`human_needed`) contradiction honestly without forging approval.
*   `.planning/phases/18-real-systems-early-platform-self-monitoring/18-VERIFICATION.md` — intersects `gateway/cmd/gateway/main.go`; flag frontmatter (`status: passed`) vs body (`human_needed` / `PENDING HUMAN SIGN-OFF`) contradiction honestly.
*   `.planning/phases/19a-scale-gateway-design/19a-VERIFICATION.md` — intersects `listeners_test.go` and `jsoningest/handler{,_test}.go`; append refresh note + recompute digest, keeping `status: human_needed`.
*   `.planning/phases/41-saas-grade-completeness/41-VERIFICATION.md` — record `UNCHANGED_SINCE_VERIFICATION` (already re-verified after `HostDetailView.tsx`; does not list `AppShell.test.tsx`; note `00017` `[HUMAN REVIEW]` remains deferred).
*   `.planning/phases/51-high-frequency-network-telemetry-netflow-ipfix-sflow-collect/51-VERIFICATION.md` — no YAML frontmatter/`covered_files`; append refresh note for post-fix `test_flows.py` and Q1 `lite` gating, keeping `status: DEFERRED_TO_REAL_SERVER_VALIDATION`.
*   `.planning/phases/54-handoff-envelope-lite-spool-vertical-slice/54-VERIFICATION.md` (and `54-UAT.md`) — update contradicting Lite `FlowsWriter` statements (`54-VERIFICATION.md` and `54-UAT.md` items `6, 12`, summary counts, gaps) to reflect Q1 closure, recompute digest, keep `status: human_needed`.

#### 14. Read-Only Classification Inputs (Do Not Modify or Delete)

*   `145` untracked `README.md` files across `12` top-level directories (`ui: 56`, `collectors: 24`, `gateway: 14`, `agent: 12`, `storage: 9`, `proto: 9`, `connectors: 8`, `api: 5`, `ai: 4`, `deploy: 2`, `mapper: 1`, `scripts: 1`): run deterministic checks (UTF-8, size > 0, heading + `Interface`/`Invariants`/`Side Effects` or summary, relative link resolution, secret/IPv4 regex) plus sampling (`2` files per dir with `count >= 5`, `1` otherwise). Route outliers to a separate triage list (excluded from `Commit 4`).
*   `test-results/.last-run.json` (`45` bytes) — excluded uncommitted artifact; do not delete.
*   Pre-existing gitignored files (e.g., `agent-buffer*.db*`) — untouched.

### Verification Plan

Run every command from Windows PowerShell 5.1, checking `$LASTEXITCODE` explicitly after each step:

*   **Full Python API Regression Suite (from repo root):**
    ```powershell
    $env:PYTHONPATH = ".;api"; api\.venv\Scripts\python.exe -m pytest api\tests -q --tb=short -o faulthandler_timeout=30; Write-Host "API_EXIT=$LASTEXITCODE"
    ```
*   **Python Linting:**
    ```powershell
    api\.venv\Scripts\ruff.exe check api connectors ai; Write-Host "RUFF_EXIT=$LASTEXITCODE"
    ```
*   **Go Gateway Compilation & Parity Tests:**
    ```powershell
    Push-Location gateway; go vet ./...; Write-Host "GW_VET=$LASTEXITCODE"; go test -v -count=1 ./cmd/gateway/...; Write-Host "GW_CMD=$LASTEXITCODE"; go test -count=1 ./...; Write-Host "GW_ALL=$LASTEXITCODE"; Pop-Location
    ```
*   **Storage Writer Tests (inside `storage/go.mod`):**
    ```powershell
    Push-Location storage; go test -short -count=1 ./writer/...; Write-Host "STORAGE_WRITER=$LASTEXITCODE"; Pop-Location
    ```
*   **UI Verification (or explicitly cite reused `41-VERIFICATION.md` result):**
    ```powershell
    npm --prefix ui run lint; Write-Host "UI_LINT=$LASTEXITCODE"
    ```
*   **API Profile Capabilities Check:**
    ```powershell
    $env:PYTHONPATH = ".;api"; api\.venv\Scripts\python.exe -m pytest api\tests\test_workspace_status_u15.py -q; Write-Host "CAP_EXIT=$LASTEXITCODE"
    ```
*   **Differential Working-Tree Count & Untracked `README.md` Audit:**
    ```powershell
    Write-Host "PORCELAIN_UALL=$((git status --porcelain -uall | Measure-Object).Count)"
    $readmes = git ls-files --others --exclude-standard | Where-Object { $_ -match '(^|/)README\.md$' }
    Write-Host "UNTRACKED_README=$($readmes.Count)"
    ```
*   **Stale-Phrase & Deferred Gate Audit:**
    ```powershell
    Select-String -Path .planning\STATE.md,.planning\ROADMAP.md,.planning\REQUIREMENTS.md,docs\validation\engineering-stabilization-report.md -Pattern '22 tracked|296 passed|299 passed|flag mismatch|flag discrepancy|\.planning/phases/' -CaseSensitive:$false
    ```
*   **Explicitly Skipped / `NOT RUN` (Windows workstation):** `go test -race`, `buf lint` / `buf breaking` / `buf generate`, `helm lint` / `helm template`, Linux `musl`/ARM64 packaging, Windows WiX MSI, live vendor sandboxes, multi-node cluster install/soak.

--------------------------------------------------------------------------------

## EGM Review Changelog

*   **Date:** 2026-12-22 (Goldfish Review Resolution + `/gsd-discuss-phase 54`)
*   **Changed decisions:**
    *   Confirmed Q1 (Option 2): disable unspooled Lite `POST /v1/flows` in `gateway/cmd/gateway/main.go:156` and supersede the Lite `FlowsWriter` clause of `P54-03` / `D-54-02` across all `5` contradicting records (`REQUIREMENTS.md:54`, `ROADMAP.md:225,231,235`, `54-VERIFICATION.md`, `54-UAT.md`, `README.md:11`).
    *   Confirmed Q2–Q5 policies and kept `.gitignore` untouched (recording `/test-results/` as a follow-up in `stabilization-closeout-report.md`).
*   **Resolved gaps (Issues `3–15`):**
    *   Fixed `api/tests/` count (`96` → `32` `.py` files) and live dirty-tree counts (`174` → `175` porcelain / `177` `-uall`).
    *   Fixed `PYTHONPATH` command to run from repo root; added explicit `$LASTEXITCODE` checks, `storage/writer`, `ui` lint, and literal `Select-String` stale-phrase audit.
    *   Shrunk Go production edit to `gateway/cmd/gateway/main.go` only (dropped redundant `flowsIngestEnabled`, fixed `specs[0]` listener leak with `lcfg.enableOTLP()`, dropped Go source-text grep from Python tests).
    *   Narrowed Goal 2 / CUJ 2 honestly around `ZENVORA_DEPLOYMENT_PROFILE` ↔ `QUEUE_BACKEND` pairing and logged `ZENVORA_FLOWS_ENABLED=false` default.
    *   Added `## Risks & Mitigations`, context glossary, `W2` before `W1`, single-source counts in `stabilization-closeout-report.md`, `Commit 1 + Commit 2` revert-unit note, deterministic `145` `README.md` checks + `README.md:44` `6` follow-ups, explicit `7`-report `covered_digest` recomputation + `17`/`18` contradiction flags + `41-VERIFICATION.md` `UNCHANGED_SINCE_VERIFICATION`, repo-relative links, and `## Additional Resources`.
*   **Open deferred items:**
    *   Issue `16` (`DECLINE`): keep legacy `Hummingbird` / `pgwire v3 + MD5` historical v1/v2 records verbatim under a labeled historical subheading.
    *   `storage/cmd/writer/main.go:39-43` (`ZENVORA_FLOWS_ENABLED=false` default) for `standard`/`distributed`.
    *   Adding root `/test-results/` to `.gitignore`.
    *   All `[HUMAN REVIEW]` and real-server validation items in `docs/validation/real-server-validation-register.md`.

--------------------------------------------------------------------------------

*Drafted and revised with EGM*
