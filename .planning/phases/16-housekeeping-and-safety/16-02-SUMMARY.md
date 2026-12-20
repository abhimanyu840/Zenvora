---
phase: 16-housekeeping-and-safety
plan: "02"
subsystem: security
tags: [rust, sec-11, sec-12, sec-13, sec-14, sec-15, ed25519, rustls, scram-sha-256, ssrf, cel-go]

requires:
  - phase: 15-agent-local-json-e2e
    provides: Agent checks, dev-lab DB sinks, restapi SSRF collector, and cel-go mapper
provides:
  - SEC-11/SEC-12 dev-lab DB sink isolation with SCRAM-SHA-256 + TLS (rustls) enforcement
  - SEC-15 Ed25519 signature verification on server-pushed PullConfig exec/WASM checks
  - SEC-13 IPv6/IPv4-mapped/redirect edge-case SSRF tests
  - docs/security/phase13-14-sandbox-design.md security design & audit record
affects: [phase-17, agent-core, agent-transport, collectors, mapper]

tech-stack:
  added: []
  patterns:
    - "Postgres sink SSLRequest + tokio-rustls TLS handshake (loopback-only sslmode=disable)"
    - "PullConfig exec/WASM manifest Ed25519 verification prior to ETag update"

key-files:
  created:
    - docs/security/phase13-14-sandbox-design.md
  modified:
    - agent/crates/agent-transport/Cargo.toml
    - agent/crates/agent-transport/src/postgres.rs
    - agent/crates/agent-core/src/checks.rs
    - agent/crates/agent-core/src/main.rs
    - collectors/internal/restapi/ssrf_auth_test.go

key-decisions:
  - "Kept clickhouse-http and postgres sinks isolated behind non-default dev-lab feature + release-build refusal + --unsafe-dev-lab-db-sink flag, and added mandatory TLS (SSLRequest + tokio-rustls) for non-loopback Postgres hosts."
  - "Enforced verify_pull_config_checks in RemoteConfigPoller::poll before updating current_etag so unsigned or invalidly signed exec/WASM configs are rejected."

patterns-established:
  - "SEC-12: Non-loopback Postgres connections require TLS + SCRAM-SHA-256 (MD5 and plaintext non-loopback rejected)."
  - "SEC-15: Server-pushed PullConfig exec/WASM checks fail closed without valid Ed25519 signature and trusted public key."

requirements-completed: [SEC-11, SEC-12, SEC-13, SEC-14, SEC-15]

duration: 7min
completed: 2026-12-18
status: complete
---

# Phase 16 Plan 02: Direct DB Sink Isolation, Signed Configs & Sandbox Design Summary

**Enforced `SEC-12` TLS (`SSLRequest` + `rustls`) on the `dev-lab` Postgres sink, wired `SEC-15` Ed25519 `PullConfig` check verification, added IPv6/redirect `SEC-13` SSRF tests, and authored `docs/security/phase13-14-sandbox-design.md`.**

## Performance

- **Duration:** ~7 min
- **Completed:** 2026-12-18T03:29:39+05:30
- **Tasks:** 3
- **Files modified:** 6 (5 modified, 1 created)

## Accomplishments
- Audited `SEC-11` / `SEC-12` in `agent-core` and `agent-transport`, added `dev_lab_sinks_require_explicit_unsafe_flag` unit test, enabled `tokio-rustls`/`rustls`/`rustls-pki-types` on `postgres` feature, and implemented `sslmode` parsing + `SSLRequest` + TLS handshake in `postgres.rs` with `postgres_sink_requires_tls_for_non_loopback_and_rejects_ssl_refusal`.
- Audited `SEC-15`, implemented `verify_pull_config_checks` in `agent/crates/agent-core/src/checks.rs`, wired it into `RemoteConfigPoller::poll` in `main.rs`, and added `unsigned_exec_and_wasm_pull_config_checks_are_rejected` and `unsigned_wasm_check_is_rejected`.
- Audited `collectors/internal/restapi/` (`SEC-13`) and `mapper/` (`SEC-14`), added IPv6 loopback (`[::1]`), IPv4-mapped IPv6 metadata (`[::ffff:169.254.169.254]`), and `MaxRedirects` exceeded tests in `ssrf_auth_test.go`, and wrote `docs/security/phase13-14-sandbox-design.md`.
- Verified `cargo test --workspace` (25 passed), `cargo clippy --all-targets -- -D warnings` (clean), `cargo test -p agent-transport --features postgres` (7/7), `cargo test -p agent-core --features wasm-checks` (11/11), `scripts\check-agent-footprint.ps1` (`2.74 MB` release binary, `7.8 MB` idle `WorkingSet64`), and `go test ./...` in `mapper/` and `collectors/` (all ok).
- Obtained human sign-off on `SEC-11`, `SEC-12`, `SEC-13/14`, and `SEC-15`.

## Task Commits

No `git commit` was run (preserving uncommitted Phases 42–53 working-tree state per human review approval).

## Files Created/Modified
- `agent/crates/agent-transport/Cargo.toml` - Enabled TLS deps (`tokio-rustls`, `rustls`, `rustls-pki-types`) on `postgres` feature
- `agent/crates/agent-transport/src/postgres.rs` - Added `sslmode` validation, `ca_cert_path`, `SSLRequest` + `rustls` TLS handshake, and TLS rejection tests
- `agent/crates/agent-core/src/checks.rs` - Added `verify_pull_config_checks` and unsigned exec/WASM rejection tests
- `agent/crates/agent-core/src/main.rs` - Wired `ca_cert_path` and `verify_pull_config_checks` in `RemoteConfigPoller::poll`, plus `dev_lab_sinks_require_explicit_unsafe_flag` test
- `collectors/internal/restapi/ssrf_auth_test.go` - Added IPv6 loopback, IPv4-mapped IPv6 metadata, and `MaxRedirects` tests
- `docs/security/phase13-14-sandbox-design.md` - Documented audited `SEC-13` and `SEC-14` sandbox architecture with `path:line` citations

## Decisions Made
- Retained `dev-lab` DB sinks behind non-default feature + release refusal + `--unsafe-dev-lab-db-sink` flag and hardened `postgres.rs` with mandatory TLS for non-loopback hosts.

## Deviations from Plan
None — all 3 tasks executed and verified as planned.

## Issues Encountered
None.

## User Setup Required
None - no external service configuration required.

## Next Phase Readiness
- `SEC-11..15` verified and human-approved; ready for Phase 16 verification (`16-VERIFICATION.md`).

---
*Phase: 16-housekeeping-and-safety*
*Completed: 2026-12-18*
