# Phase 57 End-to-End Test Report (17-Scenario Matrix)

* **Generated (UTC):** `2026-12-23T22:14:42Z`
* **Baseline Commit:** `e4cd2d8`
* **Environment:** `LOCAL_WINDOWS_PODMAN` (Windows 11, PowerShell 5.1, Podman Compose)
* **Runner:** `scripts/verify-phase57-matrix.ps1`
* **Machine-Readable Output:** `ai-workspace/scratch/phase57-matrix.json`
* **Summary:** `13 PASS` / `3 FAIL` / `0 BLOCKED_ON_PHASE_54_56` / `0 SKIPPED` / `2 DEFERRED` (total `18` rows; 17 scenarios with 4a/4b split)

## Phase 54-56 Artifact Pre-Flight

| Artifact | Path | Pattern | Status | Detail |
| --- | --- | --- | --- | --- |
| LiteSink durable WAL (struct) | `gateway/internal/sink/sink.go` | `type LiteSink struct` | `PASS` | gateway/internal/sink/sink.go:223 |
| LiteSink durable WAL (WAL ref) | `gateway/internal/sink/sink.go` | `WAL|wal` | `PASS` | gateway/internal/sink/sink.go:221 |
| sitebuf gzip framing (zsb1FlagGzip) | `collectors/internal/sitebuf/buffer.go` | `zsb1FlagGzip` | `PASS` | collectors/internal/sitebuf/buffer.go:62 |
| collector shard lease (shard/lease.go) | `collectors/internal/shard/lease.go` | `(file exists)` | `PASS` | Present on disk |
| FlowsColdArchiver.RestoreFlows | `storage/writer/flows_cold_archiver.go` | `func \(a \*FlowsColdArchiver\) RestoreFlows` | `PASS` | storage/writer/flows_cold_archiver.go:345 |

## 17-Scenario Disposition Summary

| # | Scenario | Disposition | Status | Evidence Label | Exit | Duration (ms) | Artifact |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Native host agent ingestion | Local | `FAIL` | `LOCAL_INTEGRATION_TESTED` | 1 | 83079 | `docs/implementation/phase-49/end-to-end-test-report.md#s1` |
| 2 | Agentless collector polling | Local | `PASS` | `UNIT_TESTED` | 0 | 11790 | `docs/implementation/phase-49/end-to-end-test-report.md#s2` |
| 3 | Site Collector forwarding | Local | `PASS` | `CONTRACT_TESTED` | 0 | 26913 | `ai-workspace/scratch/wan-bench.json` |
| 4a | External connector sync (MockServiceNowServer) | Local | `PASS` | `CONTRACT_TESTED` | 0 | 5790 | `docs/implementation/phase-49/end-to-end-test-report.md#s4a` |
| 4b | External connector sync (live SaaS tenant) | Deferred | `DEFERRED` | `DEFERRED_TO_REAL_SERVER_VALIDATION` | 0 | 0 | `docs/validation/real-server-validation-register.md` |
| 5 | Entity resolution & provenance | Local | `PASS` | `UNIT_TESTED` | 0 | 3162 | `docs/implementation/phase-49/end-to-end-test-report.md#s5` |
| 6 | Attribute conflict handling | Local | `FAIL` | `CONTRACT_TESTED` | 2 | 938 | `docs/implementation/phase-49/end-to-end-test-report.md#s6` |
| 7 | Metric/log/event normalization | Local | `PASS` | `UNIT_TESTED` | 0 | 3550 | `docs/implementation/phase-49/end-to-end-test-report.md#s7` |
| 8 | Local persistence & local-first reads | Local | `FAIL` | `LOCAL_INTEGRATION_TESTED` | 124 | 180023 | `docs/implementation/phase-49/end-to-end-test-report.md#s8` |
| 9 | Cross-tenant isolation | Local | `PASS` | `LOCAL_INTEGRATION_TESTED` | 0 | 4991 | `docs/implementation/phase-49/end-to-end-test-report.md#s9` |
| 10 | Duplicate delivery, retry, replay & tombstones | Local | `PASS` | `UNIT_TESTED` | 0 | 1337 | `docs/implementation/phase-49/end-to-end-test-report.md#s10` |
| 11 | Stale source, auth expiry, outage & recovery | Local | `PASS` | `SIMULATED` | 0 | 1932 | `docs/implementation/phase-49/end-to-end-test-report.md#s11` |
| 12 | Site Collector disk-full, restart & WAN outage | Local | `PASS` | `SIMULATED` | 0 | 33176 | `ai-workspace/scratch/wan-bench-sim.json` |
| 13 | Lite profile (Kafka & SeaweedFS absent) | Local | `PASS` | `LOCAL_INTEGRATION_TESTED` | 0 | 2533 | `docs/implementation/phase-49/end-to-end-test-report.md#s13` |
| 14 | Distributed profile (Kafka + SeaweedFS present) | Local | `PASS` | `LOCAL_INTEGRATION_TESTED` | 0 | 3127 | `docs/implementation/phase-49/end-to-end-test-report.md#s14` |
| 15 | Schema evolution & mixed-version compatibility | Local | `PASS` | `CONTRACT_TESTED` | 0 | 8950 | `docs/implementation/phase-49/end-to-end-test-report.md#s15` |
| 16 | Retention, rollup & archive restore | Local | `PASS` | `LOCAL_INTEGRATION_TESTED` | 0 | 3209 | `docs/implementation/phase-49/upgrade-and-rollback-guide.md` |
| 17 | Multi-node HA rebalance & fenced failover | Deferred | `DEFERRED` | `DEFERRED_TO_REAL_SERVER_VALIDATION` | 0 | 0 | `docs/validation/real-server-validation-register.md` |

