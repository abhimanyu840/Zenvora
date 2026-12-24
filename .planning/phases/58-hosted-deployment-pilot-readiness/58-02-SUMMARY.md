---
phase: 58-hosted-deployment-pilot-readiness
plan: "02"
status: complete
baseline_commit: 06ef7ba
files_modified:
  - gateway/cmd/pki/main.go
  - gateway/cmd/pki/main_test.go
  - deploy/agent/zenvora-agent.service
  - deploy/agent/agent.env.example
  - agent/crates/agent-core/src/lib.rs
---

# Phase 58 Plan 02 Summary

Implemented hosted-ready ECDSA P-256 PKI CLI modes and fixed the Linux host agent systemd unit, env template, and default mTLS gateway port (`:9443`). Zero new Go or Rust dependencies were added. No git commit was made.

## Changes

- [gateway/cmd/pki/main.go](file:///c:/Users/abhim/code_playground/Zenvora/gateway/cmd/pki/main.go): Added top-level `[HUMAN REVIEW]` header comment (`ADR-002`, `D-58-08`), refactored into `run(args []string) error` plus helpers (`parseCSV`, `parseGatewaySANs`, `validateClientName`, `issueCA`, `loadCA`, `issueGateway`, `issueClient`, `randomSerial`, `writeCertAndKey`). Added flags `--mode` (`all|init|gateway|client`, default `all`), `--ca-dir`, `--days`, `--dns-names`, `--ip-addrs`, `--client-name`, and `--force`; preserved `--out-dir`, `--tenant-id`, and `--host-id` (documenting `collector-<site-id>` convention). `init` refuses to overwrite existing `ca.key` unless `--force`; `client` rejects path traversal/separators in `--client-name` and embeds `spiffe://zenvora/tenant/<tid>/host/<hid>`; private keys are written mode `0600` and certs `0644`.
- [gateway/cmd/pki/main_test.go](file:///c:/Users/abhim/code_playground/Zenvora/gateway/cmd/pki/main_test.go): Added 5 unit tests covering `init` + overwrite refusal/`--force` + custom `--days`, `gateway` custom DNS/IP SANs + CA immutability + invalid IP/empty SAN rejection, `client` distinct SPIFFE certs + input validation + chain verification, legacy `all` mode, and invalid mode / negative `--days` / missing CA errors. POSIX mode assertions (`0644`/`0600`) skip only on `runtime.GOOS == "windows"`.
- [deploy/agent/zenvora-agent.service](file:///c:/Users/abhim/code_playground/Zenvora/deploy/agent/zenvora-agent.service): Changed `EnvironmentFile=-/etc/zenvora/agent.env` to required `EnvironmentFile=/etc/zenvora/agent.env` and `ExecStart=/usr/bin/zenvora-agent --config /etc/zenvora/agent.yaml` to plain `ExecStart=/usr/bin/zenvora-agent`. Hardening directives preserved.
- [deploy/agent/agent.env.example](file:///c:/Users/abhim/code_playground/Zenvora/deploy/agent/agent.env.example): Documented mode `0600` `/etc/zenvora/agent.env` layout, `ZENVORA_GATEWAY_ADDR`, `ZENVORA_DOMAIN_NAME` (TLS SNI verification name), `ZENVORA_TENANT_ID`, `ZENVORA_HOST_ID`, `ZENVORA_CA_CERT`, `ZENVORA_CLIENT_CERT`, `ZENVORA_CLIENT_KEY`, `ZENVORA_BUFFER_PATH`, and commented optional tuning vars (`ZENVORA_INTERVAL_SECS`, `ZENVORA_PROCESS_INTERVAL_TICKS`, `ZENVORA_MAX_MEM_MB`, `ZENVORA_MAX_CPU_PCT`, `ZENVORA_LOG_PATHS`, `ZENVORA_ALLOWED_LOG_ROOTS`).
- [agent/crates/agent-core/src/lib.rs](file:///c:/Users/abhim/code_playground/Zenvora/agent/crates/agent-core/src/lib.rs#L92): Updated default `gateway_addr` from `https://127.0.0.1:4317` to `https://127.0.0.1:9443`.

## Verification Results

- `go -C gateway test -v -count=1 ./cmd/pki/...; go -C gateway vet ./cmd/pki/...` — exit `0`:
  - `TestPKIInitAndOverwriteProtection` PASS (0.05s)
  - `TestPKIGatewayCustomSANs` PASS (0.12s)
  - `TestPKIClientDistinctSPIFFECerts` PASS (0.15s)
  - `TestPKIAllLegacyMode` PASS (0.08s)
  - `TestPKIInvalidModeAndMissingCA` PASS (0.00s)
  - `ok github.com/abhimanyu840/Zenvora/gateway/cmd/pki 1.837s`
- Agent config assertions — passed (`Agent config assertions passed`).
- `cargo test --manifest-path agent\Cargo.toml -p agent-core` — exit `0`:
  - `test result: ok. 13 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 4.17s`
- `powershell -NoProfile -ExecutionPolicy Bypass -File scripts\check-agent-footprint.ps1` — exit `0`:
  - Release binary: `2953728` bytes (`2.82 MB`) / limit `7340032` bytes (`7.00 MB`)
  - Idle WorkingSet64: `8368128` bytes (`7.98 MB`) / limit `10485760` bytes (`10.00 MB`)
  - Idle PrivateMemorySize64: `1478656` bytes (`1.41 MB`)
  - `[footprint] PASS: Binary (2.82 MB <= 7.00 MB) and Idle RSS (7.98 MB <= 10.00 MB)`

## Caveats & Deferred Items

- POSIX file permission assertions (`0600`/`0644`) in `gateway/cmd/pki/main_test.go` were skipped on Windows (`runtime.GOOS == "windows"`) and must be verified on Linux/CI.
- Human security review for `gateway/cmd/pki/main.go` (`[HUMAN REVIEW]`) remains deferred to `docs/validation/real-server-validation-register.md`.
- `gateway/cmd/pki/README.md` was not modified (not in plan `files_modified`); it still documents the pre-58-02 flag list.
