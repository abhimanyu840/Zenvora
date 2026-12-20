---
phase: 19a-scale-gateway-design
plan: "01"
status: complete
subsystem: gateway-and-helm
tags: [gateway, profiles, valkey, resp2, helm, probes]
requires: []
provides:
  - 6-profile GatewayProfile enum (all, agent, otlp, promwrite, json, live) plus deprecated ingest alias
  - Zero-dep RESP2 Valkey Pub/Sub live sample relay with 64 KiB frame cap and TapSink fallback
  - Helm splitProfiles=true (standard/openshift) vs single all (lite), profile-scoped selectors, and :8081 probes
affects:
  - gateway/cmd/gateway
  - gateway/internal/live
  - deploy/helm/zenvora
  - scripts/verify-helm-smoke.sh
files_modified:
  - gateway/cmd/gateway/listeners.go
  - gateway/cmd/gateway/listeners_test.go
  - gateway/cmd/gateway/main.go
  - gateway/internal/live/valkey.go
  - gateway/internal/live/valkey_test.go
  - deploy/helm/zenvora/values.yaml
  - deploy/helm/zenvora/values-lite.yaml
  - deploy/helm/zenvora/values-openshift.yaml
  - deploy/helm/zenvora/templates/gateway.yaml
  - deploy/helm/zenvora/templates/api.yaml
  - scripts/verify-helm-smoke.sh
commits: []
plan_head_before: ad2a0f71b74470ecef59950d228b67ee1bd5d10f
plan_head_after: ad2a0f71b74470ecef59950d228b67ee1bd5d10f
verification:
  go_test_gateway_and_live: "PASS (ok gateway/cmd/gateway 0.185s; ok gateway/internal/live 1.040s; go test -count=1)"
  go_vet_gateway_and_live: "PASS (exit 0)"
  go_build_gateway: "PASS (exit 0; emitted gateway/gateway.exe removed)"
  go_race: "SKIPPED (local Windows host lacks 64-bit MinGW gcc; runs in Linux CI)"
  bash_syntax_verify_helm_smoke: "PASS (BASH_SYNTAX_EXIT=0)"
  helm_profile_selector_count: "PASS (PROFILE_SELECTOR_COUNT=8 in deploy/helm/zenvora/templates/gateway.yaml)"
  helm_values_yaml_syntax: "PASS (YAML_EXIT=0 for values.yaml, values-lite.yaml, values-openshift.yaml)"
  helm_template_block_balance: "PASS (gateway.yaml opens=22 ends=22; api.yaml opens=8 ends=8)"
  helm_lint_and_template: "BLOCKED/PENDING_CI (HELM_LINT_EXIT=125: helm CLI absent locally; podman machine and docker pipe not running)"
deviations:
  - "Commits held (commits: []): HEAD is on protected branch main (baseline ad2a0f7) without git.allow_default_branch_commits:true, and gateway/cmd/gateway/main.go already contained 317 lines of pre-existing uncommitted v2.2/rebrand changes (listeners.go, listeners_test.go, deploy/helm/zenvora/, scripts/verify-helm-smoke.sh were already untracked)."
  - "Helm lint/template runtime check could not execute locally (no helm CLI; podman-machine-default stopped); validated values YAML via PyYAML and template block balance via Python regex instead, and marked full helm lint/template as pending Linux CI / started podman machine."
  - "Added buildHTTPListenerSpecs helper in listeners.go so ProfileAll/ProfileIngest with partial per-profile listen overrides (including overrides equal to otlpHTTPAddr) group routes by resolved address without port collision."
  - "Called cancel() before valkeySub.Wait() during explicit shutdown instead of defer valkeySub.Wait() to prevent LIFO shutdown deadlock."
