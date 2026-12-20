# Phase 17: Agent on Linux & Packaging - Pattern Map

**Mapped:** 2026-12-18
**Files analyzed:** 25
**Analogs found:** 21 / 25

## File Classification

| New/Modified File | Role | Data Flow | Closest Analog | Match Quality |
|-------------------|------|-----------|----------------|---------------|
| `agent/crates/agent-transport/src/postgres.rs` (delete) | sink | batch | `agent/crates/agent-transport/src/postgres.rs` | exact (delete) |
| `agent/crates/agent-transport/src/clickhouse.rs` (delete) | sink | batch | `agent/crates/agent-transport/src/clickhouse.rs` | exact (delete) |
| `agent/crates/agent-transport/src/lib.rs` (modify) | library | batch | `agent/crates/agent-transport/src/lib.rs` | exact |
| `agent/crates/agent-transport/Cargo.toml` (modify) | config | build | `agent/crates/agent-transport/Cargo.toml` | exact |
| `agent/crates/agent-core/Cargo.toml` (modify) | config | build | `agent/crates/agent-core/Cargo.toml` | exact |
| `agent/crates/agent-core/src/lib.rs` (modify) | service | batch | `agent/crates/agent-core/src/lib.rs` | exact |
| `agent/crates/agent-core/src/main.rs` (modify) | entrypoint | event-driven | `agent/crates/agent-core/src/main.rs` | exact |
| `agent/crates/agent-core/src/updater.rs` (modify) | service | file-I/O | `agent/crates/agent-core/src/updater.rs` | exact |
| `agent/crates/agent-buffer/src/lib.rs` (modify) | store | file-I/O | `agent/crates/agent-buffer/src/lib.rs` | exact |
| `agent/crates/agent-metrics/src/lib.rs` (modify) | collector | transform | `agent/crates/agent-metrics/src/lib.rs` | exact |
| `docs/security/agent-unsafe-audit.md` (new) | docs | static-audit | `docs/security/phase13-14-sandbox-design.md` | role-match |
| `deploy/agent/zenvora-agent.service` (new) | config | systemd | `deploy/storage-collector/zenvora-site-collector.service` | exact |
| `agent/crates/agent-core/wix/main.wxs` (new) | config | packaging | None (new WiX v4 MSI definition) | none |
| `scripts/verify-linux-packages.sh` (new) | script | batch | `scripts/check-agent-footprint.sh` | role-match |
| `.github/workflows/ci.yml` (modify) | config | CI | `.github/workflows/ci.yml` | exact |
| `tests/bench/agent-footprint-bench.sh` (new) | script | batch | `scripts/check-agent-footprint.sh` | role-match |
| `tests/bench/compose.bench.yml` (new) | config | container | `deploy/compose/compose.yml` | role-match |
| `storage/postgres/migrations/00026_agent_rollout_rings.sql` (new) | migration | CRUD | `storage/postgres/migrations/00010_host_maintenance_and_metadata.sql` | exact |
| `api/app/routers/connections.py` (modify) | controller | request-response | `api/app/routers/connections.py` | exact |
| `api/tests/test_hosts_u5.py` (modify) | test | request-response | `api/tests/test_hosts_u5.py` | exact |
| `ui/packages/mfe-hosts/src/hostsApi.ts` (modify) | client | request-response | `ui/packages/mfe-hosts/src/hostsApi.ts` | exact |
| `ui/packages/mfe-hosts/src/HostDetailView.tsx` (modify) | component | request-response | `ui/packages/mfe-hosts/src/HostDetailView.tsx` | exact |
| `ui/packages/mfe-hosts/src/HostInventoryView.tsx` (modify) | component | request-response | `ui/packages/mfe-hosts/src/HostInventoryView.tsx` | exact |
| `ui/packages/mfe-hosts/src/HostInventoryView.test.tsx` (modify) | test | component | `ui/packages/mfe-hosts/src/HostInventoryView.test.tsx` | exact |
| `ui/packages/mfe-hosts/src/HostDetailView.test.tsx` (modify) | test | component | `ui/packages/mfe-hosts/src/HostDetailView.test.tsx` | exact |

## Pattern Assignments

### `agent/crates/agent-core/Cargo.toml` (config, build)

**Analog:** `agent/crates/agent-core/Cargo.toml` (lines 1-30)

**Feature removal (`D-04`):** Remove lines 15-17 (`dev-lab`, `clickhouse-http`, `postgres`):
```toml
[features]
default = ["native-grpc", "file", "syslog", "http"]
native-grpc = ["agent-transport/native-grpc"]
file = ["agent-transport/file"]
syslog = ["agent-transport/syslog"]
http = ["agent-transport/http"]
otlp = ["agent-transport/otlp"]
prom-remote-write = ["agent-transport/prom-remote-write"]
kafka = ["agent-transport/kafka"]
local-json = ["agent-metrics/local-json"]
wasm-checks = ["dep:wasmi"]
```

