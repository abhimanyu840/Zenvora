# Collectors Service (`cmd/collectors`)

## Overview

Entrypoint daemon for Zenvora's agentless polling and passive network telemetry collectors. It loads targets from environment configuration and the control plane, applies shard ownership filtering, dials the ingestion gateway over mTLS gRPC, schedules rate-limited polls across `snmp`, `winrm`, `ssh`, `k8s`, `cloud`, and `restapi`/`redfish` collectors, optionally starts passive `snmptrap`, `syslog`, `netflow`, and `autodiscovery` subsystems, spools failed shipments to an on-disk `sitebuf.DiskBuffer`, and exposes bounded-cardinality HTTP health and Prometheus metrics endpoints.

## Interface

### Types & Functions

- [`TargetSpec`](main.go) (`main.go:TargetSpec`) — JSON schema for a configured agentless target (`protocol`, `tenant_id`, `site_id`, `target_id`, `host`, `port`, `secret_ref`, optional `version`, `oids`, `provider`, `region`, `api_server`, `use_tls`, `base_url`, `endpoint_path`, `allow_private`, `allow_http`, `profile`).
- [`main`](main.go) (`main.go:main`) — Process entrypoint; wires signal handling (`os.Interrupt`, `syscall.SIGTERM`), shard ring, optional `sitebuf`, credential provider, mTLS gateway dial, collectors, listeners, health server, and polling/sync loops.
- [`collectOne`](main.go) (`main.go:collectOne`) — Dispatches a single `TargetSpec` to `snmp`, `winrm`, `ssh`, `k8s`, `cloud`, or `restapi`/`redfish` collector.
- [`initCredentialProvider`](main.go) (`main.go:initCredentialProvider`) — Returns `vault.NewVaultKV2Provider` when `VAULT_ADDR` is non-empty, otherwise `vault.NewStaticDevProvider(nil)`.
- [`dialGatewayMTLS`](main.go) (`main.go:dialGatewayMTLS`) — Loads CA cert and client keypair (`tls.VersionTLS12` minimum) and creates a gRPC client connection via `grpc.NewClient`.
- [`collectorMetrics`](metrics.go) (`metrics.go:collectorMetrics`) — Lock-free atomic metrics container with `newCollectorMetrics`, `SetUp`, `SetSitebufStats`, `RecordPollResult`, and `ServeMetrics`.
- [`CollectorReadyFunc`](metrics.go) (`metrics.go:CollectorReadyFunc`) — Callback `func() (ready bool, ownedTargets int)`.
- [`buildCollectorHealthMux`](metrics.go) (`metrics.go:buildCollectorHealthMux`) — Registers HTTP handlers for `/healthz`, `/readyz`, and `/metrics`.

### Environment Variables

- Gateway & TLS: `ZENVORA_GATEWAY_ADDR` (default `127.0.0.1:9443`), `ZENVORA_TLS_CA` (default `deploy/certs/ca.crt`), `ZENVORA_TLS_CERT` (default `deploy/certs/agent.crt`), `ZENVORA_TLS_KEY` (default `deploy/certs/agent.key`) (`main.go:main`).
- Sharding: `SHARD_INDEX` (default `0`), `SHARD_COUNT` (default `1`), `SHARD_MODE` (default `modulo`), `SHARD_SELF_ID`, `SHARD_PEERS` (comma-separated, 64 vnodes) (`main.go:main`).
- Scheduling & Targets: `POLL_INTERVAL_SECONDS` (default `30`), `TARGET_SYNC_INTERVAL_SECONDS` (default `60`), `COLLECTOR_TARGETS_JSON`, `ZENVORA_API_URL`, `ZENVORA_API_TOKEN`, `ZENVORA_TENANT_ID`, `ZENVORA_SITE_ID` (`main.go:main`, `main.go:loadTargetsFromEnv`).
- Vault & Buffer: `VAULT_ADDR`, `VAULT_TOKEN`, `VAULT_KV_MOUNT` (default `secret`), `SITEBUF_DIR` (`MaxBytes: 64 MiB`, `MaxItemBytes: 4 MiB`) (`main.go:initCredentialProvider`, `main.go:main`).
- Health HTTP: `ZENVORA_COLLECTORS_HEALTH_LISTEN` (default `:8082`; `"off"` disables) (`main.go:main`).
- Passive Listeners & Discovery: `SNMP_TRAP_ENABLED`, `SNMP_TRAP_ADDR` (default `:162`), `SYSLOG_ENABLED`, `SYSLOG_UDP_ADDR` (default `:514`), `SYSLOG_TCP_ADDR`, `SYSLOG_TLS_ADDR`, `SYSLOG_TLS_CERT`, `SYSLOG_TLS_KEY`, `FLOW_COLLECTOR_ENABLED`, `FLOW_COLLECTOR_ADDR` (default `netflow.DefaultAddr`), `FLOW_MAX_ACTIVE`, `FLOW_FLUSH_INTERVAL_SECONDS` (default `10`), `FLOW_COLLAPSE_EPHEMERAL_PORTS` (default `true`), `AUTODISCOVERY_ENABLED`, `AUTODISCOVERY_POLICY_JSON` (`main.go:main`).

