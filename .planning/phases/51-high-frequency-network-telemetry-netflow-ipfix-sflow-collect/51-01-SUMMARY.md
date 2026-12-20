---
phase: 51-high-frequency-network-telemetry-netflow-ipfix-sflow-collect
plan: 01
subsystem: collectors
tags: [netflow, ipfix, sflow, flowagg, udp-listener, go]
requires: []
provides:
  - "collectors/internal/netflow decoders for NetFlow v5, NetFlow v9, IPFIX (RFC 7011), and sFlow v5"
  - "Bounded TemplateCache (MaxTemplates = 4096, TemplateTTL = 30m, LRU eviction)"
  - "Bounded flowagg.Aggregator (MaxActiveFlows = 100000, __overflow__ bucket, CollapseEphemeralPorts)"
  - "Bounded passive UDP Listener with ratelimit.TargetLimiter and strict Config.TenantID"
affects:
  - "51-02 (gateway/ & storage/ wiring)"
tech-stack:
  added: []
  patterns:
    - "Bounded UDP listener pattern modeled on collectors/internal/snmptrap/listener.go"
key-files:
  created:
    - collectors/internal/netflow/types.go
    - collectors/internal/netflow/decoder_v5.go
    - collectors/internal/netflow/flowagg.go
    - collectors/internal/netflow/template_cache.go
    - collectors/internal/netflow/decoder_v9_ipfix.go
    - collectors/internal/netflow/decoder_sflow.go
    - collectors/internal/netflow/listener.go
    - collectors/internal/netflow/netflow_test.go
  modified: []
decisions:
  - "Standard library + existing repo dependencies only (container/list for LRU, ratelimit.TargetLimiter for per-exporter rate limiting)."
metrics:
  tasks: 3
  completed: "2026-12-15"
status: complete
---

# Phase 51 Plan 01: Core NetFlow/IPFIX/sFlow Decoders, Template Cache, flowagg, and UDP Listener Summary

Implemented `collectors/internal/netflow` with NetFlow v5/v9, IPFIX, and sFlow v5 decoders, bounded LRU/TTL template cache, bounded `flowagg` edge pre-aggregator, and bounded passive UDP listener.

## Tasks Completed

1. **Task 1 (Tracer): FlowRecord types, NetFlow v5 decoder, and bounded flowagg pre-aggregator**
   - Created `types.go`, `decoder_v5.go`, and `flowagg.go`.
   - `flowagg.Aggregator` caps active flows at `DefaultMaxActiveFlows = 100000`, collapses ephemeral ports `>= 32768` at `>= 80%` capacity when `CollapseEphemeralPorts` is enabled, and routes excess tuples to `__overflow__`.
2. **Task 2: NetFlow v9, IPFIX, sFlow v5 decoders and bounded template LRU/TTL cache**
   - Created `template_cache.go` (`DefaultMaxTemplates = 4096`, `DefaultTemplateTTL = 30m`, LRU eviction).
   - Created `decoder_v9_ipfix.go` (RFC 3954 & RFC 7011, enterprise PENs, variable-length fields).
   - Created `decoder_sflow.go` (sFlow v5 flow samples, raw Ethernet/IPv4/IPv6/TCP/UDP dissection, `sampling_rate` scaling).
3. **Task 3 [HUMAN REVIEW]: Bounded passive UDP listener and unit tests**
   - Created `listener.go` (`DefaultMaxPacketBytes = 65535`, `DefaultQueueDepth = 4096`, `ratelimit.TargetLimiter`, strict `Config.TenantID` / `Config.SiteID`).
   - Created `netflow_test.go` covering all protocols, LRU/TTL eviction, `flowagg` overflow/port-collapsing, and UDP listener bounds.

## Verification

Command: `cd collectors; go test -v ./internal/netflow/...`
Result: `PASS` (`TestV5AndFlowAgg`, `TestTemplateCacheLRUTTL`, `TestV9Decode`, `TestIPFIXDecode`, `TestSFlowV5Decode`, `TestListenerBounds` — all 6 passed in `0.712s`).

## Deviations from Plan

None - plan executed as written.

## [HUMAN REVIEW] Items

- `collectors/internal/netflow/listener.go`: Security & resource bounds on untrusted UDP ingestion (`MaxPacketBytes = 65535`, `QueueDepth = 4096`, `ratelimit.TargetLimiter`, strict `Config.TenantID` derivation).

## Self-Check: PASSED
