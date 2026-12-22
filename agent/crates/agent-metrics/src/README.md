# agent-metrics/src

## Overview

Native host metrics collection for the Zenvora agent using direct Win32 API calls on Windows and `/proc` reads on non-Windows targets, plus an opt-in (`local-json` feature) zero-dependency loopback-only HTTP/JSON metrics puller (`local_json.rs`). Non-Windows builds enforce `#![forbid(unsafe_code)]`; Windows applies `#![deny(unsafe_code)]` at the crate root and scopes `#![allow(unsafe_code)]` solely to the private `platform` Win32 FFI module.

## Interface

- `[lib.rs:CollectedSample]` — Single metric observation (`metric_name: String`, `unit: String`, `value: f64`, `timestamp_ms: i64`, `labels: HashMap<String, String>`).
- `[lib.rs:MetricsError]` — Error enum (`ClockError(String)`, `CollectionError(String)`); implements `Display` and `std::error::Error`.
- `[lib.rs:MetricsSource]` — Collection trait (`Send`) with `collect(&mut self) -> Result<Vec<CollectedSample>, MetricsError>`.
- `[lib.rs:HostSnapshot]` — Raw platform snapshot (`cpu_pct`, `mem_pct`, `disk_used_pct`, `disk_free_bytes`, `disk_total_bytes`, `net_rx_bytes_per_sec`, `net_tx_bytes_per_sec`, `load_1m`).
- `[lib.rs:NativeMetricsSource]` (aliased as `[lib.rs:SysinfoSource]`) — Implements `Default` and `MetricsSource`; exposes `new()`, `with_process_interval_ticks(ticks)`, `with_process_and_service_config(top_n_processes, watched_services)`, and `collect_process_and_service_metrics(timestamp_ms)`.
- `[lib.rs:self_rss_bytes]` — Returns the current agent process RSS in bytes (`Option<u64>`).
- `[local_json.rs:MAX_RESPONSE_BYTES]`, `[local_json.rs:MAX_JSON_DEPTH]`, `[local_json.rs:MAX_SAMPLES_PER_ENDPOINT]` (`local-json` feature) — Hard caps: `1 MiB` decoded response, nesting depth `8`, `256` samples per endpoint.
- `[local_json.rs:LocalJsonTarget]`, `[local_json.rs:parse_loopback_http_url]`, `[local_json.rs:fetch_loopback_json]`, `[local_json.rs:parse_json_metrics]` (`local-json` feature) — Loopback URL validation, HTTP/1.1 fetch (supporting chunked encoding), and bounded JSON leaf flattener.
- `[local_json.rs:LocalJsonSource]`, `[local_json.rs:CombinedMetricsSource]` (`local-json` feature) — `MetricsSource` implementations for polling loopback JSON targets and combining two `MetricsSource`s.

## Invariants

