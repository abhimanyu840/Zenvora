# gateway/cmd/gateway

## Overview

Executable entrypoint (`package main`) for the Zenvora telemetry ingestion gateway. Selects listener surfaces via `ZENVORA_GATEWAY_PROFILE`, wires mTLS/Bearer authentication, per-tenant budget limiters, Kafka or ClickHouse (`lite`/`none`) sinks, optional Valkey live-sample relay, OTLP/Prometheus/Universal JSON/Flow HTTP handlers, and bounded-cardinality `/healthz`, `/readyz`, and `/metrics` endpoints.

Source files: [main.go](./main.go), [listeners.go](./listeners.go), [metrics.go](./metrics.go).

## Interface

- **CLI / Environment Flags & Configuration**
  - `[main.go:ZENVORA_GATEWAY_PROFILE]` — parsed by `[listeners.go:parseGatewayProfile]`; values: `all` (default), `agent`, `otlp`, `promwrite`, `json`, `live`, and deprecated alias `ingest` (`[listeners.go:isDeprecatedAlias]`).
  - `[main.go:ZENVORA_GATEWAY_LISTEN]` — native agent mTLS gRPC listen address (default `127.0.0.1:9443`).
  - `[main.go:ZENVORA_OTLP_GRPC_LISTEN]` — OTLP gRPC listen address (default `127.0.0.1:4317`).
  - `[main.go:ZENVORA_OTLP_HTTP_LISTEN]` — default shared HTTP ingest/live listen address (default `127.0.0.1:4318`).
  - `[main.go:ZENVORA_PROMWRITE_HTTP_LISTEN]`, `[main.go:ZENVORA_JSON_HTTP_LISTEN]`, `[main.go:ZENVORA_LIVE_HTTP_LISTEN]` — optional per-surface HTTP overrides.
  - `[main.go:ZENVORA_OTLP_TLS_ENABLED]` — enables optional TLS (`tls.VerifyClientCertIfGiven`) on OTLP gRPC and HTTP listeners (default `false`).
  - `[main.go:ZENVORA_TLS_CA]`, `[main.go:ZENVORA_TLS_CERT]`, `[main.go:ZENVORA_TLS_KEY]` — certificate paths (defaults `deploy/certs/ca.crt`, `deploy/certs/gateway.crt`, `deploy/certs/gateway.key`).
  - `[main.go:QUEUE_BACKEND]` — sink backend (`kafka` default, or `lite`/`none` for direct ClickHouse + WAL spool).
  - `[main.go:ZENVORA_KAFKA_BROKERS]` (default `127.0.0.1:9092`), `[main.go:ZENVORA_KAFKA_TOPIC]` (default `zenvora.metrics.v1`).
  - `[main.go:ZENVORA_CH_DSN]`, `[main.go:ZENVORA_PG_APP_DSN]` — ClickHouse and PostgreSQL connection strings.
  - `[main.go:ZENVORA_OTLP_MAX_BODY_BYTES]`, `[main.go:ZENVORA_PROMWRITE_MAX_BODY_BYTES]`, `[main.go:ZENVORA_JSON_MAX_BODY_BYTES]` — HTTP body caps (default `16 MiB` via `budget.DefaultMaxBodyBytes`; `jsonMaxBodyBytes` is also applied to `flowsHandler`).
  - `[main.go:ZENVORA_LIVE_INTERNAL_KEY]`, `[main.go:ZENVORA_VALKEY_PASSWORD]` (plus `live.ResolveValkeyAddrFromEnv()` for Valkey relay).
  - `[main.go:ZENVORA_HEALTH_LISTEN]` — dedicated health/metrics HTTP address (default `:8081`; set to `off` to disable).
- **Network / gRPC / HTTP Surfaces**
  - Agent mTLS gRPC (`[main.go:main]`): registers `ingestv1.IngestServiceServer` (`ingest.NewServer`) and `ingestv1.ConfigServiceServer` (`config.NewServer(nil)`) with `tls.RequireAndVerifyClientCert`, `MinVersion: tls.VersionTLS12`.
  - OTLP gRPC (`[main.go:main]`): registers `metricsv1.MetricsServiceServer`, `logsv1.LogsServiceServer`, and `tracev1.TraceServiceServer` from `otlp.Server`.
  - HTTP listeners (`[listeners.go:buildHTTPListenerSpecs]`): mounts OTLP HTTP, Prometheus remote-write, Universal JSON, and live SSE routes without address collisions; `[main.go:mountFlowsHandler]` mounts `POST /v1/flows` only when `lcfg.enableOTLP()` and `specs[i].addr == lcfg.otlpHTTPAddr` (disabled in `lite`/`none` per `Q1`/`D-54-02`, no `specs[0]` fallback).
  - Observability endpoints (`[listeners.go:registerHealthz]`, `[metrics.go:registerReadyz]`, `[metrics.go:registerObservability]`, `[metrics.go:gatewayMetrics.ServeMetrics]`): `GET /healthz`, `GET /readyz`, `GET /metrics` (Prometheus text exposition `0.0.4`).