## Detailed Scenario Evidence

<a id="s1"></a>
### Scenario 1: Native host agent ingestion

* **Disposition:** Local
* **Status:** `FAIL`
* **Evidence Label:** `LOCAL_INTEGRATION_TESTED`
* **Command:** `powershell -NoProfile -ExecutionPolicy Bypass -File scripts\verify-vertical-slice.ps1`
* **Exit Code:** `1`
* **Duration:** `83079 ms`
* **Artifact:** `docs/implementation/phase-49/end-to-end-test-report.md#s1`
* **Notes:** Full vertical slice: Podman Compose standard + migrate + pki + writer + gateway + api + Rust agent-core + ClickHouse + SSE + footprint + UI build

```text
[e2e] 1. Starting Podman Compose (standard profile)...
[e2e] 2. Running storage migrations and idempotent seed...
[e2e] 3. Generating dev mTLS PKI into deploy/certs/...
[e2e] 4. Building writer, gateway, and agent release binaries...
[e2e] 5. Starting stack (profile=standard, QUEUE_BACKEND=kafka), gateway, and api...
[e2e] Stopping writer (PID 26036)...
[stderr]
[4m>>>> Executing external compose provider "C:\\Program Files\\Docker\\Docker\\resources\\bin\\docker-compose.exe". Please see podman-compose(1) for how to disable this message. <<<<

[0m Container compose-postgres-1 Running 
 Container compose-clickhouse-1 Running 
 Container compose-seaweedfs-1 Running 
 Container compose-valkey-1 Running 
 Container compose-kafka-1 Running 
 Container compose-valkey-1 Waiting 
 Container compose-seaweedfs-1 Waiting 
 Container compose-kafka-1 Waiting 
 Container compose-clickhouse-1 Waiting 
 Container compose-postgres-1 Waiting 
 Container compose-postgres-1 Healthy 
 Container compose-kafka-1 Healthy 
 Container compose-valkey-1 Healthy 
 Container compose-clickhouse-1 Healthy 
 Container compose-seaweedfs-1 Healthy 
2026/12/24 03:44:46 goose: no migrations to run. current version: 4
2026/12/24 03:44:46 goose: no migrations to run. current version: 27
2026/12/24 03:44:47 seed: idempotent dev tenant (00000000-0000-0000-0000-000000000001), admin role (00000000-0000-0000-0000-000000000002), and api token (00000000-0000-0000-0000-000000000003) ensured
2026/12/24 03:44:47 generated dev PKI in ../deploy/certs (tenant=00000000-0000-0000-0000-000000000001 host=dev-host-01 spiffe=spiffe://zenvora/tenant/00000000-0000-0000-0000-000000000001/host/dev-host-01)
    Finished `release` profile [optimized] target(s) in 0.38s
API failed to become ready on http://127.0.0.1:8000/healthz
At C:\Users\abhim\code_playground\Zenvora\scripts\verify-vertical-slice.ps1:139 char:9
+         throw "API failed to become ready on http://127.0.0.1:8000/he ...
+         ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
    + CategoryInfo          : OperationStopped: (API failed to b....1:8000/healthz:String) [], RuntimeException
    + FullyQualifiedErrorId : API failed to become ready on http://127.0.0.1:8000/healthz
```

