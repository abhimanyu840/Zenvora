---
phase: 18-real-systems-early-platform-self-monitoring
plan: 02
subsystem: collectors-and-contracts
tags: [restapi, json-rpc, ssrf, contracts, fixtures, sanitizer, ci]
requires: []
provides:
  - "POST JSON-RPC request support (RequestMethod, RequestBody <= 64 KiB, RequestHeaders) in mapper.Profile and collectors/internal/restapi"
  - "Deterministic JSON fixture sanitizer and hygiene checker in scripts/sanitize_fixture.py"
  - "7 sanitized vendor contract fixtures under tests/contracts/fixtures/v1/vendors/"
  - "Go and Python offline vendor contract drift gates wired into .github/workflows/ci.yml"
affects:
  - mapper/profile.go
  - collectors/internal/restapi/collector.go
  - tests/contracts/
  - .github/workflows/ci.yml
tech-stack:
  added: []
  patterns:
    - "SSRF-guarded GET/POST request construction with Host/Content-Length stripping and post-header c.auth.Apply"
    - "Deterministic RFC5737/RFC3849 IP and .example.invalid hostname redaction for committed vendor fixtures"
key-files:
  created:
    - mapper/profile_test.go
    - collectors/internal/restapi/contract_fixtures_test.go
    - scripts/sanitize_fixture.py
    - tests/contracts/fixtures/v1/vendors/cisco_nxapi/interfaces.json
    - tests/contracts/fixtures/v1/vendors/redfish/volumes.json
    - tests/contracts/fixtures/v1/vendors/ontap/volumes.json
    - tests/contracts/fixtures/v1/vendors/arista_eapi/interfaces.json
    - tests/contracts/fixtures/v1/vendors/servicenow/cmdb_ci.json
    - tests/contracts/fixtures/v1/vendors/dynatrace/entities.json
    - tests/contracts/fixtures/v1/vendors/manageengine_opmanager/devices.json
    - tests/contracts/test_vendor_contracts.py
  modified:
    - mapper/profile.go
    - collectors/internal/restapi/collector.go
    - .github/workflows/ci.yml
decisions:
  - "Applied RequestHeaders (excluding Host and Content-Length) before c.auth.Apply so Vault-backed auth headers cannot be overwritten by profile headers"
  - "Defaulted Content-Type to application/json on POST when not explicitly provided in RequestHeaders"
  - "Kept manageengine_sdp fixture check optional in test_vendor_contracts.py until Plan 18-01 SDP mapper/fixtures are present"
metrics:
  tasks: 3
  completed_date: "2026-12-20"
status: complete
---

# Phase 18 Plan 02: POST JSON-RPC & Sanitized Vendor Contract Drift Gates Summary

**Enabled SSRF-guarded `POST` JSON-RPC collection in `mapper.Profile` + `restapi.Collector`, built a deterministic Python stdlib fixture sanitizer (`scripts/sanitize_fixture.py`), recorded 7 sanitized vendor fixtures, and wired Go + Python contract drift gates into `.github/workflows/ci.yml`.**

## Implemented Changes

1. **POST JSON-RPC Support (`CONN-13`):**
   - `mapper/profile.go`: Added `MaxRequestBodyBytes = 64 * 1024`, `RequestMethod`, `RequestBody`, and `RequestHeaders` on `Profile`, plus validation in `Profile.Validate()` (normalizes empty `RequestMethod` to `"GET"`, allows only `"GET"` or `"POST"`, rejects `RequestBody > 64 KiB`, and rejects `GET` with non-empty `RequestBody`).
   - `mapper/profile_test.go`: Added 5 subtests in `TestProfileValidateRequestMethodAndBody`.
   - `collectors/internal/restapi/collector.go`: Updated `fetchPageWithAuthRetry` to preserve `ValidateAndResolveURL` before request construction, construct `GET` or `POST` requests with fresh `strings.NewReader(target.Profile.RequestBody)` per retry attempt, apply `RequestHeaders` (stripping `Host` and `Content-Length`), default `Content-Type: application/json` on `POST`, and apply `c.auth.Apply` last.