- **Package-internal Types & Helpers**
  - `[listeners.go:GatewayProfile]` with constants `ProfileAll`, `ProfileAgent`, `ProfileOTLP`, `ProfilePromWrite`, `ProfileJSON`, `ProfileIngest`, `ProfileLive`.
  - `[listeners.go:listenerConfig]`, `[listeners.go:httpListenerSpec]`, `[listeners.go:shutdownServers]`.
  - `[metrics.go:gatewayMetrics]`, `[metrics.go:newGatewayMetrics]`, `[metrics.go:ReadyFunc]`, `[metrics.go:throttledRejectLogger]`, `[metrics.go:makeBudgetRejectCallback]`, `[metrics.go:instrumentHTTPHandler]`, `[metrics.go:buildHealthMux]`.

## Invariants

- `[listeners.go:parseGatewayProfile]`: empty `ZENVORA_GATEWAY_PROFILE` defaults to `ProfileAll`; unrecognized values fail startup via `log.Fatalf`.
- `[listeners.go:buildHTTPListenerSpecs]`: in split-override mode for `ProfileAll`/`ProfileIngest`, surfaces resolving to the same address share a single `http.ServeMux` to prevent bind collisions.
- `[main.go:main]`: agent gRPC listener enforces `tls.RequireAndVerifyClientCert` and `tls.VersionTLS12` minimum when `lcfg.enableAgent()` is true.
- `[metrics.go:gatewayMetrics.IncBudgetRejection]`: Prometheus series cardinality for `zenvora_pipeline_gateway_budget_rejections_total` is capped at `6 x 4 = 24` (`budgetProfiles` x `budgetReasons`); unknown profiles fold into `"all"` and unknown reasons are ignored; forbidden labels (`tenant_id`, `host_id`, etc.) are never emitted on `/metrics`.
- `[metrics.go:makeBudgetRejectCallback]`: increments legacy `zenvora_pipeline_gateway_rate_limited_total` only when `isGRPC == true` to avoid double-counting HTTP `429` responses already recorded by `[metrics.go:instrumentHTTPHandler]`.
- `[metrics.go:throttledRejectLogger.Log]`: emits at most one warning log line per `interval` (default `5s`, `[metrics.go:defaultRejectLogInterval]`) with a `suppressed` counter.
- `[metrics.go:instrumentHTTPHandler]`: bypasses request/inflight accounting for `/healthz`, `/readyz`, and `/metrics`.
- `[main.go:main]`: `readyFn` returns `false` if Postgres `pgPool.Ping` (2s timeout) fails or if `profile == ProfileLive && valkeySub != nil && !valkeySub.Connected()`.
- `[main.go:main]`: all HTTP servers set `ReadHeaderTimeout: 10 * time.Second`; graceful shutdown uses a 10s timeout context (`shutdownCtx`).

## Side Effects

- `[main.go:main]`: reads TLS CA/cert/key files from disk; opens TCP listeners for gRPC, HTTP ingest/live, and health/metrics.
- `[main.go:main]`: creates a `pgxpool.Pool` (when `pgAppDSN != ""` and `enableAnyPostgres()` is true), ClickHouse connection (when `QUEUE_BACKEND` is `lite`/`none`), Kafka producer or WAL spool sink (via `sink.NewSink`), and Valkey Pub/Sub TCP connections (when `profile != ProfileAll` and Valkey address is configured).
- `[main.go:main]`: registers signal handler for `os.Interrupt` and `syscall.SIGTERM` and writes logs to standard logger; exits via `log.Fatalf` on configuration, TLS, DB, sink, or listener initialization failures.
- `[metrics.go:gatewayMetrics.ServeMetrics]`, `[metrics.go:throttledRejectLogger.Log]`: writes Prometheus metrics responses and warning log lines containing `tenant_id` (logs only, not metric labels).

## Verification

- Windows (PowerShell): `cd gateway; go test ./...`
- Linux / CI: `cd gateway && go test ./...`
