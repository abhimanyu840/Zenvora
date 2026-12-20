---
phase: 19a-scale-gateway-design
plan: "01"
type: execute
wave: 1
depends_on: []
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
autonomous: false
requirements:
  - GW-01

estimate:
  tokens: 68000
  raw_tokens: 48000
  tasks: 3
  confidence: med

must_haves:
  truths:
    - "ZENVORA_GATEWAY_PROFILE accepts all, agent, otlp, promwrite, json, live, and deprecated alias ingest (logs startup deprecation warning and enables otlp+promwrite+json)"
    - "Per-profile listen overrides (ZENVORA_PROMWRITE_HTTP_LISTEN, ZENVORA_JSON_HTTP_LISTEN, ZENVORA_LIVE_HTTP_LISTEN) fall back to ZENVORA_OTLP_HTTP_LISTEN (:4318) inside dedicated pods"
    - "Each profile initializes only its required dependencies (live skips Kafka/ClickHouse sink init; agent skips pgPool; otlp/promwrite skip TLS cert load unless ZENVORA_OTLP_TLS_ENABLED=true and skip profileResolver) and scopes /readyz accordingly"
    - "Zero-dep stdlib RESP2 Valkey Pub/Sub relay bridges live samples across split pods on zenvora:live:samples:<tenant_id> with 64 KiB frame cap, tenant match check, non-blocking publish queue, and automatic in-process TapSink fallback when profile==all or Valkey is unset"
    - "Helm gateway.splitProfiles=true (standard/openshift) renders separate Deployment+Service (and optional HPA/PDB) per profile with profile-scoped selector label app.kubernetes.io/profile: <profile> on Deployment matchLabels, pod template labels, and Service selector, containerPort 8081, ZENVORA_HEALTH_LISTEN=':8081', livenessProbe /healthz:health, and readinessProbe /readyz:health; values-lite.yaml keeps single all mode; deploy/compose/compose.yml stays untouched"
  artifacts:
    - path: "gateway/cmd/gateway/listeners.go"
      provides: "6-profile GatewayProfile enum, deprecated ingest alias, per-profile listen overrides, and isolated HTTP mux builders"
      contains: "ProfilePromWrite"
    - path: "gateway/internal/live/valkey.go"
      provides: "Zero-dep RESP2 Valkey Pub/Sub publisher/subscriber relay with 64 KiB frame cap and tenant channel verification"
      contains: "zenvora:live:samples:"
    - path: "gateway/internal/live/valkey_test.go"
      provides: "Mock TCP RESP2 server tests covering PUBLISH, PSUBSCRIBE, 64 KiB cap, tenant mismatch drop, and reconnect"
      contains: "TestValkeyRelay"
    - path: "deploy/helm/zenvora/templates/gateway.yaml"
      provides: "Split-profile vs combined gateway Deployments, Services, optional HPA/PDB, and :8081 probes"
      contains: "splitProfiles"
  key_links:
    - from: "gateway/cmd/gateway/main.go"
      to: "gateway/cmd/gateway/listeners.go"
      via: "parseGatewayProfile and granular enableAgent/enableOTLP/enablePromWrite/enableJSON/enableLive predicates"
    - from: "gateway/cmd/gateway/main.go"
      to: "gateway/internal/live/valkey.go"
      via: "Valkey Pub/Sub relay wired when ZENVORA_VALKEY_ADDR or ZENVORA_VALKEY_URL is set and profile != all, falling back to live.TapSink"
    - from: "deploy/helm/zenvora/templates/api.yaml"
      to: "deploy/helm/zenvora/templates/gateway.yaml"
      via: "ZENVORA_GATEWAY_LIVE_URL targeting <fullname>-gateway-live:4318 when gateway.splitProfiles is true"
---

<objective>
Split the gateway listener and Helm deployment surface across 6 profiles (`all`, `agent`, `otlp`, `promwrite`, `json`, `live`) plus deprecated `ingest` alias, add zero-dep RESP2 Valkey Pub/Sub cross-pod live relay with in-process `TapSink` fallback, enforce minimal per-profile dependency initialization and `/readyz` scoping, and update Helm `gateway.yaml` / `values*.yaml` / `api.yaml` for `splitProfiles=true` and `:8081` health probes (`GW-01`).

