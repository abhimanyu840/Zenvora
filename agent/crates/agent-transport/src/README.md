# agent-transport/src

## Overview

mTLS gRPC client, protobuf bindings, and pluggable `OutputSink` implementations for the Zenvora host agent. Enforces `#![forbid(unsafe_code)]` at `[lib.rs:1]`. Supports native gRPC, rotating NDJSON file, RFC 5424 syslog (UDP/TCP), HTTP/HTTPS JSON, OTLP/HTTP protobuf, Prometheus remote-write (Snappy protobuf), and Kafka sinks behind Cargo feature flags.

## Interface

- `[lib.rs:proto]` — Generated `tonic`/`prost` client and message types from `zenvora.ingest.v1`.
- `[lib.rs:MtlsConfig]` — mTLS endpoint, domain name, CA/cert/key PEM paths, and timeouts (`new` defaults both `connect_timeout` and `request_timeout` to `5s`).
- `[lib.rs:TransportError]` — Error enum (`Io`, `TonicTransport`, `TonicStatus`).
- `[lib.rs:MtlsIngestClient]` — gRPC ingest client (`connect`, `from_channel`, `ingest_batch`).
- `[lib.rs:PulledConfig]`, `[lib.rs:ConfigClient]`, `[lib.rs:build_pull_config_request]`, `[lib.rs:parse_pull_config_response]` — Remote configuration polling client and request/response helpers (`schema_version: 1`).
- `[sink.rs:SinkFuture]`, `[sink.rs:OutputSink]` — Core sink trait (`Send + Sync`) with `dest_id(&self) -> &str` and `send_batch(&mut self, batch_id, envelope) -> SinkFuture<'_>`.
- `[sink.rs:NativeGrpcSink]` (`native-grpc` feature) — `OutputSink` backed by `MtlsIngestClient` plus `poll_remote_config`.
- `[sink.rs:FileSinkConfig]`, `[sink.rs:FileSink]` (`file` feature) — Rotating NDJSON file sink.
- `[sink.rs:SyslogSinkConfig]`, `[sink.rs:SyslogSink]` (`syslog` feature) — RFC 5424 UDP/TCP syslog sink (`format_rfc5424`, default `priority = 134`, `app_name = "zenvora"`).
- `[sink.rs:ParsedHttpUrl]`, `[sink.rs:parse_http_url]`, `[sink.rs:http_post_bytes]`, `[sink.rs:HttpSinkConfig]`, `[sink.rs:HttpSink]` (`http` feature) — Shared HTTP/1.1 + `rustls` POST helper and JSON HTTP sink.
- `[sink.rs:envelope_to_ndjson]`, `[sink.rs:push_json_escaped]` — Always-compiled JSON/NDJSON envelope serializer and string escaper.
- `[otlp.rs:OtlpSinkConfig]`, `[otlp.rs:OtlpSink]`, `[otlp.rs:envelope_to_otlp_metrics]`, `[otlp.rs:envelope_to_otlp_logs]` (`otlp` feature) — OTLP/HTTP protobuf exporter (`/v1/metrics`, `/v1/logs`).
- `[prom_remote_write.rs:PromLabel]`, `[prom_remote_write.rs:PromSample]`, `[prom_remote_write.rs:PromTimeSeries]`, `[prom_remote_write.rs:PromWriteRequest]`, `[prom_remote_write.rs:PromRemoteWriteConfig]`, `[prom_remote_write.rs:PromRemoteWriteSink]`, `[prom_remote_write.rs:encode_prom_write_snappy]` (`prom-remote-write` feature) — Snappy-compressed Prometheus remote-write protobuf exporter.
- `[kafka.rs:KafkaSinkConfig]`, `[kafka.rs:KafkaSink]` (`kafka` feature) — `rskafka` producer sink (`new`, `build_record`, `impl OutputSink`).

## Invariants