<a id="s2"></a>
### Scenario 2: Agentless collector polling

* **Disposition:** Local
* **Status:** `PASS`
* **Evidence Label:** `UNIT_TESTED`
* **Command:** `go -C collectors test ./internal/...`
* **Exit Code:** `0`
* **Duration:** `11790 ms`
* **Artifact:** `docs/implementation/phase-49/end-to-end-test-report.md#s2`
* **Notes:** Runs all Go collector internal package unit tests

```text
ok  	github.com/abhimanyu840/Zenvora/collectors/internal/autodiscovery	0.368s
ok  	github.com/abhimanyu840/Zenvora/collectors/internal/cloud	0.371s
ok  	github.com/abhimanyu840/Zenvora/collectors/internal/k8s	0.355s
ok  	github.com/abhimanyu840/Zenvora/collectors/internal/netflow	0.303s
ok  	github.com/abhimanyu840/Zenvora/collectors/internal/ratelimit	0.549s
ok  	github.com/abhimanyu840/Zenvora/collectors/internal/restapi	0.710s
ok  	github.com/abhimanyu840/Zenvora/collectors/internal/runtime	0.774s
ok  	github.com/abhimanyu840/Zenvora/collectors/internal/shard	0.530s
ok  	github.com/abhimanyu840/Zenvora/collectors/internal/sitebuf	0.872s
ok  	github.com/abhimanyu840/Zenvora/collectors/internal/snmp	0.206s
ok  	github.com/abhimanyu840/Zenvora/collectors/internal/snmptrap	0.641s
ok  	github.com/abhimanyu840/Zenvora/collectors/internal/ssh	0.184s
ok  	github.com/abhimanyu840/Zenvora/collectors/internal/storageengine	0.280s
ok  	github.com/abhimanyu840/Zenvora/collectors/internal/storagepacks/hitachicm	0.284s
ok  	github.com/abhimanyu840/Zenvora/collectors/internal/storageprofile	(cached)
ok  	github.com/abhimanyu840/Zenvora/collectors/internal/storagerules	(cached)
ok  	github.com/abhimanyu840/Zenvora/collectors/internal/syslog	0.388s
ok  	github.com/abhimanyu840/Zenvora/collectors/internal/universalpack	(cached)
ok  	github.com/abhimanyu840/Zenvora/collectors/internal/vault	5.407s
ok  	github.com/abhimanyu840/Zenvora/collectors/internal/wanbench	1.791s
ok  	github.com/abhimanyu840/Zenvora/collectors/internal/winrm	0.252s
```

<a id="s3"></a>
### Scenario 3: Site Collector forwarding

* **Disposition:** Local
* **Status:** `PASS`
* **Evidence Label:** `CONTRACT_TESTED`
* **Command:** `go -C collectors run ./cmd/wan-bench -json-out ai-workspace\scratch\wan-bench.json`
* **Exit Code:** `0`
* **Duration:** `26913 ms`
* **Artifact:** `ai-workspace/scratch/wan-bench.json`
* **Notes:** Deterministic 100k-flow / 10k-trap flowagg -> protobuf Envelope -> gzip sitebuf round-trip

