# agent-metrics

## Overview

Rust crate (`agent-metrics` `0.1.0`, edition `2021`) collecting host, process, and service metrics via Win32 APIs (`windows-sys 0.61.2` on Windows only) or `/proc` reads on non-Windows targets (`[Cargo.toml:package]`, `[Cargo.toml:target.'cfg(windows)'.dependencies]`). Exposes optional feature `local-json` (off by default) for loopback HTTP/JSON scraping (`[Cargo.toml:features]`).

## Subdirectories & Boundaries

- [./src/README.md](./src/README.md) — `MetricsSource`, `NativeMetricsSource` (`SysinfoSource`), `CollectedSample`, `HostSnapshot`, `MetricsError`, `self_rss_bytes`, and feature-gated `local_json` (`LocalJsonSource`, `CombinedMetricsSource`, `parse_loopback_http_url`, `fetch_loopback_json`, `parse_json_metrics`).
