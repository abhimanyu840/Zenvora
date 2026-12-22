# agent-logs/src

## Overview

Allowlisted, rotation-aware log file tailer for the Zenvora host agent. Enforces `#![forbid(unsafe_code)]` at `[lib.rs:1]`, persists byte offsets and file identity via an `OffsetStore` abstraction implemented for `agent-buffer`, handles Windows shared-read file locking, skips partial trailing lines, and infers `LogSeverity` from line text.

## Interface

- `[lib.rs:LogSeverity]` — Severity enum (`Unspecified = 0`, `Trace = 1`, `Debug = 2`, `Info = 3`, `Warn = 4`, `Error = 5`, `Fatal = 6`).
- `[lib.rs:LogRecord]` — Emitted log entry (`timestamp_ms: i64`, `severity: LogSeverity`, `source: String`, `body: String`, `attributes: HashMap<String, String>`).
- `[lib.rs:LogTailerConfig]` — Tailer settings (`allowed_log_roots: Vec<PathBuf>`, `max_lines_per_tick: usize`, `max_line_bytes: usize`); `Default` sets `max_lines_per_tick = 256` and `max_line_bytes = 16 * 1024`.
- `[lib.rs:LogTailError]` — Error enum (`Io`, `Buffer`, `PathOutsideAllowedRoots(PathBuf)`, `NoAllowedRootsConfigured`); implements `Display`, `std::error::Error`, and `From` for `std::io::Error` and `BufferError`.
- `[lib.rs:OffsetStore]` — Persistence trait (`get_offset`, `upsert_offset`), implemented for `agent_buffer::BoundedSqliteBuffer` and `agent_buffer::LogOffsetStore`.
- `[lib.rs:LogTailer]` — Stateful tailer constructed with `new(config)`, exposing `validate_path(path)` and `tail_once(targets, store)`.
- `[lib.rs:resolve_start_offset]` — Computes starting byte offset from optional saved `LogOffset`, current file ID, and current file length.

## Invariants

- `#![forbid(unsafe_code)]` forbids unsafe Rust across the entire crate `[lib.rs:1]`.
- `LogTailer::new` rejects empty `allowed_log_roots` or configurations where no root can be canonicalized (`LogTailError::NoAllowedRootsConfigured`); clamps `max_lines_per_tick >= 1` and `max_line_bytes >= 128` `[lib.rs:LogTailer::new]`.
- `validate_path` canonicalizes candidate paths and requires `canonical.starts_with(root)` for at least one canonical allowed root, otherwise returning `LogTailError::PathOutsideAllowedRoots` `[lib.rs:LogTailer::validate_path]`.
- Trailing partial lines without `\n` do not advance `new_offset` and are withheld until completed `[lib.rs:LogTailer::tail_file]`.
- Lines longer than `max_line_bytes` are truncated while `new_offset` advances by the full `bytes_read`; trailing `\n`/`\r` bytes are stripped and empty lines are skipped `[lib.rs:LogTailer::tail_file]`.
- `resolve_start_offset` resets to `0` on truncation (`current_len < prev.byte_offset`) or file-ID mismatch (rotation), treating `"pending"` IDs on either side as non-rotated `[lib.rs:resolve_start_offset]`, `[lib.rs:is_rotated]`.
- File identity uses `"{dev}:{ino}"` on Unix and an FNV-1a 64-bit hash of the first 256 bytes (`"hdr:{hash:016x}"`, or `"pending"` when length `< 256`) on non-Unix `[lib.rs:compute_file_id]`, `[lib.rs:fnv1a_64]`.
- On Windows, log files are opened with `share_mode(0x7)` (`FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE`) `[lib.rs:open_shared_read]`.
- `infer_severity` matches uppercased substrings in precedence order: `FATAL`/`PANIC` -> `Fatal`, `ERROR`/`ERR ` -> `Error`, `WARN` -> `Warn`, `DEBUG` -> `Debug`, `TRACE` -> `Trace`, otherwise `Info` `[lib.rs:infer_severity]`.

## Side Effects

- Canonicalizes directory and target paths on the filesystem (`std::fs::canonicalize`) `[lib.rs:LogTailer::new]`, `[lib.rs:LogTailer::validate_path]`.
- Opens, inspects metadata of, seeks, and reads log files from disk `[lib.rs:LogTailer::tail_file]`, `[lib.rs:open_shared_read]`, `[lib.rs:compute_file_id]`.
- Reads and upserts cursor state in the caller-supplied `OffsetStore` `[lib.rs:LogTailer::tail_file]`.
- Reads `SystemTime::now()` to populate `LogRecord::timestamp_ms` and `LogOffset::updated_at` `[lib.rs:now_millis]`.

## Verification

- Windows: `cd agent; cargo test --workspace`
- Linux/CI: `cd agent && cargo test --workspace`