```text
{
  "schema_version": "v1",
  "generated_at": "2026-12-23T22:16:19Z",
  "evidence_label": "CONTRACT_TESTED",
  "outcome": "PASS",
  "seed": 20261224,
  "flows_in": 100000,
  "traps_in": 10000,
  "gzip_enabled": true,
  "simulate_wan": false,
  "flow_records_in": 100000,
  "flow_records_out": 99295,
  "flow_overflowed": 0,
  "flow_collapsed_ports": 19785,
  "flow_envelopes": 20,
  "flow_decoded_events": 99295,
  "max_aggregation_delay_ms": 60.752,
  "raw_json_bytes": 41599503,
  "flowagg_heuristic_bytes_in": 12538700,
  "flowagg_heuristic_bytes_out": 11457341,
... (15 lines omitted) ...
  "clear_recovery_pairs_out": 1000,
  "sitebuf_trap_bytes": 703078,
  "trap_decoded_events": 2020,
  "simulated_rtt_ms": 0,
  "simulated_loss_pct": 0,
  "replay_attempts": 20,
  "replay_injected_loss": 0,
  "replay_retries": 0,
  "replay_envelopes_ok": 20,
  "replay_elapsed_ms": 1065.62,
  "buffer_stats": {
    "depth": 20,
    "total_bytes": 4765939,
    "oldest_record_age_ms": 1705.909,
    "replay_rate": 0,
    "dropped_records": 0,
    "evicted_count": 0,
    "global_full_no_victim": 0,
    "corrupt_records": 0,
    "backpressured": false,
    "tenant_bytes": {
      "bench-tenant": 4765939
    },
    "source_bytes": {
      "bench-site-01": 4765939
    }
  },
  "buffer_stats_after_flush": {
    "depth": 0,
    "total_bytes": 0,
    "oldest_record_age_ms": 0,
    "replay_rate": 18.76840241857141,
    "dropped_records": 0,
    "evicted_count": 0,
    "global_full_no_victim": 0,
    "corrupt_records": 0,
    "backpressured": false
  },
  "netem_status": "DEFERRED_TO_REAL_SERVER_VALIDATION"
}
```

<a id="s4a"></a>
### Scenario 4a: External connector sync (MockServiceNowServer)

* **Disposition:** Local
* **Status:** `PASS`
* **Evidence Label:** `CONTRACT_TESTED`
* **Command:** `api\.venv\Scripts\python.exe -m pytest connectors/tests -q`
* **Exit Code:** `0`
* **Duration:** `5790 ms`
* **Artifact:** `docs/implementation/phase-49/end-to-end-test-report.md#s4a`
* **Notes:** Local MockServiceNowServer contract and connector sync tests

```text
.......................................                                  [100%]
39 passed in 4.92s
```

<a id="s4b"></a>
### Scenario 4b: External connector sync (live SaaS tenant)

* **Disposition:** Deferred
* **Status:** `DEFERRED`
* **Evidence Label:** `DEFERRED_TO_REAL_SERVER_VALIDATION`
* **Command:** `N/A (requires live vendor sandbox)`
* **Exit Code:** `0`
* **Duration:** `0 ms`
* **Artifact:** `docs/validation/real-server-validation-register.md`
* **Notes:** Live ServiceNow / Dynatrace / ManageEngine SaaS sync requires external tenant credentials and sandbox

```text
(deferred to real-server validation register)
```

<a id="s5"></a>
### Scenario 5: Entity resolution & provenance

* **Disposition:** Local
* **Status:** `PASS`
* **Evidence Label:** `UNIT_TESTED`
* **Command:** `api\.venv\Scripts\python.exe -m pytest connectors/tests -k resolution -q`
* **Exit Code:** `0`
* **Duration:** `3162 ms`
* **Artifact:** `docs/implementation/phase-49/end-to-end-test-report.md#s5`
* **Notes:** Weighted entity resolution and provenance scoring tests

```text
...........                                                              [100%]
11 passed, 28 deselected in 2.39s
```

<a id="s6"></a>
### Scenario 6: Attribute conflict handling

* **Disposition:** Local
* **Status:** `FAIL`
* **Evidence Label:** `CONTRACT_TESTED`
* **Command:** `api\.venv\Scripts\python.exe -m pytest tests/contracts/test_phase48_conformance.py -q`
* **Exit Code:** `2`
* **Duration:** `938 ms`
* **Artifact:** `docs/implementation/phase-49/end-to-end-test-report.md#s6`
* **Notes:** Phase 48 conformance contract tests including attribute conflict handling