- `#![forbid(unsafe_code)]` forbids unsafe Rust across the entire crate `[lib.rs:1]`.
- `connect_mtls_channel` configures mutual TLS with the provided CA cert, client cert/key identity, `domain_name`, `connect_timeout`, and `request_timeout` `[lib.rs:connect_mtls_channel]`.
- `parse_pull_config_response` returns `None` when `resp.unchanged` is true `[lib.rs:parse_pull_config_response]`.
- `NativeGrpcSink::send_batch` and `KafkaSink::send_batch` drop their cached client on send failure so the next attempt reconnects `[sink.rs:NativeGrpcSink::send_batch]`, `[kafka.rs:KafkaSink::send_batch]`.
- `FileSink::new` rejects `max_file_bytes == 0`; `write_ndjson` rotates `.1`..`.N` (or truncates when `max_rotated_files == 0`) when `current_len > 0 && current_len + bytes.len() > max_file_bytes` `[sink.rs:FileSink::new]`, `[sink.rs:FileSink::write_ndjson]`, `[sink.rs:rotate_file]`.
- `SyslogSink::new` rejects blank `addr` `[sink.rs:SyslogSink::new]`.
- `parse_http_url` accepts only `http://` and `https://` with a non-empty host (default ports `80`/`443`); `http_post_bytes` returns `Err` for non-2xx responses `[sink.rs:parse_http_url]`, `[sink.rs:http_post_bytes]`.
- `envelope_to_ndjson`, `envelope_to_otlp_metrics`, and `encode_prom_write_snappy` substitute `0.0` for non-finite metric values `[sink.rs:envelope_to_ndjson]`, `[otlp.rs:envelope_to_otlp_metrics]`, `[prom_remote_write.rs:encode_prom_write_snappy]`.
- `OtlpSink::send_batch` routes `Payload::Logs` to `/v1/logs` and all other payloads to `/v1/metrics` as `application/x-protobuf` `[otlp.rs:OtlpSink::send_batch]`.
- `encode_prom_write_snappy` replaces `.` with `_` in `__name__`, attaches `tenant_id` and `host_id` labels, sorts labels lexicographically by `name`, and Snappy-compresses the protobuf payload; `PromRemoteWriteSink` sends `Content-Encoding: snappy` and `X-Prometheus-Remote-Write-Version: 0.1.0` `[prom_remote_write.rs:encode_prom_write_snappy]`, `[prom_remote_write.rs:PromRemoteWriteSink::send_batch]`.
- `KafkaSink::new` rejects empty `brokers` or blank `topic`; `build_record` sets record key to `host_id` and header `"tenant_id"` to `tenant_id` and produces with `Compression::NoCompression` `[kafka.rs:KafkaSink::new]`, `[kafka.rs:KafkaSink::build_record]`, `[kafka.rs:KafkaSink::send_batch]`.
- Note: `impl Default for FileSinkConfig` at `[sink.rs:102]` lacks `#[cfg(feature = "file")]` even though `struct FileSinkConfig` at `[sink.rs:93]` is gated by it.

## Side Effects

- Reads PEM certificate and key files from disk (`std::fs::read`) `[lib.rs:connect_mtls_channel]`, `[sink.rs:http_post_bytes]`.
- Opens outbound network connections and transmits data via mTLS gRPC (`tonic`), HTTP/HTTPS (`hyper`/`tokio-rustls`, spawning a connection driver via `tokio::spawn`), TCP/UDP syslog (`tokio::net`), and Kafka (`rskafka`) `[lib.rs:connect_mtls_channel]`, `[sink.rs:http_post_bytes]`, `[sink.rs:SyslogSink::send_batch]`, `[kafka.rs:KafkaSink::send_batch]`.
- Creates parent directories, appends/flushes NDJSON output, and rotates/renames/deletes rotated files on disk `[sink.rs:FileSink::new]`, `[sink.rs:FileSink::write_ndjson]`, `[sink.rs:rotate_file]`.
- Mutates internal client handles and `current_etag` state on `NativeGrpcSink` and `KafkaSink` `[sink.rs:NativeGrpcSink::poll_remote_config]`, `[sink.rs:NativeGrpcSink::send_batch]`, `[kafka.rs:KafkaSink::send_batch]`.

## Verification

- Windows: `cd agent; cargo test --workspace`
- Linux/CI: `cd agent && cargo test --workspace`