**Packaging metadata (`D-01`, `D-02`):** Add `[package.metadata.deb]` and `[package.metadata.generate-rpm]` sections referencing `deploy/agent/zenvora-agent.service` and `/var/lib/zenvora`.

---

### `agent/crates/agent-core/src/updater.rs` & `main.rs` (service/entrypoint, file-I/O & event-driven)

**Analog:** `agent/crates/agent-core/src/updater.rs` (lines 42-161) and `agent/crates/agent-core/src/main.rs` (lines 37-88)

**Ed25519 signature verification & atomic swap with rollback** (`updater.rs:42-50,92-149`):
```rust
pub fn verify_update_signature(
    public_key_bytes: &[u8; 32],
    artifact_bytes: &[u8],
    signature_bytes: &[u8],
) -> Result<(), UpdateError> {
    let key = UnparsedPublicKey::new(&ED25519, public_key_bytes);
    key.verify(artifact_bytes, signature_bytes)
        .map_err(|_| UpdateError::InvalidSignature)
}
```
```rust
    match health_check(exe_path) {
        Ok(true) => Ok(UpdateOutcome { backup_path }),
        Ok(false) => {
            rollback_binary(exe_path, &backup_path);
            Err(UpdateError::HealthCheckFailedRolledBack(
                "health check exited non-zero".to_owned(),
            ))
        }
        Err(err) => {
            rollback_binary(exe_path, &backup_path);
            Err(UpdateError::HealthCheckFailedRolledBack(err.to_string()))
        }
    }
```

**RemoteConfigPoller pattern** (`main.rs:60-87`):
```rust
        if let Some(client) = self.config_client.as_mut() {
            match client
                .pull_config(tenant_id, host_id, &self.current_etag)
                .await
            {
                Ok(Some(pulled)) => {
                    if let Err(err) = verify_pull_config_checks(
                        &pulled.config_json,
                        self.check_public_key.as_ref(),
                    ) {
                        println!("SEC-15: rejected PullConfig checks: {err}");
                        return;
                    }
                    self.current_etag = pulled.etag;
                }
                Ok(None) => {}
                Err(_) => {
                    self.config_client = None;
                }
            }
        }
```
Extend `RemoteConfigPoller` to parse optional update manifests, apply `apply_staged_update`, and defer `cleanup_old_binary` until the startup health-check window succeeds.

---

### `agent/crates/agent-buffer/src/lib.rs` (store, file-I/O)

**Analog:** `agent/crates/agent-buffer/src/lib.rs` (lines 1-99, 105-161)

**Error & struct pattern** (`lib.rs:38-71`):
```rust
#[derive(Debug)]
pub enum BufferError {
    Sqlite(rusqlite::Error),
    PayloadTooLarge { size: usize, max_bytes: usize },
    InvalidConfig(&'static str),
}
```
**Queue eviction & transaction pattern** (`lib.rs:121-160`):
```rust
        let tx = self.conn.transaction()?;
        // ... evict oldest while count >= max_rows || total_bytes + payload_len > max_bytes ...
        tx.execute(
            "INSERT INTO queue (dest_id, created_at_ms, payload) VALUES (?1, ?2, ?3)",
            params![dest_id, created_at_ms, payload],
        )?;
        let row_id = tx.last_insert_rowid();
        tx.commit()?;
        Ok(row_id)
```
Add `open_or_recover` (running `PRAGMA quick_check(1)` and quarantining corrupt `.db`/`.db-wal`/`.db-shm` files) and `SQLITE_FULL` (`ErrorCode::DiskFull`) eviction + `drop_count` / `recovery_count` counters.

---

### `agent/crates/agent-metrics/src/lib.rs` (collector, transform)

**Analog:** `agent/crates/agent-metrics/src/lib.rs` (lines 1, 52-55, 959-972)

**Platform-gated `unsafe_code` lint** (`lib.rs:1,52-54`):
```rust
#![cfg_attr(not(windows), forbid(unsafe_code))]
#![cfg_attr(windows, deny(unsafe_code))]
```
With explicit `// SAFETY:` comments on each Win32 FFI call inside `#[cfg(target_os = "windows")] mod platform` (`lines 52-522`), while Linux `mod platform` (`lines 526-972`) remains 100% `#![forbid(unsafe_code)]`.