2. **Fixture Sanitizer & Vendor Contract Replay (`CONN-14`):**
   - `scripts/sanitize_fixture.py`: Implemented `sanitize_value`, `find_hygiene_violations`, `check_fixtures`, and CLI (`--in`, `--out`, `--check`) using Python stdlib only.
   - `tests/contracts/fixtures/v1/vendors/`: Added 7 sanitized fixtures (`cisco_nxapi/interfaces.json`, `redfish/volumes.json`, `ontap/volumes.json`, `arista_eapi/interfaces.json`, `servicenow/cmdb_ci.json`, `dynatrace/entities.json`, `manageengine_opmanager/devices.json`).
   - `collectors/internal/restapi/contract_fixtures_test.go`: Added `TestCiscoNXAPIJSONRPCFixture`, `TestRedfishVolumesExpandAndISODurationFixture`, `TestNetAppONTAPVolumesPaginationFixture`, and `TestAristaEAPIJSONRPCFixture` using `httptest.NewTLSServer`.
   - `tests/contracts/test_vendor_contracts.py`: Added 6 pytest tests verifying fixture presence, zero hygiene violations, sanitizer redaction behavior, and replay through `map_cmdb_ci`, `map_dynatrace_entity`, and `map_opmanager_device`.
   - `.github/workflows/ci.yml`: Added `python3 scripts/sanitize_fixture.py --check tests/contracts/fixtures/v1/vendors` and `PYTHONPATH=.:api pytest tests/contracts/test_vendor_contracts.py` to the `python` CI job.

## `[HUMAN REVIEW]` Items Flagged for Phase Gate

- **`T-18-04` (SSRF on `POST` + `next_link`):** `collectors/internal/restapi/collector.go` (`fetchPageWithAuthRetry`) preserves `ValidateAndResolveURL(ctx, pageURL, target.ssrfPolicy())` before creating any `GET`/`POST` request and `computeNextPageURL` preserves same-origin checks for `next_link` pagination. `RequestHeaders` strips `Host`/`Content-Length` and runs before `c.auth.Apply`.
- **`T-18-06` (Fixture Sanitization):** `scripts/sanitize_fixture.py --check` and `tests/contracts/test_vendor_contracts.py` enforce redaction of sensitive keys and non-documentation IPs across `tests/contracts/fixtures/v1/vendors/`.

## Deviations from Plan

- **[Rule 1 - Naming alignment]** `tests/contracts/test_vendor_contracts.py` imports the actual mapper functions `map_cmdb_ci` (`connectors/servicenow/mapper.py:94`) and `map_opmanager_device` (`connectors/manageengine/mapper.py:48`) rather than the plan prose names `map_ci_to_entity` / `map_device_to_entity`.
- **[Rule 1 - Proto field name]** `collectors/internal/restapi/contract_fixtures_test.go` asserts `s.MetricName` on `*ingestv1.MetricSample`.

## Verification Results

All plan `<verify>` commands ran after final edits and passed:

- `cd mapper; go test -v ./...`:
  - `PASS` (`ok github.com/abhimanyu840/Zenvora/mapper`) — all tests including `TestProfileValidateRequestMethodAndBody` (5 subtests) passed.
- `cd collectors; go test -v ./internal/restapi/...`:
  - `PASS` (`ok github.com/abhimanyu840/Zenvora/collectors/internal/restapi`) — all 16 tests including `TestCiscoNXAPIJSONRPCFixture`, `TestRedfishVolumesExpandAndISODurationFixture`, `TestNetAppONTAPVolumesPaginationFixture`, and `TestAristaEAPIJSONRPCFixture` passed.
- `api\.venv\Scripts\python.exe scripts\sanitize_fixture.py --check tests\contracts\fixtures\v1\vendors`:
  - `OK: tests\contracts\fixtures\v1\vendors passed fixture hygiene check` (exit 0).
- `api\.venv\Scripts\python.exe -m pytest tests\contracts\test_vendor_contracts.py -q`:
  - `6 passed in 0.24s` (exit 0).
- `api\.venv\Scripts\python.exe -m ruff check scripts\sanitize_fixture.py tests\contracts\test_vendor_contracts.py`:
  - `All checks passed!` (exit 0).

## Self-Check: PASSED
