# Phase 17: Agent on Linux & Packaging - Context

**Gathered:** 2026-12-18
**Status:** Ready for planning

<domain>
## Phase Boundary

Deliver production-ready Linux and Windows packaging, multi-architecture (`x86_64` + `aarch64`) static `musl` & `glibc` verification, reproducible Linux RSS/CPU competitor benchmarks, hard CI footprint gates (`<= 7 MiB` binary, `<= 10 MiB` idle RSS), canary auto-update with automatic health-check rollback, SQLite disk-full/corruption resilience, agent self-observability over mTLS, fleet rollout ring API/UI integration, `#![forbid(unsafe_code)]` + transitive `unsafe` audit, and complete removal of direct DB sinks from `agent/` (`AGT-10..22`).

</domain>

<decisions>
## Implementation Decisions

### Linux & ARM64 Packaging / Systemd (`AGT-10`, `AGT-11`, `AGT-12`)
- **D-01:** Build static `musl` binaries for both `x86_64-unknown-linux-musl` and `aarch64-unknown-linux-musl` to produce universal `.deb`, `.rpm`, and `.tar.gz` packages, plus `glibc` CI verification across Linux distros.
- **D-02:** Package a hardened `systemd` unit running as a dedicated unprivileged `zenvora-agent` user (`NoNewPrivileges=true`, `ReadOnlyPaths`, minimal capabilities only if required for `/proc` or log reads).
- **D-03:** Windows MSI packaging uses WiX v4 / `cargo-wix` MSI definition built in CI, with Authenticode signing gated behind an optional CI certificate secret (unsigned/test-skipped in PRs, real cert on release tags).

### Direct DB Sinks Removal & `unsafe` Audit (`SEC-11`, `SEC-12`, ROADMAP)
- **D-04:** Delete `postgres.rs`, `clickhouse.rs`, the `dev-lab` feature, and `--unsafe-dev-lab-db-sink` completely from `agent/` so the agent talks exclusively to `gateway/` over mTLS (`:9443`) — **Reversibility:** `costly` — removes all direct DB sink code and CLI flags from `agent/` workspace.
- **D-05:** Enforce `#![forbid(unsafe_code)]` across all crates in `agent/crates/*` and audit/document any `unsafe` usage in transitive dependencies (`the agent's Discretion` on exact CI tooling such as `cargo-geiger` or `cargo audit` + `Cargo.lock` review).

### Canary Auto-Update, Rollback & Fleet Scope (`AGT-15`, `AGT-18`, `AGT-19`)
- **D-06:** Canary auto-update verifies Ed25519-signed update manifests, performs an atomic binary swap with `.bak` backup, and runs a startup health-check window that automatically rolls back to `.bak` on crash or unhealthy exit.
- **D-07:** Agent self-observability metrics (RSS, CPU, SQLite buffer queue depth, drop count, transport errors) are emitted over the existing mTLS gateway telemetry stream with zero extra open listening ports.
- **D-08:** Fleet management (`AGT-19`) adds backend rollout ring (`canary` / `stable` / `pinned`) and canary policy endpoints in `api/` and wires them into the existing `mfe-hosts` views (no new MFE).

### Linux Benchmarks, Resilience & CI Footprint Gate (`AGT-13`, `AGT-14`, `AGT-16`, `AGT-17`)
- **D-09:** Provide a reproducible Linux benchmark harness (containerized via Docker/Podman + script) comparing Zenvora agent RSS and CPU against OTel Collector Contrib, Vector, Telegraf, and Prometheus `node_exporter` under identical host scrape load.
- **D-10:** Enforce a hard-fail CI footprint gate on both Linux (`x86_64` musl & `aarch64`) and Windows whenever the release binary exceeds `7 MiB` or idle RSS exceeds `10 MiB`.
- **D-11:** Add deterministic SQLite fault-injection tests (`ENOSPC`, corrupt WAL, truncated DB recovery) in `agent-buffer` CI with documented recovery guarantees.

### the agent's Discretion
- Exact transitive `unsafe` audit tooling (`cargo-geiger` or dependency inspection script) and documentation format.
- Specific Linux distro containers in the CI verification matrix (e.g., Debian/Ubuntu, RHEL/Rocky/Alma, Alpine musl).

</decisions>

<canonical_refs>
## Canonical References

**Downstream agents MUST read these before planning or implementing.**

### Project & Requirements
- `AGENTS.md` — Repo conventions, Rust agent discipline (`#![forbid(unsafe_code)]`, `opt-level = "z"`, `lto = true`, `<= 7 MB` / `<= 10 MB`), `SEC-11` isolation, `SEC-15` Ed25519 signing.
- `.planning/REQUIREMENTS.md` — `AGT-10..20` agent packaging, Linux footprint, benchmarks, canary rollback, SQLite resilience, self-observability, and fleet management requirements.
- `.planning/ROADMAP.md` — Phase 17 scope (`AGT-10..22`).

### Existing Agent, Scripts & CI
- `agent/Cargo.toml` — Rust workspace members and release profile.
- `agent/crates/agent-core/src/main.rs` — Agent entrypoint, CLI flags, updater/poller wiring.
- `agent/crates/agent-transport/Cargo.toml` — Transport features (contains `dev-lab` / `postgres` / `clickhouse` to delete).
- `scripts/check-agent-footprint.ps1` and `scripts/check-agent-footprint.sh` — Existing footprint check scripts.
- `.github/workflows/ci.yml` — Existing CI workflow.

</canonical_refs>

<code_context>
## Existing Code Insights

### Reusable Assets
- `scripts/check-agent-footprint.sh` and `scripts/check-agent-footprint.ps1` already enforce `<= 7 MB` binary and `<= 10 MB` idle RSS locally.
- `agent/crates/agent-core/src/checks.rs` already has Ed25519 signature verification via `ring` (`SEC-15`).
- `ui/packages/mfe-hosts/` and `api/` already have host inventory and agent update endpoints from Phase 26 (`26-01`).

### Established Patterns
- Rust workspace under `agent/crates/` (`agent-core`, `agent-buffer`, `agent-logs`, `agent-metrics`, `agent-transport`).
- Portable bash/PowerShell verification scripts under `scripts/`.

### Integration Points
- `agent/` -> `gateway/` mTLS `:9443` for self-observability metrics and signed update manifest polling.
- `api/` <-> `ui/packages/mfe-hosts/` for fleet rollout rings and canary policy management.

</code_context>

<deferred>
## Deferred Ideas

None — discussion stayed within Phase 17 scope (`AGT-10..22`).

</deferred>

---

*Phase: 17-agent-on-linux-packaging*
*Context gathered: 2026-12-18*