human_review_items:
  - "Task 2 / T-19a-02 [HUMAN REVIEW]: Cross-tenant Valkey Pub/Sub channel and payload tenant_id isolation in gateway/internal/live/valkey.go (zenvora:live:samples:<tenant_id>, isValidTenantChannelID wildcard/delimiter rejection, decodeAndVerifyRelayMessage channel-suffix == JSON tenant_id equality check, 64 KiB RESP2 line/bulk frame cap, and non-log handling of ZENVORA_VALKEY_PASSWORD)."
metrics:
  tasks_completed: 3
  tasks_total: 3
  completed_date: "2026-12-20"
---

# Phase 19a Plan 01: Gateway Split, Valkey Relay & Helm Profiles Summary

**Expanded gateway to 6 isolated listener profiles (`all`, `agent`, `otlp`, `promwrite`, `json`, `live`) plus deprecated `ingest` alias, added a zero-dependency stdlib RESP2 Valkey Pub/Sub live sample relay with `TapSink` fallback, and updated Helm manifests for `splitProfiles=true` (`standard`/`openshift`) and `:8081` health/readiness probes.**

## Tasks Completed

1. **Task 1 (tracer) — 6-profile gateway split, deprecated `ingest` alias, minimal init, and per-profile `/readyz`**
   - Updated `gateway/cmd/gateway/listeners.go`:
     - Added `ProfileOTLP`, `ProfilePromWrite`, `ProfileJSON`, and `isDeprecatedAlias(p)`.
     - Extended `parseGatewayProfile` error message to list `all, agent, otlp, promwrite, json, live, ingest`.
     - Added `promwriteHTTPAddr` / `jsonHTTPAddr` overrides (`ZENVORA_PROMWRITE_HTTP_LISTEN`, `ZENVORA_JSON_HTTP_LISTEN`) with `resolvedPromWriteHTTPAddr()`, `resolvedJSONHTTPAddr()`, and `resolvedLiveHTTPAddr()` falling back to `otlpHTTPAddr`.
     - Replaced `enableIngest()` with granular predicates `enableAgent()`, `enableOTLP()`, `enablePromWrite()`, `enableJSON()`, `enableLive()`, `enableAnySink()`, `enableAnyPostgres()`.
     - Added `buildOTLPHTTPMuxWithObs`, `buildPromWriteHTTPMuxWithObs`, `buildJSONHTTPMuxWithObs` (preserving `buildIngestHTTPMux*`, `buildLiveHTTPMux*`, `buildCombinedHTTPMux*`).
     - Added `buildHTTPListenerSpecs` to group routes by resolved address when partial overrides are used on `ProfileAll`/`ProfileIngest`.
   - Updated `gateway/cmd/gateway/main.go`:
     - Logs `DEPRECATION: ZENVORA_GATEWAY_PROFILE=ingest is deprecated; use otlp, promwrite, or json`.
     - Skips `pgPool` on `ProfileAgent`; initializes `profileResolver` only when `lcfg.enableJSON() && pgPool != nil`; skips `sink.NewSink` on `ProfileLive` (reporting `queue_backend: "none"` unless Valkey relay is active).
     - Kept `gateway/cmd/gateway/metrics.go` untouched (owned by Plan 19a-02).
   - Extended `gateway/cmd/gateway/listeners_test.go` covering all profiles, deprecated alias, error message, predicates, fallbacks/overrides, dedicated mux isolation, and collision-free `buildHTTPListenerSpecs`.