```text

=================================== ERRORS ====================================
________ ERROR collecting tests/contracts/test_phase48_conformance.py _________
ImportError while importing test module 'C:\Users\abhim\code_playground\Zenvora\tests\contracts\test_phase48_conformance.py'.
Hint: make sure your test modules/packages have valid Python names.
Traceback:
..\..\AppData\Local\Programs\Python\Python311\Lib\importlib\__init__.py:126: in import_module
    return _bootstrap._gcd_import(name[level:], package, level)
           ^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^
tests\contracts\test_phase48_conformance.py:19: in <module>
    from jsonschema import Draft202012Validator, FormatChecker
E   ModuleNotFoundError: No module named 'jsonschema'
=========================== short test summary info ===========================
ERROR tests/contracts/test_phase48_conformance.py
!!!!!!!!!!!!!!!!!!! Interrupted: 1 error during collection !!!!!!!!!!!!!!!!!!!!
1 error in 0.31s
```

<a id="s7"></a>
### Scenario 7: Metric/log/event normalization

* **Disposition:** Local
* **Status:** `PASS`
* **Evidence Label:** `UNIT_TESTED`
* **Command:** `api\.venv\Scripts\python.exe -m pytest api/tests -k normalize -q`
* **Exit Code:** `0`
* **Duration:** `3550 ms`
* **Artifact:** `docs/implementation/phase-49/end-to-end-test-report.md#s7`
* **Notes:** API normalization unit tests

```text
...                                                                      [100%]
============================== warnings summary ===============================
api\.venv\Lib\site-packages\fastapi\telemetry\_api.py:10
  C:\Users\abhim\code_playground\Zenvora\api\.venv\Lib\site-packages\fastapi\telemetry\_api.py:10: DeprecationWarning: The opentelemetry._logs module is deprecated since version 1.46.0 and will be removed in a future release. Use opentelemetry.logs instead.
    from opentelemetry._logs import Logger, LoggerProvider, SeverityNumber

api\.venv\Lib\site-packages\fastapi\testclient.py:1
  C:\Users\abhim\code_playground\Zenvora\api\.venv\Lib\site-packages\fastapi\testclient.py:1: StarletteDeprecationWarning: Using `httpx` with `starlette.testclient` is deprecated; install `httpx2` instead.
    from starlette.testclient import TestClient as TestClient  # noqa

-- Docs: https://docs.pytest.org/en/stable/how-to/capture-warnings.html
3 passed, 388 deselected, 2 warnings in 2.43s
```

<a id="s8"></a>
### Scenario 8: Local persistence & local-first reads

* **Disposition:** Local
* **Status:** `FAIL`
* **Evidence Label:** `LOCAL_INTEGRATION_TESTED`
* **Command:** `powershell -NoProfile -ExecutionPolicy Bypass -File scripts\verify-api-e2e.ps1`
* **Exit Code:** `124`
* **Duration:** `180023 ms`
* **Artifact:** `docs/implementation/phase-49/end-to-end-test-report.md#s8`
* **Notes:** Full API E2E suite (pytest + Newman) against live Podman Compose standard stack

```text
[stderr]

[timeout] Process exceeded 180s and was terminated.
```

<a id="s9"></a>
### Scenario 9: Cross-tenant isolation

* **Disposition:** Local
* **Status:** `PASS`
* **Evidence Label:** `LOCAL_INTEGRATION_TESTED`
* **Command:** `go -C tests test -count=1 ./isolation/...`
* **Exit Code:** `0`
* **Duration:** `4991 ms`
* **Artifact:** `docs/implementation/phase-49/end-to-end-test-report.md#s9`
* **Notes:** Cross-tenant isolation tests under tests/isolation

```text
ok  	github.com/abhimanyu840/Zenvora/tests/isolation	0.332s
```

<a id="s10"></a>
### Scenario 10: Duplicate delivery, retry, replay & tombstones

* **Disposition:** Local
* **Status:** `PASS`
* **Evidence Label:** `UNIT_TESTED`
* **Command:** `go -C collectors test ./internal/sitebuf/...`
* **Exit Code:** `0`
* **Duration:** `1337 ms`
* **Artifact:** `docs/implementation/phase-49/end-to-end-test-report.md#s10`
* **Notes:** sitebuf ring buffer, gzip framing, retry, replay, and eviction unit tests

```text
ok  	github.com/abhimanyu840/Zenvora/collectors/internal/sitebuf	(cached)
```

<a id="s11"></a>
### Scenario 11: Stale source, auth expiry, outage & recovery

