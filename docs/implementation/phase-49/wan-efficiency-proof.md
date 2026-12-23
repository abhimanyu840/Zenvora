# Phase 49 / Phase 57 WAN Efficiency Proof

**Baseline commit:** `e4cd2d8` (`feat(phase-56): implement storage recovery, bounded reads, schema compat, and ops diagnostics [HUMAN REVIEW]`)
**Generated at:** `2026-12-23T22:04:09Z` (`CONTRACT_TESTED`) / `2026-12-23T22:04:38Z` (`SIMULATED`)
**Tooling:** `collectors/cmd/wan-bench` wrapping shared `collectors/internal/wanbench` and production `collectors/internal/netflow.FlowBatchToEnvelope`
**Dependencies added:** None (`collectors/go.mod` and `collectors/go.sum` unchanged; stdlib `compress/gzip` only)

## Evidence Labels & Scope

| Mode | Evidence Label | Status | Notes |
| --- | --- | --- | --- |
| Local production path (no fault injection) | `CONTRACT_TESTED` | `PASS` | `ai-workspace/scratch/wan-bench.json` |
| In-process 50 ms RTT / 5% loss injector on `sitebuf.FlushWithRetry` | `SIMULATED` | `PASS` | `ai-workspace/scratch/wan-bench-simulated.json` |
| Linux kernel `tc netem` WAN impairment | `DEFERRED_TO_REAL_SERVER_VALIDATION` | Deferred | Not executed on Windows 11 workstation |

## Corpus Parameters

- **PRNG seed:** `20261224` (`math/rand/v2` PCG, deterministic)
- **NetFlow input records:** `100,000` (`4` exporters, `250` source IPs, `50` destination IPs, `8` service ports, `70%` skewed ephemeral ports `40000..40015`, `30%` `32768..52767`, `10s` window)
- **SNMP trap input count:** `10,000` (`1,000` paired `link_down`/`link_up` clear/recovery transitions + `9,000` repeated `link_down` alerts across `20` interfaces over real loopback UDP to `snmptrap.Listener`)
- **Compression:** `sitebuf` `zsb1FlagGzip` (`gzip.DefaultCompression`)
- **Max chunk size:** `netflow.DefaultFlowChunkBytes` (`2,097,152` bytes / `2 MiB`)
- **Max temporary `sitebuf` size:** `67,108,864` bytes (`64 MiB`, cleaned up after run)

## 3-Ratio Decomposed WAN Reduction (NetFlow Path)

All measurements exercise the identical production path: `netflow.FlowRecord` -> `netflow.Aggregator` -> `netflow.FlowBatchToEnvelope` -> `proto.Marshal` -> `sitebuf.DiskBuffer.EnqueueWithMeta` (ZSB1 + gzip) -> `sitebuf.DiskBuffer.FlushWithRetry` -> `proto.Unmarshal`.

| Metric | `CONTRACT_TESTED` | `SIMULATED` (50 ms RTT / 5% loss) | Definition |
| --- | ---: | ---: | --- |
| `flow_records_in` | `100,000` | `100,000` | Raw NetFlow records fed to `flowagg` |
| `flow_records_out` | `99,295` | `99,295` | Aggregated records flushed from `flowagg` |
| `flow_overflowed` | `0` | `0` | Overflow bucket count |
| `flow_collapsed_ports` | `19,785` | `19,785` | Ephemeral ports collapsed at `>= 80%` occupancy |
| `flow_envelopes` | `20` | `20` | Chunked `ingestv1.Envelope` messages (`<= 2 MiB`) |
| `flow_decoded_events` | `99,295` | `99,295` | Verified `proto.Unmarshal` event count (`100%` match) |
| `max_aggregation_delay_ms` | `70.183` | `67.723` | Wall-clock `Add` + `Flush` duration for 100k records |
| `raw_json_bytes` | `41,599,503` | `41,599,503` | `json.Marshal` of unaggregated `[]netflow.FlowRecord` |
| `flowagg_heuristic_bytes_in` | `12,538,700` | `12,538,700` | `flowagg.Stats().RawBytesIn` (`flowagg.go:114`) |
| `flowagg_heuristic_bytes_out` | `11,457,341` | `11,457,341` | `flowagg.Stats().AggregatedBytesOut` (`flowagg.go:120`) |
| `protobuf_bytes` | `41,043,803` | `41,043,803` | Sum of `proto.Marshal(ingestv1.Envelope)` bytes |
| `sitebuf_flow_bytes` | `4,766,348` | `4,764,733` | Actual on-disk ZSB1 + gzip `sitebuf` bytes |
| **`tuple_collapse_ratio`** | **`1.0071x`** | **`1.0071x`** | `RecordsIn / max(1, RecordsOut)` |
| **`encoding_overhead_ratio`** | **`3.5823x`** | **`3.5823x`** | `protobuf_bytes / flowagg_heuristic_bytes_out` |
| **`gzip_compression_ratio`** | **`8.6112x`** | **`8.6141x`** | `protobuf_bytes / sitebuf_flow_bytes` |
| **`end_to_end_ratio`** | **`8.7278x`** | **`8.7307x`** | `raw_json_bytes / sitebuf_flow_bytes` |

