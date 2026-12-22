# gateway/internal/live

## Overview

Real-time SSE fan-out hub (`package live`) and zero-dependency RESP2 Valkey Pub/Sub relay enabling cross-pod live metric streaming across split gateway profiles without blocking telemetry ingestion.

Source files: [hub.go](./hub.go), [valkey.go](./valkey.go).

## Interface

- **SSE Hub (`hub.go`)**
  - `[hub.go:Config]`, `[hub.go:ConfigFromEnv]` — reads `ZENVORA_LIVE_SUB_BUFFER` (`64`), `ZENVORA_LIVE_MAX_CONSEC_DROPS` (`100`), `ZENVORA_LIVE_MAX_CONNS_PER_TENANT` (`100`), `ZENVORA_LIVE_MAX_CONNS_TOTAL` (`2000`), `ZENVORA_LIVE_AUTH_RECHECK_INTERVAL` (`5m`), `ZENVORA_LIVE_MAX_STREAM_DURATION` (`30m`), `ZENVORA_LIVE_INTERNAL_KEY`.
  - `[hub.go:Stats]` (`Connections`, `TenantCapRejects`, `GlobalCapRejects`, `DroppedSamples`, `OverflowDisconnects`, `AuthDisconnects`).
  - `[hub.go:SampleEvent]` (`TenantID` omitted from JSON via `json:"-"`; `Timestamp`, `Value`, `HostID`, `MetricName`, `Unit`).
  - `[hub.go:Hub]`, `[hub.go:NewHub]`, `[hub.go:NewHubWithConfig]`, `[hub.go:NewHubWithInternalKey]`.
  - `[hub.go:Hub.ConnectionCount]`, `[hub.go:Hub.Stats]`, `[hub.go:Hub.PublishEnvelope]`, `[hub.go:Hub.RegisterHTTP]` (`GET /v1/live/stream`).
  - `[hub.go:TapSink]`, `[hub.go:NewTapSink]` — wraps `sink.Sink`, broadcasts envelopes to `Hub`, and delegates `PublishSpans` when inner implements `sink.TracesSink`.
- **Valkey RESP2 Relay (`valkey.go`)**
  - `[valkey.go:ValkeyChannelPrefix]` (`"zenvora:live:samples:"`), `[valkey.go:ValkeyChannelPattern]` (`"zenvora:live:samples:*"`), `[valkey.go:MaxValkeyFrameBytes]` (`64 << 10`, 64 KiB).
  - `[valkey.go:ResolveValkeyAddrFromEnv]` — reads `ZENVORA_VALKEY_ADDR` or parses `redis://`/`valkey://` `ZENVORA_VALKEY_URL` (default port `6379`).
  - `[valkey.go:PingValkey]`.
  - `[valkey.go:ValkeyPublisher]`, `[valkey.go:NewValkeyPublisher]`, `[valkey.go:ValkeyPublisher.PublishSample]`, `[valkey.go:ValkeyPublisher.PublishEnvelope]`, `[valkey.go:ValkeyPublisher.Dropped]`, `[valkey.go:ValkeyPublisher.Close]`.
  - `[valkey.go:ValkeySubscriber]`, `[valkey.go:NewValkeySubscriber]`, `[valkey.go:ValkeySubscriber.Start]`, `[valkey.go:ValkeySubscriber.Wait]`, `[valkey.go:ValkeySubscriber.Connected]`, `[valkey.go:ValkeySubscriber.Dropped]`.
  - `[valkey.go:RelayTapSink]`, `[valkey.go:NewRelayTapSink]` — wraps `sink.Sink`, enqueues envelopes to `ValkeyPublisher`, and delegates `PublishSpans` when inner implements `sink.TracesSink`.

## Invariants

- `[hub.go:Hub.PublishEnvelope]`: routes strictly by non-empty `env.GetTenantId()` (no empty-tenant wildcard); non-blocking send to bounded subscriber channel (`SubBuffer`); publishers never close `sub.ch` — sustained overflow (`>= MaxConsecDrops`) closes `sub.overflowCh` once via `sync.Once`.
- `[hub.go:Hub.RegisterHTTP]`: supports either constant-time verified `X-Internal-Live-Key` + required `?tenant_id=` or `auth.DualAuthenticator` (rejecting mismatched `?tenant_id=` with `403`); enforces per-tenant (`100`) and global (`2000`) connection caps (`429` with `Retry-After: 5s`).
- `[hub.go:Hub.RegisterHTTP]`: emits `: ping` keepalives every `15s`, `event: gap` on dropped samples, re-verifies auth every `AuthRecheckInterval` using cache-bypassing `AuthenticateHTTPNoCache` (5s timeout, emitting `event: reconnect` with `auth_invalid` on failure), and terminates streams at `MaxStreamDuration` (`max_duration`).
- `[hub.go:TapSink.Publish]` & `[valkey.go:RelayTapSink.Publish]`: forward metrics to `Hub`/`ValkeyPublisher` before calling `inner.Publish`; `PublishSpans` delegates directly without broadcasting trace payloads to SSE or Valkey.
- `[valkey.go:isValidTenantChannelID]`: rejects empty tenant IDs and IDs containing whitespace, glob characters (`*`, `?`, `[`), or `:`.
- `[valkey.go:readBoundedRESP2Value]`: caps RESP2 line/bulk length at `64 KiB`, nesting depth at `4`, and array length at `16`.
- `[valkey.go:decodeAndVerifyRelayMessage]`: enforces channel/payload `tenant_id` equality and `<= 64 KiB` payload size; invalid or mismatched frames are discarded and counted in `ValkeySubscriber.Dropped()`.
- `[valkey.go:ValkeyPublisher]`: bounded queue (`4096`, `defaultValkeyQueueSize`); drops on full queue or >64 KiB payload rather than blocking ingest; reconnects with exponential backoff (`250ms` to `5s`).

## Side Effects

- `[hub.go:ConfigFromEnv]` & `[valkey.go:ResolveValkeyAddrFromEnv]`: read `ZENVORA_LIVE_*` and `ZENVORA_VALKEY_*` environment variables.
- `[hub.go:Hub.RegisterHTTP]`: holds open long-lived HTTP streaming SSE responses and writes `event: sample`, `event: gap`, `event: reconnect`, and `: ping` frames.
- `[valkey.go:ValkeyPublisher]` / `[valkey.go:ValkeySubscriber]`: spawn background goroutines maintaining TCP connections to Valkey (`AUTH`, `PUBLISH`, `PSUBSCRIBE`, `PING`) and log disconnect/retry messages via `log.Printf`.

## Verification

- Windows (PowerShell): `cd gateway; go test ./...`
- Linux / CI: `cd gateway && go test ./...`