Purpose: Isolate high-volume `promwrite` and CPU-bound `json` CEL workloads from native agent mTLS (`agent`), `otlp`, and SSE (`live`) pods without adding any new external dependency or infrastructure component.
Output: Updated `listeners.go`, `main.go`, `listeners_test.go`, new `gateway/internal/live/valkey.go` + `valkey_test.go`, and updated Helm chart manifests.
</objective>

<execution_context>
@~/.gemini/antigravity/gsd-core/workflows/execute-plan.md
@~/.gemini/antigravity/gsd-core/templates/summary.md
</execution_context>

<context>
@.planning/ROADMAP.md
@.planning/STATE.md
@.planning/phases/19a-scale-gateway-design/19a-CONTEXT.md
@.planning/phases/19a-scale-gateway-design/19a-RESEARCH.md
@.planning/phases/19a-scale-gateway-design/19a-PATTERNS.md

@gateway/cmd/gateway/listeners.go
@gateway/cmd/gateway/main.go
@gateway/internal/live/hub.go
@deploy/helm/zenvora/values.yaml
@deploy/helm/zenvora/values-lite.yaml
@deploy/helm/zenvora/values-openshift.yaml
@deploy/helm/zenvora/templates/gateway.yaml
@deploy/helm/zenvora/templates/api.yaml
</context>

<tasks>

<task type="tracer">
  <name>Task 1: Expand gateway to 6 profiles, deprecated ingest alias, minimal init, and per-profile /readyz</name>
  <files>gateway/cmd/gateway/listeners.go, gateway/cmd/gateway/main.go, gateway/cmd/gateway/listeners_test.go</files>
  <read_first>
    - gateway/cmd/gateway/listeners.go
    - gateway/cmd/gateway/main.go
    - gateway/cmd/gateway/listeners_test.go
    - .planning/phases/19a-scale-gateway-design/19a-CONTEXT.md (decisions D-01, D-02, D-06, D-07)
  </read_first>
  <action>