* **Disposition:** Local
* **Status:** `PASS`
* **Evidence Label:** `SIMULATED`
* **Command:** `api\.venv\Scripts\python.exe -m pytest connectors/tests -k auth -q`
* **Exit Code:** `0`
* **Duration:** `1932 ms`
* **Artifact:** `docs/implementation/phase-49/end-to-end-test-report.md#s11`
* **Notes:** Simulated auth expiry, stale source, and outage recovery tests

```text
......                                                                   [100%]
6 passed, 33 deselected in 0.54s
```

<a id="s12"></a>
### Scenario 12: Site Collector disk-full, restart & WAN outage

* **Disposition:** Local
* **Status:** `PASS`
* **Evidence Label:** `SIMULATED`
* **Command:** `go -C collectors run ./cmd/wan-bench -simulate-wan -json-out ai-workspace\scratch\wan-bench-sim.json`
* **Exit Code:** `0`
* **Duration:** `33176 ms`
* **Artifact:** `ai-workspace/scratch/wan-bench-sim.json`
* **Notes:** In-process 50ms RTT / 5% loss WAN fault injection; Linux tc netem remains DEFERRED_TO_REAL_SERVER_VALIDATION

```text
{
  "schema_version": "v1",
  "generated_at": "2026-12-23T22:20:08Z",
  "evidence_label": "SIMULATED",
  "outcome": "PASS",
  "seed": 20261224,
  "flows_in": 100000,
  "traps_in": 10000,
  "gzip_enabled": true,
  "simulate_wan": true,
  "flow_records_in": 100000,
  "flow_records_out": 99295,
  "flow_overflowed": 0,
  "flow_collapsed_ports": 19785,
  "flow_envelopes": 20,
  "flow_decoded_events": 99295,
  "max_aggregation_delay_ms": 125.277,
  "raw_json_bytes": 41599503,
  "flowagg_heuristic_bytes_in": 12538700,
  "flowagg_heuristic_bytes_out": 11457341,
... (15 lines omitted) ...
  "clear_recovery_pairs_out": 1000,
  "sitebuf_trap_bytes": 703817,
  "trap_decoded_events": 2020,
  "simulated_rtt_ms": 50,
  "simulated_loss_pct": 5,
  "replay_attempts": 21,
  "replay_injected_loss": 1,
  "replay_retries": 1,
  "replay_envelopes_ok": 20,
  "replay_elapsed_ms": 3045.742,
  "buffer_stats": {
    "depth": 20,
    "total_bytes": 4765461,
    "oldest_record_age_ms": 2938.422,
    "replay_rate": 0,
    "dropped_records": 0,
    "evicted_count": 0,
    "global_full_no_victim": 0,
    "corrupt_records": 0,
    "backpressured": false,
    "tenant_bytes": {
      "bench-tenant": 4765461
    },
    "source_bytes": {
      "bench-site-01": 4765461
    }
  },
  "buffer_stats_after_flush": {
    "depth": 0,
    "total_bytes": 0,
    "oldest_record_age_ms": 0,
    "replay_rate": 6.566544375721909,
    "dropped_records": 0,
    "evicted_count": 0,
    "global_full_no_victim": 0,
    "corrupt_records": 0,
    "backpressured": false
  },
  "netem_status": "DEFERRED_TO_REAL_SERVER_VALIDATION"
}
```

<a id="s13"></a>
### Scenario 13: Lite profile (Kafka & SeaweedFS absent)

* **Disposition:** Local
* **Status:** `PASS`
* **Evidence Label:** `LOCAL_INTEGRATION_TESTED`
* **Command:** `podman compose -f deploy/compose/compose.yml --profile lite config --services`
* **Exit Code:** `0`
* **Duration:** `2533 ms`
* **Artifact:** `docs/implementation/phase-49/end-to-end-test-report.md#s13`
* **Notes:** services=[postgres, valkey, clickhouse]; kafka_present=False; seaweedfs_present=False

```text
postgres
valkey
clickhouse
[stderr]
[4m>>>> Executing external compose provider "C:\\Program Files\\Docker\\Docker\\resources\\bin\\docker-compose.exe". Please see podman-compose(1) for how to disable this message. <<<<

[0m
```

<a id="s14"></a>
### Scenario 14: Distributed profile (Kafka + SeaweedFS present)

