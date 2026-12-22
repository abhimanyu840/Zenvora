# NetFlow / IPFIX / sFlow Collector (`internal/netflow`)

## Overview

Bounded passive UDP listener and protocol decoders for NetFlow v5, NetFlow v9, IPFIX (RFC 7011, version 10), and sFlow v5. It maintains a bounded LRU+TTL `TemplateCache` for v9/IPFIX templates, applies per-exporter rate limiting and a bounded internal packet queue, and feeds decoded `FlowRecord` values into a windowed edge pre-aggregator (`Aggregator`) that collapses ephemeral ports under high occupancy and overflows excess keys into a sentinel `__overflow__` bucket.

## Interface

### Core Types (`types.go`)

- [`FlowRecord`](types.go) (`types.go:FlowRecord`) — Normalized decoded flow record (tenant, site, exporter IP, protocol version, 5-tuple, TOS, interfaces, ASNs, packets, bytes, TCP flags, sampling rate, timestamps).
- [`FlowKey`](types.go) (`types.go:FlowKey`) — Comparable 13-tuple aggregation key.
- [`AggregatedFlow`](types.go) (`types.go:AggregatedFlow`) — Windowed sum of packets, bytes, flow count, OR'd TCP flags, first/last seen timestamps, and `Overflow` flag.

### Decoders

- [`DecodeV5`](decoder_v5.go) (`decoder_v5.go:DecodeV5`) — Decodes NetFlow v5 datagrams; exports sentinel errors `ErrPacketTooShort`, `ErrInvalidVersion`, `ErrInvalidCount`.
- [`DecodeV9`](decoder_v9_ipfix.go) (`decoder_v9_ipfix.go:DecodeV9`) — Decodes NetFlow v9 packets (header `20` bytes, template flowset `0`, options flowset `1`, data flowsets `>= 256`).
- [`DecodeIPFIX`](decoder_v9_ipfix.go) (`decoder_v9_ipfix.go:DecodeIPFIX`) — Decodes IPFIX v10 packets (header `16` bytes, template set `2`, options set `3`, data sets `>= 256`), including enterprise IE numbers and variable-length (`0xFFFF`) fields.
- [`DecodeSFlowV5`](decoder_sflow.go) (`decoder_sflow.go:DecodeSFlowV5`) — Decodes sFlow v5 flow samples (`format 1`) and expanded flow samples (`format 3`) carrying raw Ethernet/VLAN/IPv4/IPv6/TCP/UDP packet headers; skips counter samples (`2`, `4`) and non-zero enterprise formats.

### Template Cache (`template_cache.go`)

- Constants: `DefaultMaxTemplates` (`4096`), `DefaultTemplateTTL` (`30m`).
- Types & Functions: [`TemplateKey`](template_cache.go), [`TemplateField`](template_cache.go), [`Template`](template_cache.go), [`TemplateCacheStats`](template_cache.go), [`TemplateCache`](template_cache.go), [`NewTemplateCache`](template_cache.go), `Put`, `Get`, `Len`, `Stats`.

### Pre-Aggregator (`flowagg.go`)

- Constants: `DefaultMaxActiveFlows` (`100000`), `DefaultFlushInterval` (`10s`), `EphemeralPortThreshold` (`32768`), `OverflowBucketLabel` (`"__overflow__"`).
- Types & Functions: [`AggregatorConfig`](flowagg.go), [`AggregatorStats`](flowagg.go), [`Aggregator`](flowagg.go), [`NewAggregator`](flowagg.go), `Add`, `Flush`, `Len`, `Stats`.

### UDP Listener (`listener.go`)

- Constants: `DefaultAddr` (`":2055"`), `DefaultMaxPacketBytes` (`65535`), `DefaultPerSourceRPS` (`1000.0`), `DefaultPerSourceBurst` (`2000`), `DefaultQueueDepth` (`4096`).
- Types & Functions: [`Config`](listener.go), [`Stats`](listener.go), [`Listener`](listener.go), [`NewListener`](listener.go), `Start`, `Addr`, `Close`, `HandlePacket`, `Stats`, `Aggregator`, `TemplateCache`.

## Invariants

- `Config.TenantID` is required; `TenantID` and `SiteID` are stamped strictly from listener config, never from untrusted packet payloads (`listener.go:NewListener`, `listener.go:HandlePacket`).
- UDP reads cap accepted packets at `MaxPacketBytes` (default `65535`); oversized datagrams increment `Stats.DroppedOversize` (`listener.go:readLoop`).
- Per-exporter IP rate limiting via `ratelimit.TargetLimiter` runs before payload copying/queuing; dropped packets increment `Stats.DroppedRateLimit` (`listener.go:readLoop`).
- Internal worker queue is bounded (`QueueDepth`, default `4096`) and drops newest on saturation (`Stats.DroppedQueue`) (`listener.go:readLoop`).
- `DecodeV5` requires `version == 5`, `1 <= count <= 30`, and exact byte length `24 + count*48`; zero sampling rate defaults to `1` (`decoder_v5.go:DecodeV5`).
- `DecodeV9` and `DecodeIPFIX` validate version, header length, message length (IPFIX), and flowset/set boundaries; `applyIEField` skips enterprise-scoped fields (`!f.IsEnterprise`) and maps standard IEs `1, 2, 4, 5, 6, 7, 8, 10, 11, 12, 14, 16, 17, 27, 28` (`decoder_v9_ipfix.go:DecodeV9`, `decoder_v9_ipfix.go:DecodeIPFIX`, `decoder_v9_ipfix.go:decodeDataSet`, `decoder_v9_ipfix.go:applyIEField`).
- `DecodeSFlowV5` scales `Packets = samplingRate` and `Bytes = frameLen * samplingRate` (zero sampling rate defaults to `1`) and only dissects Ethernet (`hdrProto == 1`) with optional single `0x8100` VLAN tag, IPv4/IPv6, and TCP/UDP (`decoder_sflow.go:parseSFlowFlowSample`, `decoder_sflow.go:parseSFlowRawHeader`, `decoder_sflow.go:dissectL4`).
- `TemplateCache` is mutex-protected, bounded to `maxTemplates` via LRU eviction, and expires entries where `now.Sub(UpdatedAt) > ttl` (`template_cache.go:Put`, `template_cache.go:Get`).
- `Aggregator.Add` collapses ports `>= 32768` to `0` when `CollapseEphemeralPorts` is enabled and occupancy is `>= 80%` (`len(a.flows)*10 >= a.cfg.MaxActiveFlows*8`), and folds excess keys into `OverflowBucketLabel` (`"__overflow__"`) once `len(a.flows) >= MaxActiveFlows` (`flowagg.go:Add`).
- `Listener.Start` rejects calling on a closed or already-started listener (`listener.go:Start`).

## Side Effects

- Binds a UDP socket on `Config.Addr` and spawns three goroutines (`readLoop`, `workerLoop`, `flushLoop`) (`listener.go:Start`).
- Invokes `Config.OnFlush(flushed)` on every `FlushInterval` tick and on context cancellation if non-empty flows remain (`listener.go:flushLoop`).
- Mutates internal `TemplateCache` state when decoding NetFlow v9/IPFIX template sets (`decoder_v9_ipfix.go:DecodeV9`, `decoder_v9_ipfix.go:DecodeIPFIX`).

## Verification

- Windows (PowerShell): `cd collectors; go test ./...`
- Linux/CI: `cd collectors && go test ./...`