Implement the 6-profile listener split and minimal dependency initialization in `gateway/cmd/gateway/` (baseline commit `ad2a0f7`, zero new external packages):
1. In `gateway/cmd/gateway/listeners.go` (per D-01, D-02, D-06):
   - Add constants `ProfileOTLP GatewayProfile = "otlp"`, `ProfilePromWrite GatewayProfile = "promwrite"`, and `ProfileJSON GatewayProfile = "json"` alongside `ProfileAll`, `ProfileAgent`, `ProfileIngest`, and `ProfileLive`.
   - Keep `ProfileIngest = "ingest"` as a deprecated legacy alias in `parseGatewayProfile` (update the error message to list `all, agent, otlp, promwrite, json, live, ingest`). Add a helper `isDeprecatedAlias(p GatewayProfile) bool` returning `true` for `ProfileIngest` so `main.go` logs a startup deprecation warning when `ZENVORA_GATEWAY_PROFILE=ingest`.
   - Extend `listenerConfig` with `promwriteHTTPAddr` and `jsonHTTPAddr` populated from optional `ZENVORA_PROMWRITE_HTTP_LISTEN` and `ZENVORA_JSON_HTTP_LISTEN` (plus existing `ZENVORA_LIVE_HTTP_LISTEN`). Default each resolved helper (`resolvedPromWriteHTTPAddr`, `resolvedJSONHTTPAddr`, `resolvedLiveHTTPAddr`) to `otlpHTTPAddr` (`:4318`) when empty.
   - Replace `enableIngest()` with granular predicates: `enableAgent()` (`all|agent`), `enableOTLP()` (`all|ingest|otlp`), `enablePromWrite()` (`all|ingest|promwrite`), `enableJSON()` (`all|ingest|json`), `enableLive()` (`all|live`), and `enableAnySink()` (`enableAgent() || enableOTLP() || enablePromWrite() || enableJSON()`). Update `useCombinedHTTP()` so combined HTTP runs only when `profile == ProfileAll && promwriteHTTPAddr == "" && jsonHTTPAddr == "" && liveHTTPAddr == ""`.
   - Add dedicated mux builders `buildOTLPHTTPMuxWithObs`, `buildPromWriteHTTPMuxWithObs`, and `buildJSONHTTPMuxWithObs` (registering only that profile's routes plus `registerObservability`), while preserving `buildIngestHTTPMux` / `buildIngestHTTPMuxWithObs` for `ProfileIngest` compatibility.
2. In `gateway/cmd/gateway/main.go` (per D-02, D-06, D-07):
   - Log a clear warning when `profile == ProfileIngest`: `DEPRECATION: ZENVORA_GATEWAY_PROFILE=ingest is deprecated; use otlp, promwrite, or json`.
   - Strictly scope dependency initialization:
     - TLS cert loading stays gated on `lcfg.enableAgent() || lcfg.otlpTLSEnabled` (skip for `otlp`/`promwrite`/`json`/`live` when `ZENVORA_OTLP_TLS_ENABLED=false`).
     - Open Postgres `pgPool` and `tokenVerifier` only when `pgAppDSN != "" && (lcfg.enableOTLP() || lcfg.enablePromWrite() || lcfg.enableJSON() || lcfg.enableLive())` (`ProfileAgent` uses mTLS SPIFFE SAN only and skips `pgPool`).
     - Initialize `profileResolver` only when `lcfg.enableJSON() && pgPool != nil`.
     - Initialize telemetry `sink.NewSink` only when `lcfg.enableAnySink()` (`ProfileLive` skips Kafka/ClickHouse sink init completely).
   - Scope `readyFn` strictly to dependencies initialized for the active profile: check `s != nil` only when `lcfg.enableAnySink()`; check `pgPool.Ping` only when `pgPool != nil`; report `queueBackend` as `"none"` when `ProfileLive` skips the sink. (Wire Valkey readiness check in Task 2.)
   - Start only the listeners enabled by the profile (`agent` mTLS gRPC, `otlp` gRPC+HTTP, `promwrite` HTTP, `json` HTTP, `live` SSE HTTP, legacy `ingest` combined HTTP, or `all` combined/split HTTP). Note: when `profile == ProfileAll` with explicit per-profile listen overrides set, mount each overridden listener on its dedicated address without port collision.
   - Leave `metrics.go` untouched in this plan (Plan 19a-02 owns `metrics.go`).
3. Extend `gateway/cmd/gateway/listeners_test.go` to cover all 6 profiles, the deprecated `ingest` alias, invalid profile rejection, per-profile listen address fallback vs override, mux route isolation (e.g., `promwrite` mux returns 404 for `/v1/metrics` and `/api/v1/ingest/json`), and `live` mux returning 404 for ingest routes.
  </action>
  <acceptance_criteria>
    - `parseGatewayProfile` accepts `all`, `agent`, `otlp`, `promwrite`, `json`, `live`, `ingest`, and `""` (defaulting to `all`), and rejects unknown values with an explicit error.
    - `ProfileLive` skips `sink.NewSink`; `ProfileAgent` skips `pgPool` and `profileResolver`; `ProfileOTLP` and `ProfilePromWrite` skip `profileResolver` and TLS cert load when `ZENVORA_OTLP_TLS_ENABLED=false`.
    - `buildPromWriteHTTPMuxWithObs`, `buildJSONHTTPMuxWithObs`, and `buildOTLPHTTPMuxWithObs` mount only their own ingest routes plus `/healthz`, `/readyz`, `/metrics`.
    - `gateway/cmd/gateway/listeners_test.go` passes all existing and new profile tests.
  </acceptance_criteria>
  <verify>
    <automated>Push-Location gateway; go test -v ./cmd/gateway/...; $rc = $LASTEXITCODE; Pop-Location; if ($rc -ne 0) { exit $rc }</automated>
    <fails_when>Non-zero exit code, any FAIL in `Test*Profile*` / `Test*Mux*` / `Test*Observability*`, or `go test` compilation error.</fails_when>
  </verify>
  <done>All 6 gateway profiles plus deprecated `ingest` alias parse, isolate routes, minimally initialize dependencies, scope `/readyz`, and pass `go test -v ./cmd/gateway/...`.</done>
</task>

<task type="auto" tdd="true">
  <name>Task 2: [HUMAN REVIEW] Zero-dep RESP2 Valkey Pub/Sub live sample relay with TapSink fallback</name>
  <files>gateway/internal/live/valkey.go, gateway/internal/live/valkey_test.go, gateway/cmd/gateway/main.go</files>
  <read_first>
    - gateway/internal/live/hub.go (lines 1-60, 230-251 for SampleEvent and TapSink)
    - gateway/cmd/gateway/main.go
    - api/app/main.py (lines 150-165, raw RESP2 PING convention)
    - api/app/config.py (lines 18-35, ZENVORA_VALKEY_URL / HOST / PORT convention)
    - .planning/phases/19a-scale-gateway-design/19a-CONTEXT.md (decision D-05)
  </read_first>
  <behavior>
    - TestValkeyRelay_PublishAndSubscribeRoundTrip: publishes a sample via `ValkeyPublisher` over mock RESP2 TCP server and receives it on `ValkeySubscriber` forwarding into `live.Hub` with matching `tenant_id` and unchanged SSE JSON shape (no `tenant_id` field leaked in SSE output).
    - TestValkeyRelay_RejectsTenantMismatchAndEmptyTenant: drops any `pmessage` whose channel suffix differs from JSON `tenant_id` or whose `tenant_id` is empty.
    - TestValkeyRelay_Enforces64KiBFrameCap: rejects publish frames exceeding `64 KiB` and caps subscriber RESP2 line/bulk reads to `64 KiB` without OOM or panic.
    - TestValkeyRelay_NonBlockingOnStallAndReconnect: full publish queue drops new events without blocking ingest, increments drop counter, and reconnects with bounded backoff (`250ms` -> `5s`) after server disconnect.
    - TestValkeyRelay_OptionalAuthAndURLParse: supports `ZENVORA_VALKEY_ADDR`, `ZENVORA_VALKEY_URL` (`redis://host:port`), optional `AUTH` password from `ZENVORA_VALKEY_PASSWORD`, and returns empty addr when unset so caller falls back to `live.TapSink`.
  </behavior>
  <action>
Implement a zero-dependency stdlib RESP2 Valkey Pub/Sub relay in `gateway/internal/live/valkey.go` (per D-05, no changes to `gateway/go.mod`):
1. Define constants: `ValkeyChannelPrefix = "zenvora:live:samples:"`, `ValkeyChannelPattern = "zenvora:live:samples:*"`, `MaxValkeyFrameBytes = 64 << 10` (`64 KiB`), `defaultValkeyQueueSize = 4096`, `minReconnectBackoff = 250 * time.Millisecond`, `maxReconnectBackoff = 5 * time.Second`.
2. Define a dedicated wire struct `relaySampleMessage` carrying `TenantID string` (`json:"tenant_id"`), `Timestamp`, `Value`, `HostID`, `MetricName`, and `Unit` (do NOT change `SampleEvent.TenantID`'s `json:"-"` tag in `hub.go` so UI SSE payloads stay identical).
3. Implement `ResolveValkeyAddrFromEnv()` checking `ZENVORA_VALKEY_ADDR`, then parsing `ZENVORA_VALKEY_URL` (`redis://` / `valkey://` scheme -> `host:port`, default port `6379`), returning `""` if unset. Also read optional `ZENVORA_VALKEY_PASSWORD` (never log the password).
4. Implement `ValkeyPublisher` (bounded non-blocking buffered channel of `4096` messages, background worker goroutine, `AUTH` if configured, RESP2 `PUBLISH <prefix><tenant_id> <json>`, drops when queue full and tracks `Dropped()` atomic counter so a Valkey outage never stalls ingest, rejects empty `tenant_id` or JSON > `64 KiB`, `Close()` drains/stops cleanly).
5. Implement `ValkeySubscriber` (`PING` health probe helper `PingValkey`, `PSUBSCRIBE zenvora:live:samples:*`, bounded RESP2 reader refusing lines or bulk strings > `64 KiB`, validates `pmessage` channel starts with `ValkeyChannelPrefix` and JSON `tenant_id` matches the channel suffix and is non-empty, dispatches via callback `func(SampleEvent)`, exposes `Connected() bool`, reconnects with exponential backoff `250ms` -> `5s`).
6. Implement `RelayTapSink` in `gateway/internal/live/valkey.go` (do not modify `hub.go` in this plan so Plan 19a-03 has zero conflict) wrapping `sink.Sink` and forwarding sample events to `ValkeyPublisher` when Valkey is enabled and `profile != ProfileAll`.
7. Wire in `gateway/cmd/gateway/main.go`:
   - When `profile == ProfileAll` OR `ResolveValkeyAddrFromEnv() == ""`: keep existing in-process `live.NewTapSink(s, liveHub)` fallback (`D-05`).
   - When `profile != ProfileAll` AND Valkey addr is configured:
     - On ingest/agent profiles (`lcfg.enableAnySink()`): start `ValkeyPublisher` and wrap `s` with the publisher tap sink (defer `pub.Close()`).
     - On `ProfileLive`: start `ValkeySubscriber` constructing a minimal single-sample `ingestv1.Envelope` (tenant_id, host_id, metric_name, unit, timestamp, value) from each validated `relaySampleMessage` and calling `liveHub.PublishEnvelope(env)` (since `gateway/internal/live/hub.go:85` exposes only `PublishEnvelope(*ingestv1.Envelope)` and no `PublishSample` method — keeping `hub.go` untouched in Wave 1 so Plan 19a-03 owns `hub.go` exclusively). Include `valkeySub.Connected()` in `ProfileLive`'s `readyFn`.
8. Write `gateway/internal/live/valkey_test.go` using an in-process mock TCP `net.Listen("tcp", "127.0.0.1:0")` RESP2 server covering all `<behavior>` cases cleanly without external services.
  </action>
  <acceptance_criteria>
    - `gateway/go.mod` and `gateway/go.sum` have zero diffs (zero new external dependencies).
    - `gateway/internal/live/hub.go` is untouched in Plan 19a-01 (owned by Plan 19a-03).
    - `ValkeyPublisher` drops events non-blockingly on stall/full queue and rejects empty `tenant_id` or payloads > `64 KiB`.
    - `ValkeySubscriber` rejects `pmessage` frames where channel suffix != JSON `tenant_id`, empty `tenant_id`, or frame > `64 KiB`, and reconnects after disconnect.
    - When `ZENVORA_GATEWAY_PROFILE=all` or Valkey addr is unset, `main.go` falls back cleanly to in-process `live.TapSink`.
  </acceptance_criteria>
  <verify>
    <automated>Push-Location gateway; go test -v ./internal/live/... -run TestValkey; $rc = $LASTEXITCODE; Pop-Location; if ($rc -ne 0) { exit $rc }</automated>
    <fails_when>Non-zero exit code, any `TestValkey*` failure, hang/timeout on reconnect or stalled queue test, or panic.</fails_when>
  </verify>
  <done>Zero-dep RESP2 Valkey Pub/Sub relay passes all mock-server unit tests and is wired into `main.go` with automatic `TapSink` fallback.</done>
</task>

<task type="auto">
  <name>Task 3: Helm gateway.splitProfiles=true (standard/openshift) vs single all (lite), profile-scoped selectors, :8081 probes, and split-aware verify-helm-smoke.sh</name>
  <files>deploy/helm/zenvora/values.yaml, deploy/helm/zenvora/values-lite.yaml, deploy/helm/zenvora/values-openshift.yaml, deploy/helm/zenvora/templates/gateway.yaml, deploy/helm/zenvora/templates/api.yaml, scripts/verify-helm-smoke.sh</files>
  <read_first>
    - deploy/helm/zenvora/values.yaml
    - deploy/helm/zenvora/values-lite.yaml
    - deploy/helm/zenvora/values-openshift.yaml
    - deploy/helm/zenvora/templates/gateway.yaml
    - deploy/helm/zenvora/templates/api.yaml
    - scripts/verify-helm-smoke.sh
    - .planning/phases/19a-scale-gateway-design/19a-CONTEXT.md (decisions D-03, D-04, D-05, D-06)
  </read_first>
  <action>
Update the Helm chart for split gateway profiles and `:8081` health probes (per D-03, D-04, D-05, D-06; do NOT modify `deploy/compose/compose.yml`):
1. In `deploy/helm/zenvora/values.yaml`:
   - Add `gateway.splitProfiles: true`, `gateway.otlpTlsEnabled: false`, and `gateway.liveInternalKeySecret: ""` (optional secret name containing `key`).
   - Add `gateway.profiles` map with keys `agent`, `otlp`, `promwrite`, `json`, `live` — each containing `enabled: true`, `replicas` (e.g., `agent: 2`, `otlp: 2`, `promwrite: 2`, `json: 1`, `live: 1`), `resources` (inherit sensible defaults matching existing gateway resource style), `hpa: { enabled: false, minReplicas: 1, maxReplicas: 10, targetCPUUtilizationPercentage: 70 }`, and `pdb: { enabled: false, minAvailable: 1 }`.
2. In `deploy/helm/zenvora/values-lite.yaml`:
   - Add `splitProfiles: false` under `gateway:` (preserving single combined `all` pod with `replicas: 1` and `queueBackend: lite`).
3. In `deploy/helm/zenvora/values-openshift.yaml`:
   - Explicitly document/set `splitProfiles: true` under `gateway:` (all ports remain non-privileged `>= 4317`, `runAsUser: null`, `fsGroup: null`, `readOnlyRootFilesystem: true`).
4. In `deploy/helm/zenvora/templates/gateway.yaml`:
   - Fix **both** combined and split modes to expose `containerPort: {{ .Values.gateway.service.healthPort }}` (`name: health`, default `8081`), set env `ZENVORA_HEALTH_LISTEN: ":{{ .Values.gateway.service.healthPort }}"`, point `livenessProbe` to `path: /healthz, port: health`, and point `readinessProbe` to `path: /readyz, port: health` (and expose `health` port on Services).
   - When `not .Values.gateway.splitProfiles`: render the combined `all` Deployment + Service with `ZENVORA_GATEWAY_PROFILE: "all"` and TLS volume mounted.
   - When `.Values.gateway.splitProfiles`: iterate over ordered profiles `list "agent" "otlp" "promwrite" "json" "live"`; for each enabled profile render:
     - `Deployment` `<fullname>-gateway-<profile>` with profile-scoped selector label `app.kubernetes.io/profile: <profile>` on both `matchLabels` and pod template labels, `ZENVORA_GATEWAY_PROFILE: <profile>`, only that profile's ports (`agent`: `9443`+`8081`; `otlp`: `4317`+`4318`+`8081`; `promwrite`/`json`/`live`: `4318`+`8081`), `ZENVORA_VALKEY_ADDR: "<fullname>-valkey:<port>"` (when `.Values.valkey.enabled`), optional `ZENVORA_LIVE_INTERNAL_KEY` from `secretKeyRef` when configured, and TLS cert secret volume mounted **only** for `agent` or when `.Values.gateway.otlpTlsEnabled` is true.
     - `Service` `<fullname>-gateway-<profile>` selecting exclusively `app.kubernetes.io/profile: <profile>` (plus base component labels) and exposing the matching ports (including `health`).
     - Optional `autoscaling/v2` `HorizontalPodAutoscaler` when `$p.hpa.enabled` is true.
     - Optional `policy/v1` `PodDisruptionBudget` when `$p.pdb.enabled` is true.
5. In `deploy/helm/zenvora/templates/api.yaml`:
   - Add env `ZENVORA_GATEWAY_LIVE_URL`: when `.Values.gateway.splitProfiles` is true use `http://{{ $fullname }}-gateway-live:{{ .Values.gateway.service.otlpHttpPort }}`, else `http://{{ $fullname }}-gateway:{{ .Values.gateway.service.otlpHttpPort }}`.
   - When `.Values.gateway.liveInternalKeySecret` is non-empty, inject `ZENVORA_LIVE_INTERNAL_KEY` from the same `secretKeyRef` (`name: {{ .Values.gateway.liveInternalKeySecret }}`, `key: key`) matching the gateway `live` pod so API-to-gateway SSE relay stays authenticated.
6. Update `scripts/verify-helm-smoke.sh:64,80-100` (`run_cluster_smoke_probes`) for `splitProfiles=true`:
   - Discover split gateway Services (`for p in agent otlp promwrite json live; do kubectl get svc "${RELEASE_NAME}-gateway-${p}" -n "${NAMESPACE}" >/dev/null 2>&1 && gw_svcs+=("${RELEASE_NAME}-gateway-${p}"); done`).
   - When split Services exist, port-forward and probe `/healthz`, `/readyz`, and `/metrics` on port `8081` for each discovered Service (cleaning up all port-forward PIDs in `cleanup_port_forwards`).
   - Otherwise fall back to `${RELEASE_NAME}-gateway` (preserving `values-lite.yaml` / `splitProfiles=false`).
   - In `run_helm_lint_and_template` (`scripts/verify-helm-smoke.sh:48-50`), also assert rendered standard manifests include `app.kubernetes.io/profile:` on every split Deployment and Service selector.
7. Note on local Windows verification: `helm` CLI is absent locally on Windows; invoke `scripts/verify-helm-smoke.sh --mode lint` which falls back to `docker.io/alpine/helm:latest` via `podman`/`docker`. If offline and the container image cannot be pulled, record the exact command output and flag Helm template rendering as pending Linux CI (never claim it passed without running it).
  </action>
  <acceptance_criteria>
    - `deploy/compose/compose.yml` has zero modifications.
    - `values.yaml` sets `gateway.splitProfiles: true`, `values-lite.yaml` sets `gateway.splitProfiles: false`, and `values-openshift.yaml` sets `gateway.splitProfiles: true`.
    - Both combined and split `gateway.yaml` Deployments define containerPort `8081` (`name: health`), `ZENVORA_HEALTH_LISTEN`, `livenessProbe` on `/healthz:health`, and `readinessProbe` on `/readyz:health`.
    - In `splitProfiles=true` mode, each profile's Deployment `matchLabels`, pod template labels, and Service `selector` include `app.kubernetes.io/profile: <profile>` so each Service selects exclusively its own profile's pods.
    - Split mode mounts TLS certs only on `agent` (unless `otlpTlsEnabled` is true), sets `ZENVORA_GATEWAY_LIVE_URL` to `<fullname>-gateway-live:4318` in `api.yaml`, and injects `ZENVORA_LIVE_INTERNAL_KEY` in `api.yaml` from the same `gateway.liveInternalKeySecret` when non-empty.
    - `scripts/verify-helm-smoke.sh` probes split gateway Services when present (falling back to `${RELEASE_NAME}-gateway` for `lite`), checks `app.kubernetes.io/profile:` selectors in lint/template mode, and passes `bash -n`.
  </acceptance_criteria>
  <verify>
    <automated>& "C:\Program Files\Git\bin\bash.exe" -n scripts/verify-helm-smoke.sh; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; & "C:\Program Files\Git\bin\bash.exe" scripts/verify-helm-smoke.sh --mode lint; if ($LASTEXITCODE -ne 0) { Write-Host "HELM_LINT_EXIT=$LASTEXITCODE (note: local Windows lacks helm CLI; verify container fallback or Linux CI)"; exit $LASTEXITCODE }; $tpl = Select-String -Path deploy\helm\zenvora\templates\gateway.yaml -Pattern "app\.kubernetes\.io/profile"; if (-not $tpl -or $tpl.Count -lt 3) { Write-Error "Expected app.kubernetes.io/profile on matchLabels, template labels, and Service selector in gateway.yaml (found $(if ($tpl) { $tpl.Count } else { 0 }))"; exit 1 }</automated>
    <fails_when>Non-zero exit code from `bash -n`, `helm lint` / `helm template` (template syntax error, nil pointer, invalid API version), fewer than 3 `app.kubernetes.io/profile` occurrences in `gateway.yaml` (missing from `matchLabels`, pod template labels, or Service `selector`), or missing container runtime/image preventing validation (must be surfaced explicitly as skipped/blocked, never faked).</fails_when>
  </verify>
  <done>Helm chart templates support `splitProfiles=true` (`standard`/`openshift`) and `splitProfiles=false` (`lite`) with `:8081` `/readyz` + `/healthz` probes, and `verify-helm-smoke.sh --mode lint` output is recorded honestly.</done>
</task>

</tasks>

<threat_model>
## Trust Boundaries

| Boundary | Description |
|----------|-------------|
| Split ingest pods → Valkey Pub/Sub → `live` pod | Sample frames cross an internal pub/sub channel between gateway profiles |
| External/internal client → profile-scoped HTTP/gRPC listeners | Requests arrive on isolated profile ports; unexpected routes must return 404 |
| Kubernetes kubelet / Prometheus → `:8081` | Health/readiness probes and metrics scrape must reveal no secrets or DSNs |

## STRIDE Threat Register

| Threat ID | Category | Component | Severity | Disposition | Mitigation Plan |
|-----------|----------|-----------|----------|-------------|-----------------|
| T-19a-01 | Spoofing | `gateway/cmd/gateway/listeners.go` | high | mitigate | Isolate mux builders per profile so `promwrite`/`json`/`live` never expose unintended routes; reject unknown `ZENVORA_GATEWAY_PROFILE` values fail-closed at startup. |
| T-19a-02 | Information Disclosure | `gateway/internal/live/valkey.go` | high | mitigate | `[HUMAN REVIEW]` Scope Pub/Sub channels to `zenvora:live:samples:<tenant_id>`; on `PSUBSCRIBE`, drop any frame with empty `tenant_id` or where JSON `tenant_id` disagrees with channel suffix. |
| T-19a-03 | Denial of Service | `gateway/internal/live/valkey.go` | medium | mitigate | Cap RESP2 published/received frames at `64 KiB`, use bounded non-blocking `4096`-item publish queue so Valkey stalls never block ingest, and reconnect with exponential backoff (`250ms`–`5s`). |
| T-19a-04 | Tampering | `deploy/helm/zenvora/templates/gateway.yaml` | medium | mitigate | Mount mTLS server private key secret only on `agent` (or when `otlpTlsEnabled=true`); avoid distributing TLS private keys to `otlp`/`promwrite`/`json`/`live` pods unnecessarily; never log `ZENVORA_VALKEY_PASSWORD`. |
</threat_model>

<artifacts_produced>
## Artifacts this plan produces
- Modified files: `gateway/cmd/gateway/listeners.go`, `gateway/cmd/gateway/listeners_test.go`, `gateway/cmd/gateway/main.go`, `deploy/helm/zenvora/values.yaml`, `deploy/helm/zenvora/values-lite.yaml`, `deploy/helm/zenvora/values-openshift.yaml`, `deploy/helm/zenvora/templates/gateway.yaml`, `deploy/helm/zenvora/templates/api.yaml`, `scripts/verify-helm-smoke.sh`.
- New files: `gateway/internal/live/valkey.go`, `gateway/internal/live/valkey_test.go`.
- New types/functions: `ProfileOTLP`, `ProfilePromWrite`, `ProfileJSON`, `isDeprecatedAlias`, `buildOTLPHTTPMuxWithObs`, `buildPromWriteHTTPMuxWithObs`, `buildJSONHTTPMuxWithObs`, `ValkeyPublisher`, `ValkeySubscriber`, `RelayTapSink`, `NewRelayTapSink`, `ResolveValkeyAddrFromEnv`, `PingValkey`, `relaySampleMessage`.
- New env vars: `ZENVORA_PROMWRITE_HTTP_LISTEN`, `ZENVORA_JSON_HTTP_LISTEN`, `ZENVORA_VALKEY_ADDR`, `ZENVORA_VALKEY_URL`, `ZENVORA_VALKEY_PASSWORD`, `ZENVORA_GATEWAY_LIVE_URL` (rendered by Helm `api.yaml`).
- New Helm values: `gateway.splitProfiles`, `gateway.otlpTlsEnabled`, `gateway.liveInternalKeySecret`, `gateway.profiles.{agent,otlp,promwrite,json,live}.{enabled,replicas,resources,hpa,pdb}`.
</artifacts_produced>

<verification>
- `Push-Location gateway; go test -v ./cmd/gateway/... ./internal/live/...; Pop-Location` passes.
- `gateway/go.mod` and `deploy/compose/compose.yml` remain unmodified.
- `scripts/verify-helm-smoke.sh --mode lint` result (or honest container-unavailable skip) recorded in SUMMARY, including verification that every split-profile Service selector carries `app.kubernetes.io/profile: <profile>`.
- Human security review gate flagged for `[HUMAN REVIEW]` Task 2 / `T-19a-02` (cross-tenant Valkey Pub/Sub channel and payload `tenant_id` isolation in `gateway/internal/live/valkey.go`).
</verification>

<success_criteria>
- All 6 gateway profiles + deprecated `ingest` alias work with minimal dependency initialization and profile-scoped `/readyz`.
- Zero-dep RESP2 Valkey Pub/Sub relay passes unit tests with `64 KiB` cap, tenant match validation, and `TapSink` fallback.
- Helm manifests separate profiles under `splitProfiles=true` (`standard`/`openshift`), keep `all` under `values-lite.yaml`, and probe `:8081` `/readyz` & `/healthz`.
</success_criteria>

<output>
Create `.planning/phases/19a-scale-gateway-design/19a-01-SUMMARY.md` when done.
</output>