- Crate enforces `#![cfg_attr(not(windows), forbid(unsafe_code))]` and `#![cfg_attr(windows, deny(unsafe_code))]`; `unsafe` is confined to Windows `mod platform` Win32 FFI calls, with `HandleGuard` closing handles on drop `[lib.rs:1-2]`, `[lib.rs:54-55]`, `[lib.rs:platform::HandleGuard]`.
- CPU, memory, and (Windows) disk utilization percentages are clamped to `0.0..=100.0`; disk metrics are omitted when `disk_total_bytes == 0` `[lib.rs:platform::PlatformSource::sample_host_metrics]`, `[lib.rs:platform::PlatformSource::sample_cpu_and_memory]`, `[lib.rs:platform::read_memory_utilization]`, `[lib.rs:platform::read_proc_meminfo]`.
- Network RX/TX byte rates exclude loopback interfaces (`IF_TYPE_SOFTWARE_LOOPBACK` on Windows, `"lo"` on non-Windows) and non-up interfaces on Windows (`IfOperStatusUp`) `[lib.rs:platform::read_net_octets]`, `[lib.rs:platform::read_proc_net_dev]`.
- Non-Windows `HostSnapshot` sets `disk_*` fields to `None`; Windows sets `load_1m` to `None` `[lib.rs:platform::PlatformSource::sample_host_metrics]`.
- Non-Windows RSS calculations assume a `4096`-byte page size when reading `/proc/<pid>/statm` and `/proc/self/statm` `[lib.rs:platform::enumerate_proc_processes]`, `[lib.rs:self_rss_bytes]`.
- `NativeMetricsSource` defaults to `top_n_processes = 5` and `process_interval_ticks = 6` (clamped `.max(1)`), emitting process/service metrics on ticks where `tick_counter.is_multiple_of(process_interval_ticks)` `[lib.rs:NativeMetricsSource::new]`, `[lib.rs:NativeMetricsSource::with_process_interval_ticks]`, `[lib.rs:NativeMetricsSource::collect]`.
- `parse_loopback_http_url` permits only `http://`, an explicit non-zero port, and host `127.0.0.1` or `localhost` (rejecting HTTPS and non-loopback hosts) `[local_json.rs:parse_loopback_http_url]`.
- `fetch_loopback_json` connects exclusively to `127.0.0.1:<port>` with 1s connect / 2s I/O timeouts, caps reads at `MAX_RESPONSE_BYTES + 16384`, requires HTTP `200`, supports chunked transfer decoding, and rejects decoded bodies `> MAX_RESPONSE_BYTES` `[local_json.rs:fetch_loopback_json]`, `[local_json.rs:decode_chunked]`.
- `parse_json_metrics` enforces valid UTF-8, `depth <= MAX_JSON_DEPTH` (`8`), finite numeric values, boolean mapping (`true -> 1.0`, `false -> 0.0`), key sanitization, and at most `MAX_SAMPLES_PER_ENDPOINT` (`256`) samples `[local_json.rs:parse_json_metrics]`, `[local_json.rs:JsonScanner::parse_value]`, `[local_json.rs:JsonScanner::parse_number_into_sample]`, `[local_json.rs:push_sample]`, `[local_json.rs:sanitize_segment]`.
- `LocalJsonSource::collect` and `CombinedMetricsSource::collect` ignore per-endpoint or secondary-source errors so the primary metrics source is unaffected `[local_json.rs:LocalJsonSource::collect]`, `[local_json.rs:CombinedMetricsSource::collect]`.

## Side Effects

- On Windows, calls Win32 APIs (`GetSystemTimes`, `GlobalMemoryStatusEx`, `GetLogicalDrives`, `GetDriveTypeW`, `GetDiskFreeSpaceExW`, `GetIfTable2`/`FreeMibTable`, `CreateToolhelp32Snapshot`, `Process32FirstW`, `Process32NextW`, `OpenProcess`, `GetProcessMemoryInfo`, `OpenSCManagerW`, `EnumServicesStatusExW`) `[lib.rs:platform::*]`.
- On non-Windows, reads `/proc/stat`, `/proc/meminfo`, `/proc/loadavg`, `/proc/net/dev`, `/proc`, `/proc/<pid>/statm`, `/proc/<pid>/comm`, and `/proc/self/statm` `[lib.rs:platform::*]`, `[lib.rs:self_rss_bytes]`.
- Reads `SystemTime::now()` and `Instant::now()` for timestamps and rate deltas `[lib.rs:NativeMetricsSource::collect]`, `[lib.rs:platform::PlatformSource::new]`, `[lib.rs:platform::PlatformSource::sample_net_rates]`, `[local_json.rs:LocalJsonSource::collect]`.
- With `local-json` enabled, opens outbound TCP connections to `127.0.0.1:<port>` and sends HTTP/1.1 `GET` requests `[local_json.rs:fetch_loopback_json]`.

## Verification

- Windows: `cd agent; cargo test --workspace`
- Linux/CI: `cd agent && cargo test --workspace`