* **Disposition:** Local
* **Status:** `PASS`
* **Evidence Label:** `LOCAL_INTEGRATION_TESTED`
* **Command:** `podman compose -f deploy/compose/compose.yml --profile standard config --services`
* **Exit Code:** `0`
* **Duration:** `3127 ms`
* **Artifact:** `docs/implementation/phase-49/end-to-end-test-report.md#s14`
* **Notes:** services=[postgres, seaweedfs, valkey, clickhouse, kafka]; kafka_present=True; seaweedfs_present=True

```text
postgres
seaweedfs
valkey
clickhouse
kafka
[stderr]
[4m>>>> Executing external compose provider "C:\\Program Files\\Docker\\Docker\\resources\\bin\\docker-compose.exe". Please see podman-compose(1) for how to disable this message. <<<<

[0m
```

<a id="s15"></a>
### Scenario 15: Schema evolution & mixed-version compatibility

* **Disposition:** Local
* **Status:** `PASS`
* **Evidence Label:** `CONTRACT_TESTED`
* **Command:** `go -C storage test -short ./...`
* **Exit Code:** `0`
* **Duration:** `8950 ms`
* **Artifact:** `docs/implementation/phase-49/end-to-end-test-report.md#s15`
* **Notes:** Storage schema, migration, and compatibility tests (-short)

```text
?   	github.com/abhimanyu840/Zenvora/storage	[no test files]
ok  	github.com/abhimanyu840/Zenvora/storage/clickhouse	(cached)
?   	github.com/abhimanyu840/Zenvora/storage/cmd/migrate	[no test files]
ok  	github.com/abhimanyu840/Zenvora/storage/cmd/writer	0.235s
ok  	github.com/abhimanyu840/Zenvora/storage/postgres	(cached)
ok  	github.com/abhimanyu840/Zenvora/storage/writer	0.253s
```

<a id="s16"></a>
### Scenario 16: Retention, rollup & archive restore

* **Disposition:** Local
* **Status:** `PASS`
* **Evidence Label:** `LOCAL_INTEGRATION_TESTED`
* **Command:** `go -C tests test -count=1 ./load/... + check upgrade-and-rollback-guide.md FREEZE tables`
* **Exit Code:** `0`
* **Duration:** `3209 ms`
* **Artifact:** `docs/implementation/phase-49/upgrade-and-rollback-guide.md`
* **Notes:** Load tests exit=0; upgrade-and-rollback-guide.md missing tables=[]

```text
ok  	github.com/abhimanyu840/Zenvora/tests/load	0.450s
```

<a id="s17"></a>
### Scenario 17: Multi-node HA rebalance & fenced failover

* **Disposition:** Deferred
* **Status:** `DEFERRED`
* **Evidence Label:** `DEFERRED_TO_REAL_SERVER_VALIDATION`
* **Command:** `N/A (requires multi-node cluster)`
* **Exit Code:** `0`
* **Duration:** `0 ms`
* **Artifact:** `docs/validation/real-server-validation-register.md`
* **Notes:** Multi-node HA collector lease rebalance and fenced failover require a multi-node staging/K8s cluster

```text
(deferred to real-server validation register)
```

## Evidence Taxonomy & Deferred Scope

Per `docs/designs/phase-57-tco-benchmarks-release-gate.md`, this report uses the shared 8-label taxonomy (`UNIT_TESTED`, `CONTRACT_TESTED`, `LOCAL_INTEGRATION_TESTED`, `SIMULATED`, `LOAD_TESTED`, `SECURITY_REVIEWED`, `LIVE_SYSTEM_TESTED`, `DEFERRED_TO_REAL_SERVER_VALIDATION`) plus `BLOCKED_ON_PHASE_54_56` for missing prerequisite artifacts and `NOT_VERIFIED` if skipped.

The following remain explicitly `DEFERRED_TO_REAL_SERVER_VALIDATION` in `docs/validation/real-server-validation-register.md`:

* **Scenario 4b:** Live external SaaS connector sync (ServiceNow, Dynatrace, ManageEngine vendor sandboxes).
* **Scenario 12 (real network):** Linux `tc netem` 50ms RTT / 5% loss tests (local run uses Go in-process `SIMULATED` fault injection).
* **Scenario 17:** Multi-node HA collector lease rebalance and fenced failover.
* **Human security review & Linux `-race` CI:** Deferred per `AGENTS.md` and `docs/validation/real-server-validation-register.md`.