### HTTP & gRPC Surface

- `GET /healthz` — Returns `200 {"status":"ok"}` (`metrics.go:buildCollectorHealthMux`).
- `GET /readyz` — Returns `200` or `503` JSON `collectorReadyStatus` (`status`, `owned_targets`) (`metrics.go:buildCollectorHealthMux`).
- `GET /metrics` — Prometheus text exposition `0.0.4` emitting `zenvora_pipeline_collector_up`, `zenvora_pipeline_collector_sitebuf_bytes_used`, `zenvora_pipeline_collector_sitebuf_items_queued`, `zenvora_pipeline_collector_sitebuf_dropped_total`, `zenvora_pipeline_collector_target_poll_total{result="ok"|"error"}`, `zenvora_pipeline_collector_target_consecutive_failures` (`metrics.go:ServeMetrics`).
- gRPC client: `ingestv1.IngestServiceClient.IngestBatch` over mTLS (`main.go:main`).

## Invariants

- Health, readiness, and metrics endpoints accept only `GET`; other methods return `405 Method Not Allowed` (`metrics.go:ServeMetrics`, `metrics.go:buildCollectorHealthMux`).
- Metric labels are bounded cardinality; forbidden high-cardinality labels (`host_id`, `entity_id`, `external_id`, `target_ip`, `endpoint_url`, `request_id`, `series_id`, `error_message`, `secret_ref`) are never emitted (`metrics.go:collectorMetrics`).
- `dialGatewayMTLS` and optional syslog TLS config enforce `MinVersion: tls.VersionTLS12` (`main.go:dialGatewayMTLS`, `main.go:main`).
- `restapi` and `redfish` targets without a non-nil `Profile` return an error before polling (`main.go:collectOne`).
- Target rate limiting is instantiated as `ratelimit.NewTargetLimiter(2, 4, 1s, 30s)` keyed by `<tenant_id>:<site_id>:<target_id>` (`main.go:main`).
- `sitebuf` (when enabled) caps total disk budget at `64 MiB` and single item size at `4 MiB` (`main.go:main`).
- Graceful shutdown gives the health server a `5s` timeout and in-flight poll goroutines a `10s` drain timeout (`main.go:main`).
- `AUTODISCOVERY_POLICY_JSON` is validated via `adPolicy.Validate()` before launching `adEngine.Run` (`main.go:main`).

## Side Effects

- Dials the ingestion gateway over mTLS TCP and sends `IngestBatch` RPCs (`10s` per-target send timeout) (`main.go:dialGatewayMTLS`, `main.go:main`).
- Polls configured control-plane API (`ZENVORA_API_URL`) every `TARGET_SYNC_INTERVAL_SECONDS` and falls back to `COLLECTOR_TARGETS_JSON` on error (`main.go:main`).
- Opens and writes/flushes/deletes segment files in `SITEBUF_DIR`; note that `netflow`'s `OnFlush` marshals JSON `[]netflow.AggregatedFlow` into the same `diskBuf` that `runPoll` unmarshals as protobuf `ingestv1.Envelope` (`main.go:main`).
- Binds TCP listener for health/metrics HTTP (`ZENVORA_COLLECTORS_HEALTH_LISTEN`) and optional UDP/TCP/TLS listeners for `snmptrap`, `syslog`, and `netflow` (`main.go:main`).
- Launches a single background `adEngine.Run(ctx, adPolicy, nil)` invocation when `AUTODISCOVERY_ENABLED=true` and `AUTODISCOVERY_POLICY_JSON` is non-empty (`main.go:main`).
- Terminates the process via `log.Fatalf` on fatal initialization errors (invalid `sitebuf`, credential provider, gateway dial, listener init, syslog TLS keypair, or malformed/invalid autodiscovery policy) (`main.go:main`).

## Verification

- Windows (PowerShell): `cd collectors; go test ./...`
- Linux/CI: `cd collectors && go test ./...`
