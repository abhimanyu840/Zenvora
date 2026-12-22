# syslog

## Overview

Provides bounded UDP, TCP, and TLS 1.2+ syslog listeners with RFC 6587 octet-counting support, RFC 5424/3164/raw parsing, per-source rate limiting, and `ingestv1.Envelope` emission into `sitebuf.DiskBuffer` or a callback.

Files: [listener.go](./listener.go), [rfc5424.go](./rfc5424.go).

## Interface

- **Listener Defaults:**
  - `DefaultMaxTCPConns = 256` `[listener.go:DefaultMaxTCPConns]`
  - `DefaultPerSourceRPS = 100.0` `[listener.go:DefaultPerSourceRPS]`
  - `DefaultPerSourceBurst = 200` `[listener.go:DefaultPerSourceBurst]`
  - `DefaultQueueDepth = 2048` `[listener.go:DefaultQueueDepth]`
  - `DefaultMaxFrameBytes = 65536` (64 KiB) `[rfc5424.go:DefaultMaxFrameBytes]`
- **Listener Types & Lifecycle:**
  - `Config` (`UDPAddr`, `TCPAddr`, `TLSAddr`, `TLSConfig`, `TenantID`, `SiteID`, `MaxFrameBytes`, `MaxTCPConns`, `PerSourceRPS`, `PerSourceBurst`, `QueueDepth`, `Buffer`, `OnEnvelope`) `[listener.go:Config]`
  - `Stats` (atomic counters: `Received`, `DroppedOversize`, `DroppedRateLimit`, `DroppedMaxConns`, `DroppedQueue`, `Enqueued`) `[listener.go:Stats]`
  - `Listener` `[listener.go:Listener]`
  - `NewListener(cfg Config) (*Listener, error)` `[listener.go:NewListener]`
  - `(*Listener).Stats() *Stats` `[listener.go:Stats]`
  - `(*Listener).BoundUDPAddr() string`, `(*Listener).BoundTCPAddr() string`, `(*Listener).BoundTLSAddr() string` `[listener.go:BoundUDPAddr]`
  - `(*Listener).Start(ctx context.Context) error` `[listener.go:Start]`
  - `(*Listener).Close() error` `[listener.go:Close]`
- **Parser Types & Errors:**
  - `ErrFrameTooLarge` `[rfc5424.go:ErrFrameTooLarge]`
  - `ParsedMessage` (`Priority`, `Facility`, `Severity`, `Timestamp`, `Hostname`, `AppName`, `ProcID`, `MsgID`, `StructuredData`, `Message`, `Format`) `[rfc5424.go:ParsedMessage]`
  - `Parse(raw []byte, maxBytes int) (ParsedMessage, error)` `[rfc5424.go:Parse]`

## Invariants

- **Site-bound multi-tenancy:** `NewListener` requires non-empty `Config.TenantID` `[listener.go:NewListener]`, and `processLog` derives `Envelope.TenantId` strictly from `l.cfg.TenantID`, never from untrusted syslog fields `[listener.go:processLog]`.
- **TLS minimum version:** `TLSConfig` is required when `TLSAddr` is set; `NewListener` clones `TLSConfig` and enforces `MinVersion >= tls.VersionTLS12` `[listener.go:NewListener]`.
- **Bounded frame size:** UDP reads allocate `MaxFrameBytes+1` bytes to drop oversize datagrams `[listener.go:serveUDP]`, TCP/TLS checks both RFC 6587 octet-count lengths and line-delimited frame lengths against `MaxFrameBytes` `[listener.go:handleStreamConn]`, `[listener.go:tryOctetCount]`, and `Parse` returns `ErrFrameTooLarge` when `len(raw) > maxBytes` `[rfc5424.go:Parse]`.
- **Bounded concurrency, rate, and queue:** TCP/TLS connections are capped by `connSem` (`MaxTCPConns`), dropping excess connections immediately `[listener.go:serveStream]`. Stream reads enforce a `30s` deadline per frame `[listener.go:handleStreamConn]`. Per-source IP rate limiting uses `ratelimit.TargetLimiter`, and frames are dropped if the bounded `queue` channel (`QueueDepth`) is full `[listener.go:enqueueFrame]`.
- **Single-use lifecycle:** `Start` rejects calling on an already-started or closed listener; `Close` is idempotent, closes listeners and `queue`, and waits for goroutines `[listener.go:Start]`, `[listener.go:Close]`.
- **PRI & severity normalization:** `Parse` requires `<PRI>` with `0 <= PRI <= 191` for RFC 5424/3164 parsing; otherwise it falls back to `Format: "raw"` `[rfc5424.go:Parse]`. `mapLogSeverity` maps `emergency`/`alert`/`critical` to `LOG_SEVERITY_FATAL`, `error` to `LOG_SEVERITY_ERROR`, `warning`/`notice` to `LOG_SEVERITY_WARN`, `debug` to `LOG_SEVERITY_DEBUG`, and default to `LOG_SEVERITY_INFO` `[listener.go:mapLogSeverity]`.

## Side Effects

- Binds UDP, TCP, and/or TLS network sockets and spawns background goroutines for listener loops and the queue worker `[listener.go:Start]`.
- Marshals protobuf `ingestv1.Envelope` payloads and enqueues them into `Config.Buffer` (`sitebuf.DiskBuffer`) when non-nil, and invokes `Config.OnEnvelope` when non-nil `[listener.go:processLog]`.
- Increments atomic self-observability counters on `Listener.stats` `[listener.go:serveUDP]`, `[listener.go:serveStream]`, `[listener.go:handleStreamConn]`, `[listener.go:enqueueFrame]`, `[listener.go:processLog]`.

## Verification

- Windows (PowerShell): `cd collectors; go test ./...`
- Linux/CI: `cd collectors && go test ./...`