**Self-RSS pattern** (`lib.rs:959-972`):
```rust
pub fn self_rss_bytes() -> Option<u64> {
    #[cfg(target_os = "windows")]
    {
        platform::self_rss_bytes()
    }
    #[cfg(not(target_os = "windows"))]
    {
        std::fs::read_to_string("/proc/self/statm")
            .ok()
            .and_then(|s| s.split_whitespace().nth(1)?.parse::<u64>().ok())
            .map(|pages| pages.saturating_mul(4096))
    }
}
```
Use `self_rss_bytes()` in `agent-core/src/lib.rs:513-566` (`run_once_multi`) to emit `agent.self.*` `CollectedSample`s over the existing `:9443` mTLS `Envelope` stream.

---

### `deploy/agent/zenvora-agent.service` (config, systemd)

**Analog:** `deploy/storage-collector/zenvora-site-collector.service` (lines 1-50)

**Hardened unit pattern** (`zenvora-site-collector.service:7-48`):
```ini
[Service]
Type=simple
User=zenvora-agent
Group=zenvora-agent
ExecStart=/usr/bin/zenvora-agent --config /etc/zenvora/agent.yaml
Restart=on-failure
RestartSec=5s
TimeoutStopSec=30s

# Filesystem layout
WorkingDirectory=/var/lib/zenvora
StateDirectory=zenvora
StateDirectoryMode=0750
ConfigurationDirectory=zenvora
ConfigurationDirectoryMode=0750
ReadOnlyPaths=/etc/zenvora
ReadWritePaths=/var/lib/zenvora

# Hardening
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
PrivateDevices=true
ProtectKernelTunables=true
ProtectKernelModules=true
ProtectKernelLogs=true
ProtectControlGroups=true
RestrictSUIDSGID=true
RestrictRealtime=true
RestrictNamespaces=true
LockPersonality=true
CapabilityBoundingSet=
AmbientCapabilities=
SystemCallArchitectures=native
UMask=0027
```
Note: Omit `ProtectProc=invisible` (or set `ProcSubset=all`) so `/proc/*` reads in `agent-metrics` work.

---

### `scripts/verify-linux-packages.sh` & `tests/bench/agent-footprint-bench.sh` (script, batch)

**Analog:** `scripts/check-agent-footprint.sh` (lines 1-67)

**Footprint & cleanup trap pattern** (`check-agent-footprint.sh:1-50`):
```bash
#!/usr/bin/env bash
set -euo pipefail

MAX_BINARY_BYTES=7340032  # 7 MiB
MAX_RSS_BYTES=10485760    # 10 MiB

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"
```
```bash
PID=""
cleanup() {
  if [[ -n "$PID" ]] && kill -0 "$PID" 2>/dev/null; then
    kill -9 "$PID" 2>/dev/null || true
    wait "$PID" 2>/dev/null || true
  fi
  rm -f "${TEMP_DB}"*
}
trap cleanup EXIT
```
```bash
if [[ -r "/proc/$PID/status" ]]; then
  RSS_KB=$(awk '/^VmRSS:/ {print $2}' "/proc/$PID/status")
  RSS_BYTES=$(( ${RSS_KB:-0} * 1024 ))
fi
```

---

### `.github/workflows/ci.yml` (config, CI)

**Analog:** `.github/workflows/ci.yml` (lines 148-180)

**Rust matrix pattern** (`ci.yml:148-179`):
```yaml
  rust:
    name: Rust Agent (${{ matrix.os }})
    strategy:
      fail-fast: false
      matrix:
        os: [ubuntu-latest, ubuntu-24.04-arm, windows-latest]
    runs-on: ${{ matrix.os }}
```
Extend this job (and add packaging/MSI/distro smoke steps) to run `bash scripts/check-agent-footprint.sh` on Linux (`x86_64` + `aarch64`) and `powershell -ExecutionPolicy Bypass -File scripts/check-agent-footprint.ps1` on Windows so both binary size (`<= 7 MiB`) and idle RSS (`<= 10 MiB`) are gated in CI.

---

### `storage/postgres/migrations/00026_agent_rollout_rings.sql` (migration, CRUD)

**Analog:** `storage/postgres/migrations/00010_host_maintenance_and_metadata.sql` (lines 1-70)

**Goose migration + FORCE RLS pattern** (`00010_host_maintenance_and_metadata.sql:39-70`):
```sql
-- +goose Up
ALTER TABLE agent_enrollment_tokens
    ADD COLUMN IF NOT EXISTS rollout_ring TEXT NOT NULL DEFAULT 'stable'
        CHECK (rollout_ring IN ('canary', 'stable', 'pinned'));

CREATE TABLE IF NOT EXISTS agent_rollout_policies (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    -- ...
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

GRANT SELECT, INSERT, UPDATE, DELETE ON agent_rollout_policies TO zenvora_app;

ALTER TABLE agent_rollout_policies ENABLE ROW LEVEL SECURITY;
ALTER TABLE agent_rollout_policies FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON agent_rollout_policies
    FOR ALL
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

-- +goose Down
DROP POLICY IF EXISTS tenant_isolation ON agent_rollout_policies;
DROP TABLE IF EXISTS agent_rollout_policies;
ALTER TABLE agent_enrollment_tokens DROP COLUMN IF EXISTS rollout_ring;
```

