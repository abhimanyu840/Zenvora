# Zenvora Agent `unsafe` Code & Transitive Dependency Audit (`AGT-21`)

**Status:** Audited against on-disk implementation and `agent/Cargo.lock`  
**Requirement:** `AGT-21` (Phase 17-01, Decision `D-05`)  
**Scope:** `agent/crates/*` (`agent-buffer`, `agent-core`, `agent-logs`, `agent-metrics`, `agent-transport`) and `agent/Cargo.lock`

---

## 1. First-Party Crate Lint Posture

Every first-party crate in `agent/crates/*` enforces `#![forbid(unsafe_code)]` on Linux and non-Windows targets. On Windows, only `agent-metrics`'s `#[cfg(target_os = "windows")] mod platform` Win32 FFI adapter uses `unsafe`, gated behind `#![cfg_attr(windows, deny(unsafe_code))]` with module-level `#![allow(unsafe_code)]` and explicit `// SAFETY:` invariants on every `unsafe` block and helper.

| Crate | Root / Module File(s) | Lint Attribute | Linux `unsafe` Blocks | Windows `unsafe` Items |
|---|---|---|---|---|
| `agent-buffer` | `agent/crates/agent-buffer/src/lib.rs:1` | `#![forbid(unsafe_code)]` | 0 | 0 |
| `agent-core` | `agent/crates/agent-core/src/{lib.rs,main.rs,checks.rs,updater.rs}:1` | `#![forbid(unsafe_code)]` | 0 | 0 |
| `agent-logs` | `agent/crates/agent-logs/src/lib.rs:1` | `#![forbid(unsafe_code)]` | 0 | 0 |
| `agent-transport` | `agent/crates/agent-transport/src/lib.rs:1` | `#![forbid(unsafe_code)]` | 0 | 0 |
| `agent-metrics` | `agent/crates/agent-metrics/src/lib.rs:1-2` | `#![cfg_attr(not(windows), forbid(unsafe_code))]`, `#![cfg_attr(windows, deny(unsafe_code))]` | 0 (`/proc/*` safe Rust I/O) | 20 `unsafe { ... }` blocks + 1 `unsafe fn wide_ptr_to_string` in `mod platform` (`lines 52-527`) |

### Windows FFI `// SAFETY:` Inventory (`agent/crates/agent-metrics/src/lib.rs`)

All Win32 FFI calls are isolated inside `#[cfg(target_os = "windows")] mod platform`:

- **Handle lifecycle (`HandleGuard::drop`, line 107):** Calls `CloseHandle(self.0)` only when `self.0 != INVALID_HANDLE_VALUE && !self.0.is_null()`.
- **Process enumeration & memory (`enumerate_processes`, `query_process_rss`, lines 221-306):** `CreateToolhelp32Snapshot`, `Process32FirstW`, `Process32NextW`, `OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, ...)`, and `GetProcessMemoryInfo` with `dwSize` / `cb` initialized via `size_of` and handles wrapped in `HandleGuard`.
- **Service enumeration (`enumerate_services`, `wide_ptr_to_string`, lines 316-419):** Two-pass `OpenSCManagerW` + `EnumServicesStatusExW` sizing, bounded `std::slice::from_raw_parts` over `count = (services_returned as usize).min(buf.len() / elem_size)`, null-checked `entry.lpServiceName` read via `wide_ptr_to_string`, and `CloseServiceHandle(scm)` cleanup on all paths.
- **CPU, memory, and disk (`read_cpu_times`, `read_memory_utilization`, `read_fixed_disk_space`, lines 427-495):** Stack-allocated `FILETIME` / `MEMORYSTATUSEX` (`dwLength` initialized) / 4-element NUL-terminated UTF-16 drive root `[u16; 4]` passed to `GetSystemTimes`, `GlobalMemoryStatusEx`, `GetLogicalDrives`, `GetDriveTypeW`, and `GetDiskFreeSpaceExW`.
- **Network octets (`read_net_octets`, lines 502-525):** `GetIfTable2(&mut table)` followed by null check, bounded `std::slice::from_raw_parts((*table).Table.as_ptr(), (*table).NumEntries as usize)`, and unconditional `FreeMibTable(table.cast())`.

---

## 2. Transitive Dependency `unsafe` Inventory (`agent/Cargo.lock`)

Transitive `unsafe` usage in the compiled agent binary comes from well-audited ecosystem crates pinned in `agent/Cargo.lock`:

| Crate | Version (`agent/Cargo.lock`) | Purpose in Agent | `unsafe` Surface & Rationale |
|---|---|---|---|
| `ring` | `0.17.14` | Ed25519 update/check signature verification (`SEC-15`), TLS crypto via `rustls`/`tonic` | Constant-time C/assembly cryptographic primitives (`*ring_core_*` FFI); replaces pure-Rust/OpenSSL C stack |
| `rusqlite` / `libsqlite3-sys` | `0.43.0` / `0.40.0` | Bounded on-disk SQLite queue (`agent-buffer`) | C FFI bindings to bundled/system SQLite3; parameterized queries only (`params![]`), bounded `max_rows` / `max_bytes` |
| `tokio` | `1.54.1` | `current_thread` async runtime, timers, signals, process spawning | Lock-free task scheduling, intrusive waker lists, and OS I/O driver integration |
| `mio` / `socket2` / `libc` | `1.2.5` / `0.6.5` / `0.2.191` | Non-blocking sockets and POSIX syscall bindings (Linux/Unix) | Thin OS syscall / socket FFI wrappers used by `tokio` and `tonic` |
| `windows-sys` | `0.52.0`, `0.61.2` | Win32 API bindings (`agent-metrics` on Windows, `tokio`/`mio` on Windows) | Raw `extern "system"` FFI declarations; zero hand-written wrappers in `agent/` |
| `rustls` / `rustls-webpki` | `0.23.48` / `0.103.17` | mTLS client transport (`tonic` `tls-ring`, optional `http` sink) | Memory-safe TLS 1.2/1.3 state machine; delegates low-level crypto to `ring` |
| `wasmi` (optional) | `2.0.5` | Optional `wasm-checks` feature for signed WASM checks | Sandboxed WebAssembly interpreter (optional feature, disabled in default build) |

---

## 3. CI Enforcement Gates

1. **Compile-time lint:** `#![forbid(unsafe_code)]` on `agent-buffer`, `agent-core`, `agent-logs`, `agent-transport`, and `#![cfg_attr(not(windows), forbid(unsafe_code))]` on `agent-metrics` ensure any accidental `unsafe` block in first-party Linux agent code fails `cargo check` / `cargo clippy --all-targets -- -D warnings`.
2. **Clippy & formatting:** `.github/workflows/ci.yml` runs `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings`, and `cargo test --workspace` on Linux (`x86_64` and `aarch64`) and Windows.
3. **Vulnerability & dependency audit:** `make audit` / CI runs `cargo audit` against `agent/Cargo.lock` to flag known CVEs (including memory-safety advisories) in transitive dependencies.