### Key Architectural Observation

`encoding_overhead_ratio = 3.5823x` confirms why byte reduction **must** be decomposed instead of citing `flowagg`'s heuristic byte counter alone: `netflow.FlowBatchToEnvelope` emits each aggregated flow as an `ingestv1.EventRecord` carrying both a formatted `Summary` string and a 14-entry `Attributes` map (`collectors/internal/netflow/envelope.go`). Gzip at the `sitebuf` layer (`8.61x`) recovers that redundancy and yields **`8.73x` end-to-end reduction** relative to raw JSON (`41.60 MiB` -> `4.77 MiB`). Minor `1,615`-byte variance in `sitebuf_flow_bytes` between runs (`4,766,348` vs `4,764,733`) is expected from wall-clock `SentAt`/`Timestamp` nanosecond strings embedded in each envelope.

### O(N^2) Hot-Path Fix Found During Benchmarking

While executing the 100k-flow proof, `FlowBatchToEnvelope` initially hung past `120s` because it called `proto.Size(cur)` on every record inside the growing chunk slice (`O(N^2)`). Replacing per-record full-envelope sizing with incremental `protowire.SizeVarint` + `proto.Size(rec)` tracking (checking exact `proto.Size(cur)` only near the chunk boundary) preserved identical `<= maxChunkBytes` guarantees and reduced full 100k-flow + 10k-trap execution to `24s` (`CONTRACT_TESTED`) and `14s` (`SIMULATED`).

## SNMP Clear / Recovery Preservation

| Counter | `CONTRACT_TESTED` | `SIMULATED` |
| --- | ---: | ---: |
| `traps_sent` | `10,000` | `10,000` |
| `traps_received` | `10,000` | `10,000` |
| `traps_enqueued` | `2,020` | `2,020` |
| `traps_dropped_rate_limit` | `0` | `0` |
| `traps_dropped_queue` | `0` | `0` |
| `traps_transport_dup_suppressed` | `0` | `0` |
| `traps_repeated_aggregated` | `7,980` | `7,980` |
| `traps_clear_bypassed` | `1,000` | `1,000` |
| **`clear_recovery_pairs_in`** | **`1,000`** | **`1,000`** |
| **`clear_recovery_pairs_out`** | **`1,000`** | **`1,000`** |
| `sitebuf_trap_bytes` | `699,826` | `703,233` |
| `trap_decoded_events` | `2,020` | `2,020` |

**Result:** `0` dropped clear/recovery pairs (`1,000 == 1,000`), with `7,980` repeated `link_down` traps aggregated into `20` interface entries.

## `sitebuf` `BufferStats` & WAN Replay Counters

| Field | `CONTRACT_TESTED` | `SIMULATED` |
| --- | ---: | ---: |
| `buffer_stats.depth` (pre-flush) | `20` | `20` |
| `buffer_stats.total_bytes` (pre-flush) | `4,766,348` | `4,764,733` |
| `buffer_stats.dropped_records` | `0` | `0` |
| `buffer_stats.evicted_count` | `0` | `0` |
| `buffer_stats.global_full_no_victim` | `0` | `0` |
| `buffer_stats.corrupt_records` | `0` | `0` |
| `buffer_stats.backpressured` | `false` | `false` |
| `buffer_stats_after_flush.depth` | `0` | `0` |
| `buffer_stats_after_flush.total_bytes` | `0` | `0` |
| `buffer_stats_after_flush.replay_rate` (envelopes/s) | `24.58` | `11.26` |
| `simulated_rtt_ms` | `0` | `50` |
| `simulated_loss_pct` | `0` | `5` |
| `replay_attempts` | `20` | `21` |
| `replay_injected_loss` | `0` | `1` |
| `replay_retries` | `0` | `1` |
| `replay_envelopes_ok` | `20` | `20` |
| `replay_elapsed_ms` | `813.612` | `1776.57` |

## Exact Commands & Verification Output

```powershell
# Unit/contract tests + go vet
go -C collectors test -v -count=1 ./cmd/collectors ./internal/wanbench ./internal/netflow ./internal/sitebuf
go -C collectors vet ./...

# CONTRACT_TESTED run
go -C collectors run ./cmd/wan-bench -flows 100000 -traps 10000 -seed 20261224 -gzip=true -json-out ..\ai-workspace\scratch\wan-bench.json

# SIMULATED run (50ms RTT / 5% loss)
go -C collectors run ./cmd/wan-bench -flows 100000 -traps 10000 -seed 20261224 -gzip=true -simulate-wan -json-out ..\ai-workspace\scratch\wan-bench-simulated.json
```

Observed test results:
- `collectors/cmd/collectors`: `PASS` (`0.264s`, 7/7 tests including `TestFlowBatchToEnvelopeSitebufRoundTrip`)
- `collectors/internal/wanbench`: `PASS` (`1.492s`, 2/2 tests)
- `collectors/internal/netflow`: `PASS` (`0.169s`, 8/8 tests)
- `collectors/internal/sitebuf`: `PASS` (`0.536s`, 13/13 tests)
- `go -C collectors vet ./...`: exit `0`