2. **Task 2 (TDD) — `[HUMAN REVIEW]` Zero-dep RESP2 Valkey Pub/Sub live sample relay with `TapSink` fallback**
   - Created `gateway/internal/live/valkey_test.go` first (verified RED compile failure: `RED_EXIT=1`) with an in-process mock TCP RESP2 broker covering all 5 required behaviors.
   - Created `gateway/internal/live/valkey.go` (stdlib only, zero `gateway/go.mod` changes, `hub.go` untouched):
     - `ValkeyChannelPrefix = "zenvora:live:samples:"`, `ValkeyChannelPattern = "zenvora:live:samples:*"`, `MaxValkeyFrameBytes = 64 << 10`, `defaultValkeyQueueSize = 4096`, reconnect backoff `250ms`–`5s`.
     - `relaySampleMessage` carries `tenant_id` on the internal relay wire without changing `SampleEvent`'s `json:"-"` SSE tag.
     - `ResolveValkeyAddrFromEnv()` supports `ZENVORA_VALKEY_ADDR` and `ZENVORA_VALKEY_URL` (`redis://` / `valkey://`, default port `6379`).
     - `readBoundedLine` and `readBoundedRESP2Value` enforce the `64 KiB` cap on lines and bulk strings plus nesting/array-length bounds.
     - `ValkeyPublisher` drops non-blockingly when the `4096`-item queue is full or payloads exceed `64 KiB` / carry invalid `tenant_id`.
     - `ValkeySubscriber` validates `pmessage` prefix, non-empty `tenant_id`, and channel-suffix equality with JSON `tenant_id`, tracks `Connected()` / `Dropped()`, and reconnects with bounded backoff.
     - `PingValkey` and `RelayTapSink` / `NewRelayTapSink` implemented.
   - Wired `ValkeyPublisher` / `RelayTapSink` (ingest/agent profiles) and `ValkeySubscriber` (`ProfileLive`, building minimal `ingestv1.Envelope` and calling `liveHub.PublishEnvelope`, plus `valkeySub.Connected()` in `readyFn`) in `gateway/cmd/gateway/main.go`, falling back to `live.NewTapSink(s, liveHub)` when `profile == ProfileAll` or Valkey addr is unset.

3. **Task 3 — Helm `splitProfiles=true` (`standard`/`openshift`) vs single `all` (`lite`), `:8081` probes, and split-aware `verify-helm-smoke.sh`**
   - Updated `deploy/helm/zenvora/values.yaml` (`splitProfiles: true`, `otlpTlsEnabled: false`, `liveInternalKeySecret: ""`, `profiles.{agent,otlp,promwrite,json,live}`).
   - Updated `deploy/helm/zenvora/values-lite.yaml` (`splitProfiles: false`).
   - Updated `deploy/helm/zenvora/values-openshift.yaml` (`splitProfiles: true`).
   - Updated `deploy/helm/zenvora/templates/gateway.yaml`:
     - Both combined and split modes expose `containerPort: 8081` (`name: health`), `ZENVORA_HEALTH_LISTEN: ":8081"`, `livenessProbe` on `/healthz:health`, `readinessProbe` on `/readyz:health`, and Service `health` port.
     - Split mode renders `Deployment`, `Service`, optional `autoscaling/v2` `HPA`, and optional `policy/v1` `PDB` for each enabled profile with `app.kubernetes.io/profile: <profile>` on Deployment metadata, `matchLabels`, pod template labels, and Service `selector` (8 occurrences total).
     - Mounts `tls-certs` only for `agent` (or when `otlpTlsEnabled=true`); injects `ZENVORA_VALKEY_ADDR` when `.Values.valkey.enabled`; injects `ZENVORA_LIVE_INTERNAL_KEY` from `secretKeyRef` on `live` (and combined `all`) when `liveInternalKeySecret` is set.
   - Updated `deploy/helm/zenvora/templates/api.yaml` with `ZENVORA_GATEWAY_LIVE_URL` (`<fullname>-gateway-live:4318` when `splitProfiles`, else `<fullname>-gateway:4318`) and matching `ZENVORA_LIVE_INTERNAL_KEY` `secretKeyRef`.
   - Updated `scripts/verify-helm-smoke.sh` to assert `app.kubernetes.io/profile:` in rendered standard manifests and to discover/port-forward/probe all split gateway Services on `:8081` (falling back to `${RELEASE_NAME}-gateway` for `lite`).

## Untouched Boundary Files Verified