---

### `api/app/routers/connections.py` & `api/tests/test_hosts_u5.py` (controller/test, request-response)

**Analog:** `api/app/routers/connections.py` (lines 2075-2104) and `api/tests/test_hosts_u5.py` (lines 38-60)

**Admin RBAC + audit log pattern** (`connections.py:2075-2103`):
```python
# [HUMAN REVIEW] Admin-gated agent update intent endpoint (AGENTS.md security gate)
@router.post("/agents/{host_id}/update")
async def request_agent_update(
    host_id: str,
    body: AgentUpdateRequest,
    auth: AuthContext = Depends(require_role("admin")),  # noqa: B008
    store: ConnectionsStore = Depends(get_connections_store),  # noqa: B008
    audit: AuditLogger = Depends(get_audit_logger),  # noqa: B008
) -> dict[str, Any]:
    updated = await store.request_agent_update(
        auth.tenant_id,
        host_id,
        body.target_version,
        auth.actor_id,
    )
    if updated is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Enrolled agent not found",
        )
    await audit.log(
        auth.tenant_id,
        auth.actor_id,
        "agent.update.request",
        "agent",
        host_id,
        {"target_version": body.target_version},
    )
    return updated
```

---

### `ui/packages/mfe-hosts/src/hostsApi.ts`, `HostDetailView.tsx`, `HostInventoryView.tsx` (client/component, request-response)

**Analog:** `ui/packages/mfe-hosts/src/hostsApi.ts` (lines 1, 63-71) and `HostDetailView.tsx` (lines 773-820)

**API types & design-system + StyleX pattern** (`hostsApi.ts:1,63-71`, `HostDetailView.tsx:773-815`):
```typescript
import { apiFetch } from '@zenvora/shell';

export interface HostAgentInfo {
  token_id: string;
  os_target: string;
  enrolled_at: string;
  agent_version?: string | null;
  desired_agent_version?: string | null;
  update_status: string;
  config_state: string;
  rollout_ring?: 'canary' | 'stable' | 'pinned';
}
```
Use `@zenvora/design-system` primitives (`Card`, `Button`, `Select`, `StatusPill`, `Badge`) and `stylex.props(hostsStyles.*)` consistent with `HostDetailView.tsx:773-820` and `HostInventoryView.tsx:1-25`.

## Shared Patterns

### Rust Agent Crate Discipline
**Source:** `AGENTS.md` & `agent/crates/agent-core/src/updater.rs:1`
**Apply to:** All `agent/crates/*` files
- `#![forbid(unsafe_code)]` (or `#![cfg_attr(not(windows), forbid(unsafe_code))]` in `agent-metrics` with documented `// SAFETY:` invariants on Windows FFI).
- No `unwrap()` in production code; typed error enums (`UpdateError`, `BufferError`, `MetricsError`) implementing `Display` + `std::error::Error`.
- Release profile (`agent/Cargo.toml:11-16`): `opt-level = "z"`, `lto = true`, `codegen-units = 1`, `panic = "abort"`, `strip = true`.

### Multi-Tenant Postgres RLS & Admin Audit
**Source:** `storage/postgres/migrations/00010_host_maintenance_and_metadata.sql:47-59` & `api/app/routers/connections.py:2075-2103`
**Apply to:** `00026_agent_rollout_rings.sql` and all new `connections.py` ring/policy endpoints
- Every new table enables `FORCE ROW LEVEL SECURITY` with `tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid`.
- Every fleet mutation endpoint uses `Depends(require_role("admin"))`, emits `await audit.log(...)`, and carries `# [HUMAN REVIEW]`.

## No Analog Found

| File | Role | Data Flow | Reason |
|------|------|-----------|--------|
| `agent/crates/agent-core/wix/main.wxs` | config | packaging | No WiX v4 `.wxs` file exists in the repository yet (use RESEARCH.md WiX v4 `http://wixtoolset.org/schemas/v4/wxs` schema) |

## Metadata

**Analog search scope:** `agent/`, `deploy/`, `scripts/`, `.github/workflows/`, `storage/postgres/migrations/`, `api/app/routers/`, `api/tests/`, `ui/packages/mfe-hosts/src/`, `docs/security/`
**Files scanned:** 16
**Pattern extraction date:** 2026-12-18