- `gateway/go.mod`: unchanged relative to baseline dirty state (`14` pre-existing diff lines; zero new deps added).
- `gateway/internal/live/hub.go`: unchanged relative to baseline dirty state (`8` pre-existing diff lines; owned by Plan 19a-03).
- `deploy/compose/compose.yml`: unchanged relative to baseline dirty state (`8` pre-existing diff lines; remains single `all` mode).
- `gateway/cmd/gateway/metrics.go`: untouched (owned by Plan 19a-02).

## Verification Output Summary

- `Push-Location gateway; go test -v ./cmd/gateway/... ./internal/live/...; go vet ./cmd/gateway/... ./internal/live/...; Pop-Location` → **PASS** (exit 0).
- `Push-Location gateway; go test -count=1 ./cmd/gateway/... ./internal/live/...; go build ./cmd/gateway/...; Pop-Location` → **PASS** (`ok gateway/cmd/gateway 0.185s`, `ok gateway/internal/live 1.040s`, `GO_BUILD_TEST_EXIT=0`; removed emitted `gateway/gateway.exe`).
- `bash -n scripts/verify-helm-smoke.sh` → **PASS** (`BASH_SYNTAX_EXIT=0`).
- `Select-String -Path deploy\helm\zenvora\templates\gateway.yaml -Pattern "app\.kubernetes\.io/profile"` → **PASS** (`PROFILE_SELECTOR_COUNT=8`).
- `bash scripts/verify-helm-smoke.sh --mode lint` → **BLOCKED/PENDING_CI** (`HELM_LINT_EXIT=125`: `helm` CLI absent locally; `podman` and `docker` cannot reach `podman-machine-default`).
- PyYAML `yaml.safe_load` on `deploy/helm/zenvora/values*.yaml` → **PASS** (`YAML_EXIT=0`).
- Template block balance (`if`/`range`/`with` vs `end`) → **PASS** (`gateway.yaml: 22/22`, `api.yaml: 8/8`).

## Deviations from Plan

1. **Commits held on `main`:** `git rev-parse --abbrev-ref HEAD` returned `main`, `.planning/config.json` does not set `git.allow_default_branch_commits: true`, and `gateway/cmd/gateway/main.go` had pre-existing uncommitted v2.2/rebrand changes. Working tree edits are left cleanly on disk for review/commit on a phase branch.
2. **Helm lint/template blocked locally:** Both `podman` and `docker` failed to connect to the stopped `podman-machine-default` daemon (`HELM_LINT_EXIT=125`). Do not mark Helm rendering verified until run in Linux CI or after starting Podman machine.
3. **Partial-override route grouping (`buildHTTPListenerSpecs`):** Added to `listeners.go` so `ProfileAll` or `ProfileIngest` with partial listen overrides never double-binds `:4318`.
4. **Graceful subscriber shutdown ordering:** `main.go` calls `cancel()` explicitly before `valkeySub.Wait()` (rather than `defer valkeySub.Wait()`, which would run before `defer cancel()` in LIFO order).

## Human Review Items

- **`gateway/internal/live/valkey.go` (`T-19a-02` `[HUMAN REVIEW]`):** Review cross-tenant Valkey Pub/Sub channel scoping (`zenvora:live:samples:<tenant_id>`), `isValidTenantChannelID` character filtering, `decodeAndVerifyRelayMessage` channel-suffix == JSON `tenant_id` equality check, `64 KiB` RESP2 line/bulk string caps, and secret-free logging around `ZENVORA_VALKEY_PASSWORD`.

## Known Stubs

None.

## Self-Check: PASSED (with documented local Helm daemon skip)

- All 11 planned files exist on disk (`listeners.go`, `listeners_test.go`, `main.go`, `valkey.go`, `valkey_test.go`, `values.yaml`, `values-lite.yaml`, `values-openshift.yaml`, `templates/gateway.yaml`, `templates/api.yaml`, `scripts/verify-helm-smoke.sh`).
- `STATE.md` and `ROADMAP.md` were not modified.
- Zero new Go/npm/pip dependencies added.
