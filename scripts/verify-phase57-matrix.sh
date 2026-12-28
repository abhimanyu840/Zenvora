#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SKIP_HEAVY_E2E=0
JSON_OUT="ai-workspace/scratch/phase57-matrix.json"
REPORT_OUT="docs/implementation/phase-49/end-to-end-test-report.md"
MAX_OUTPUT_LINES=60

while [[ $# -gt 0 ]]; do
  case "$1" in
    --skip-heavy-e2e)
      SKIP_HEAVY_E2E=1
      shift
      ;;
    --json-out)
      JSON_OUT="$2"
      shift 2
      ;;
    --report-out)
      REPORT_OUT="$2"
      shift 2
      ;;
    --max-output-lines)
      MAX_OUTPUT_LINES="$2"
      shift 2
      ;;
    -h|--help)
      cat <<'USAGE'
Usage: scripts/verify-phase57-matrix.sh [options]

Options:
  --skip-heavy-e2e          Skip Scenarios 1 and 8 (full Compose E2E suites)
  --json-out <path>         JSON matrix output path (default: ai-workspace/scratch/phase57-matrix.json)
  --report-out <path>       Markdown report output path (default: docs/implementation/phase-49/end-to-end-test-report.md)
  --max-output-lines <n>    Max output lines captured per scenario (default: 60)
  -h, --help                Show this help message
USAGE
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 2
      ;;
  esac
done

PY_BIN="python3"
if [[ -x "$ROOT_DIR/api/.venv/bin/python" ]]; then
  PY_BIN="$ROOT_DIR/api/.venv/bin/python"
fi

exec "$PY_BIN" - "$ROOT_DIR" "$SKIP_HEAVY_E2E" "$JSON_OUT" "$REPORT_OUT" "$MAX_OUTPUT_LINES" <<'PY'
import datetime
import json
import os
import re
import subprocess
import sys
import time
from pathlib import Path

repo_root = Path(sys.argv[1]).resolve()
skip_heavy = sys.argv[2] == "1"
json_out_arg = sys.argv[3]
report_out_arg = sys.argv[4]
max_output_lines = int(sys.argv[5])

scratch_dir = repo_root / "ai-workspace" / "scratch"
scratch_dir.mkdir(parents=True, exist_ok=True)

json_out_path = Path(json_out_arg) if os.path.isabs(json_out_arg) else repo_root / json_out_arg
report_out_path = Path(report_out_arg) if os.path.isabs(report_out_arg) else repo_root / report_out_arg
json_out_path.parent.mkdir(parents=True, exist_ok=True)
report_out_path.parent.mkdir(parents=True, exist_ok=True)

timestamp_utc = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
try:
    git_head = subprocess.check_output(
        ["git", "-C", str(repo_root), "rev-parse", "--short", "HEAD"],
        stderr=subprocess.DEVNULL,
        text=True,
    ).strip()
except Exception:
    git_head = "unknown"

py_bin = sys.executable
compose_file = repo_root / "deploy" / "compose" / "compose.yml"
upgrade_guide = repo_root / "docs" / "implementation" / "phase-49" / "upgrade-and-rollback-guide.md"
wan_bench_json = scratch_dir / "wan-bench.json"
wan_bench_sim_json = scratch_dir / "wan-bench-sim.json"


def test_artifact_pattern(rel_path: str, pattern: str, name: str) -> dict:
    full_path = repo_root / rel_path
    if not full_path.exists():
        return {
            "name": name,
            "path": rel_path,
            "pattern": pattern,
            "present": False,
            "line": None,
            "status": "BLOCKED_ON_PHASE_54_56",
            "detail": f"File not found: {rel_path}",
        }
    if not pattern:
        return {
            "name": name,
            "path": rel_path,
            "pattern": "(file exists)",
            "present": True,
            "line": None,
            "status": "PASS",
            "detail": "Present on disk",
        }
    regex = re.compile(pattern)
    for idx, line in enumerate(full_path.read_text(encoding="utf-8", errors="ignore").splitlines(), start=1):
        if regex.search(line):
            return {
                "name": name,
                "path": rel_path,
                "pattern": pattern,
                "present": True,
                "line": idx,
                "status": "PASS",
                "detail": f"{rel_path}:{idx}",
            }
    return {
        "name": name,
        "path": rel_path,
        "pattern": pattern,
        "present": False,
        "line": None,
        "status": "BLOCKED_ON_PHASE_54_56",
        "detail": f"Pattern '{pattern}' not found in {rel_path}",
    }


def trim_output(text: str, max_lines: int) -> str:
    if not text or not text.strip():
        return "(no output)"
    lines = text.splitlines()
    if len(lines) <= max_lines:
        return "\n".join(lines).rstrip()
    head_count = max_lines // 3
    tail_count = max_lines - head_count
    omitted = len(lines) - head_count - tail_count
    head = lines[:head_count]
    tail = lines[-tail_count:]
    return "\n".join(head + [f"... ({omitted} lines omitted) ..."] + tail).rstrip()


def run_cmd(cmd: list[str], timeout_sec: int = 180) -> dict:
    start = time.monotonic()
    stdout = ""
    stderr = ""
    exit_code = -1
    try:
        proc = subprocess.run(
            cmd,
            cwd=str(repo_root),
            capture_output=True,
            text=True,
            timeout=timeout_sec,
        )
        exit_code = proc.returncode
        stdout = proc.stdout or ""
        stderr = proc.stderr or ""
    except subprocess.TimeoutExpired as exc:
        exit_code = 124
        stdout = exc.stdout if isinstance(exc.stdout, str) else ""
        stderr = (exc.stderr if isinstance(exc.stderr, str) else "") + f"\n[timeout] Process exceeded {timeout_sec}s and was terminated."
    except Exception as exc:
        exit_code = -1
        stderr = str(exc)
    duration_ms = int((time.monotonic() - start) * 1000)
    combined = stdout.rstrip()
    if stderr.strip():
        if combined:
            combined += "\n"
        combined += "[stderr]\n" + stderr.rstrip()
    return {
        "exit_code": exit_code,
        "duration_ms": duration_ms,
        "stdout": stdout,
        "stderr": stderr,
        "output": combined,
    }


print("[p57-matrix] 1. Running Phase 54-56 artifact pre-flight checks...")
preflight = [
    test_artifact_pattern("gateway/internal/sink/sink.go", r"type LiteSink struct", "LiteSink durable WAL (struct)"),
    test_artifact_pattern("gateway/internal/sink/sink.go", r"WAL|wal", "LiteSink durable WAL (WAL ref)"),
    test_artifact_pattern("collectors/internal/sitebuf/buffer.go", r"zsb1FlagGzip", "sitebuf gzip framing (zsb1FlagGzip)"),
    test_artifact_pattern("collectors/internal/shard/lease.go", "", "collector shard lease (shard/lease.go)"),
    test_artifact_pattern("storage/writer/flows_cold_archiver.go", r"func \(a \*FlowsColdArchiver\) RestoreFlows", "FlowsColdArchiver.RestoreFlows"),
]

preflight_ok = True
for pf in preflight:
    print(f"  [{pf['status']}] {pf['name']} -> {pf['detail']}")
    if pf["status"] != "PASS":
        preflight_ok = False

results: list[dict] = []


def add_result(
    sid: str,
    name: str,
    cmd_display: str,
    evidence_label: str,
    disposition: str,
    status: str,
    artifact: str,
    exit_code: int,
    duration_ms: int,
    notes: str,
    output_snippet: str,
) -> None:
    results.append({
        "id": sid,
        "name": name,
        "command": cmd_display,
        "evidence_label": evidence_label,
        "disposition": disposition,
        "status": status,
        "artifact": artifact,
        "exit_code": exit_code,
        "duration_ms": duration_ms,
        "notes": notes,
        "output": output_snippet,
    })
    print(f"  [S{sid}] {status} | {evidence_label} | {name} ({duration_ms}ms)")


print("[p57-matrix] 2. Executing 17-scenario E2E matrix (18 rows with 4a/4b split)...")

# Scenario 1
if skip_heavy:
    add_result("1", "Native host agent ingestion", "bash scripts/verify-vertical-slice.sh",
               "NOT_VERIFIED", "Local", "SKIPPED", "docs/implementation/phase-49/end-to-end-test-report.md#s1",
               0, 0, "Skipped via --skip-heavy-e2e flag", "(skipped via --skip-heavy-e2e)")
else:
    r = run_cmd(["bash", str(repo_root / "scripts" / "verify-vertical-slice.sh")])
    add_result("1", "Native host agent ingestion", "bash scripts/verify-vertical-slice.sh",
               "LOCAL_INTEGRATION_TESTED", "Local", "PASS" if r["exit_code"] == 0 else "FAIL",
               "docs/implementation/phase-49/end-to-end-test-report.md#s1",
               r["exit_code"], r["duration_ms"],
               "Full vertical slice: Podman Compose standard + migrate + pki + writer + gateway + api + Rust agent-core + ClickHouse + SSE + footprint + UI build",
               trim_output(r["output"], max_output_lines))

# Scenario 2
r = run_cmd(["go", "-C", "collectors", "test", "./internal/..."])
add_result("2", "Agentless collector polling", "go -C collectors test ./internal/...",
           "UNIT_TESTED", "Local", "PASS" if r["exit_code"] == 0 else "FAIL",
           "docs/implementation/phase-49/end-to-end-test-report.md#s2",
           r["exit_code"], r["duration_ms"],
           "Runs all Go collector internal package unit tests",
           trim_output(r["output"], max_output_lines))

# Scenario 3
r = run_cmd(["go", "-C", "collectors", "run", "./cmd/wan-bench", "-json-out", str(wan_bench_json)])
add_result("3", "Site Collector forwarding", "go -C collectors run ./cmd/wan-bench -json-out ai-workspace/scratch/wan-bench.json",
           "CONTRACT_TESTED", "Local", "PASS" if (r["exit_code"] == 0 and wan_bench_json.exists()) else "FAIL",
           "ai-workspace/scratch/wan-bench.json",
           r["exit_code"], r["duration_ms"],
           "Deterministic 100k-flow / 10k-trap flowagg -> protobuf Envelope -> gzip sitebuf round-trip",
           trim_output(r["output"], max_output_lines))

# Scenario 4a
r = run_cmd([py_bin, "-m", "pytest", "connectors/tests", "-q"])
add_result("4a", "External connector sync (MockServiceNowServer)", f"{py_bin} -m pytest connectors/tests -q",
           "CONTRACT_TESTED", "Local", "PASS" if r["exit_code"] == 0 else "FAIL",
           "docs/implementation/phase-49/end-to-end-test-report.md#s4a",
           r["exit_code"], r["duration_ms"],
           "Local MockServiceNowServer contract and connector sync tests",
           trim_output(r["output"], max_output_lines))

# Scenario 4b
add_result("4b", "External connector sync (live SaaS tenant)", "N/A (requires live vendor sandbox)",
           "DEFERRED_TO_REAL_SERVER_VALIDATION", "Deferred", "DEFERRED",
           "docs/validation/real-server-validation-register.md", 0, 0,
           "Live ServiceNow / Dynatrace / ManageEngine SaaS sync requires external tenant credentials and sandbox",
           "(deferred to real-server validation register)")

# Scenario 5
r = run_cmd([py_bin, "-m", "pytest", "connectors/tests", "-k", "resolution", "-q"])
add_result("5", "Entity resolution & provenance", f"{py_bin} -m pytest connectors/tests -k resolution -q",
           "UNIT_TESTED", "Local", "PASS" if r["exit_code"] == 0 else "FAIL",
           "docs/implementation/phase-49/end-to-end-test-report.md#s5",
           r["exit_code"], r["duration_ms"],
           "Weighted entity resolution and provenance scoring tests",
           trim_output(r["output"], max_output_lines))

# Scenario 6
r = run_cmd([py_bin, "-m", "pytest", "tests/contracts/test_phase48_conformance.py", "-q"])
add_result("6", "Attribute conflict handling", f"{py_bin} -m pytest tests/contracts/test_phase48_conformance.py -q",
           "CONTRACT_TESTED", "Local", "PASS" if r["exit_code"] == 0 else "FAIL",
           "docs/implementation/phase-49/end-to-end-test-report.md#s6",
           r["exit_code"], r["duration_ms"],
           "Phase 48 conformance contract tests including attribute conflict handling",
           trim_output(r["output"], max_output_lines))

# Scenario 7
r = run_cmd([py_bin, "-m", "pytest", "api/tests", "-k", "normalize", "-q"])
s7_status = "PASS" if r["exit_code"] == 0 else "FAIL"
s7_note = "API normalization unit tests"
if r["exit_code"] == 5:
    s7_status = "FAIL"
    s7_note = "pytest exit code 5: no tests matched -k normalize"
add_result("7", "Metric/log/event normalization", f"{py_bin} -m pytest api/tests -k normalize -q",
           "UNIT_TESTED", "Local", s7_status,
           "docs/implementation/phase-49/end-to-end-test-report.md#s7",
           r["exit_code"], r["duration_ms"], s7_note,
           trim_output(r["output"], max_output_lines))

# Scenario 8
if skip_heavy:
    add_result("8", "Local persistence & local-first reads", "bash scripts/verify-api-e2e.sh",
               "NOT_VERIFIED", "Local", "SKIPPED", "docs/implementation/phase-49/end-to-end-test-report.md#s8",
               0, 0, "Skipped via --skip-heavy-e2e flag", "(skipped via --skip-heavy-e2e)")
else:
    r = run_cmd(["bash", str(repo_root / "scripts" / "verify-api-e2e.sh")])
    add_result("8", "Local persistence & local-first reads", "bash scripts/verify-api-e2e.sh",
               "LOCAL_INTEGRATION_TESTED", "Local", "PASS" if r["exit_code"] == 0 else "FAIL",
               "docs/implementation/phase-49/end-to-end-test-report.md#s8",
               r["exit_code"], r["duration_ms"],
               "Full API E2E suite (pytest + Newman) against live Podman Compose standard stack",
               trim_output(r["output"], max_output_lines))

# Scenario 9
r = run_cmd(["go", "-C", "tests", "test", "-count=1", "./isolation/..."])
add_result("9", "Cross-tenant isolation", "go -C tests test -count=1 ./isolation/...",
           "LOCAL_INTEGRATION_TESTED", "Local", "PASS" if r["exit_code"] == 0 else "FAIL",
           "docs/implementation/phase-49/end-to-end-test-report.md#s9",
           r["exit_code"], r["duration_ms"],
           "Cross-tenant isolation tests under tests/isolation",
           trim_output(r["output"], max_output_lines))

# Scenario 10
sitebuf_pf = next(pf for pf in preflight if pf["name"].startswith("sitebuf gzip"))
if sitebuf_pf["status"] != "PASS":
    add_result("10", "Duplicate delivery, retry, replay & tombstones", "go -C collectors test ./internal/sitebuf/...",
               "BLOCKED_ON_PHASE_54_56", "Local", "BLOCKED_ON_PHASE_54_56",
               "docs/implementation/phase-49/end-to-end-test-report.md#s10", 1, 0,
               f"Pre-flight failed: {sitebuf_pf['detail']}", sitebuf_pf["detail"])
else:
    r = run_cmd(["go", "-C", "collectors", "test", "./internal/sitebuf/..."])
    add_result("10", "Duplicate delivery, retry, replay & tombstones", "go -C collectors test ./internal/sitebuf/...",
               "UNIT_TESTED", "Local", "PASS" if r["exit_code"] == 0 else "FAIL",
               "docs/implementation/phase-49/end-to-end-test-report.md#s10",
               r["exit_code"], r["duration_ms"],
               "sitebuf ring buffer, gzip framing, retry, replay, and eviction unit tests",
               trim_output(r["output"], max_output_lines))

# Scenario 11
r = run_cmd([py_bin, "-m", "pytest", "connectors/tests", "-k", "auth", "-q"])
s11_status = "PASS" if r["exit_code"] == 0 else "FAIL"
s11_note = "Simulated auth expiry, stale source, and outage recovery tests"
if r["exit_code"] == 5:
    s11_status = "FAIL"
    s11_note = "pytest exit code 5: no tests matched -k auth"
add_result("11", "Stale source, auth expiry, outage & recovery", f"{py_bin} -m pytest connectors/tests -k auth -q",
           "SIMULATED", "Local", s11_status,
           "docs/implementation/phase-49/end-to-end-test-report.md#s11",
           r["exit_code"], r["duration_ms"], s11_note,
           trim_output(r["output"], max_output_lines))

# Scenario 12
r = run_cmd(["go", "-C", "collectors", "run", "./cmd/wan-bench", "-simulate-wan", "-json-out", str(wan_bench_sim_json)])
add_result("12", "Site Collector disk-full, restart & WAN outage",
           "go -C collectors run ./cmd/wan-bench -simulate-wan -json-out ai-workspace/scratch/wan-bench-sim.json",
           "SIMULATED", "Local", "PASS" if (r["exit_code"] == 0 and wan_bench_sim_json.exists()) else "FAIL",
           "ai-workspace/scratch/wan-bench-sim.json",
           r["exit_code"], r["duration_ms"],
           "In-process 50ms RTT / 5% loss WAN fault injection; Linux tc netem remains DEFERRED_TO_REAL_SERVER_VALIDATION",
           trim_output(r["output"], max_output_lines))

# Scenario 13
r = run_cmd(["podman", "compose", "-f", str(compose_file), "--profile", "lite", "config", "--services"])
services_lite = [s.strip() for s in r["stdout"].splitlines() if s.strip()]
has_kafka_lite = "kafka" in services_lite
has_seaweed_lite = "seaweedfs" in services_lite
add_result("13", "Lite profile (Kafka & SeaweedFS absent)",
           "podman compose -f deploy/compose/compose.yml --profile lite config --services",
           "LOCAL_INTEGRATION_TESTED", "Local",
           "PASS" if (r["exit_code"] == 0 and not has_kafka_lite and not has_seaweed_lite) else "FAIL",
           "docs/implementation/phase-49/end-to-end-test-report.md#s13",
           r["exit_code"], r["duration_ms"],
           f"services=[{', '.join(services_lite)}]; kafka_present={has_kafka_lite}; seaweedfs_present={has_seaweed_lite}",
           trim_output(r["output"], max_output_lines))

# Scenario 14
r = run_cmd(["podman", "compose", "-f", str(compose_file), "--profile", "standard", "config", "--services"])
services_std = [s.strip() for s in r["stdout"].splitlines() if s.strip()]
has_kafka_std = "kafka" in services_std
has_seaweed_std = "seaweedfs" in services_std
add_result("14", "Distributed profile (Kafka + SeaweedFS present)",
           "podman compose -f deploy/compose/compose.yml --profile standard config --services",
           "LOCAL_INTEGRATION_TESTED", "Local",
           "PASS" if (r["exit_code"] == 0 and has_kafka_std and has_seaweed_std) else "FAIL",
           "docs/implementation/phase-49/end-to-end-test-report.md#s14",
           r["exit_code"], r["duration_ms"],
           f"services=[{', '.join(services_std)}]; kafka_present={has_kafka_std}; seaweedfs_present={has_seaweed_std}",
           trim_output(r["output"], max_output_lines))

# Scenario 15
r = run_cmd(["go", "-C", "storage", "test", "-short", "./..."])
add_result("15", "Schema evolution & mixed-version compatibility", "go -C storage test -short ./...",
           "CONTRACT_TESTED", "Local", "PASS" if r["exit_code"] == 0 else "FAIL",
           "docs/implementation/phase-49/end-to-end-test-report.md#s15",
           r["exit_code"], r["duration_ms"],
           "Storage schema, migration, and compatibility tests (-short)",
           trim_output(r["output"], max_output_lines))

# Scenario 16
restore_pf = next(pf for pf in preflight if pf["name"] == "FlowsColdArchiver.RestoreFlows")
if restore_pf["status"] != "PASS":
    add_result("16", "Retention, rollup & archive restore",
               "go -C tests test -count=1 ./load/... + upgrade-and-rollback-guide.md",
               "BLOCKED_ON_PHASE_54_56", "Local", "BLOCKED_ON_PHASE_54_56",
               "docs/implementation/phase-49/upgrade-and-rollback-guide.md", 1, 0,
               f"Pre-flight failed: {restore_pf['detail']}", restore_pf["detail"])
else:
    r = run_cmd(["go", "-C", "tests", "test", "-count=1", "./load/..."])
    expected_tables = ["metrics_samples", "logs", "events", "flows_raw", "otel_traces"]
    guide_text = upgrade_guide.read_text(encoding="utf-8", errors="ignore") if upgrade_guide.exists() else ""
    missing_tables = [t for t in expected_tables if t not in guide_text]
    add_result("16", "Retention, rollup & archive restore",
               "go -C tests test -count=1 ./load/... + check upgrade-and-rollback-guide.md FREEZE tables",
               "LOCAL_INTEGRATION_TESTED", "Local",
               "PASS" if (r["exit_code"] == 0 and not missing_tables) else "FAIL",
               "docs/implementation/phase-49/upgrade-and-rollback-guide.md",
               r["exit_code"], r["duration_ms"],
               f"Load tests exit={r['exit_code']}; upgrade-and-rollback-guide.md missing tables=[{', '.join(missing_tables)}]",
               trim_output(r["output"], max_output_lines))

# Scenario 17
add_result("17", "Multi-node HA rebalance & fenced failover", "N/A (requires multi-node cluster)",
           "DEFERRED_TO_REAL_SERVER_VALIDATION", "Deferred", "DEFERRED",
           "docs/validation/real-server-validation-register.md", 0, 0,
           "Multi-node HA collector lease rebalance and fenced failover require a multi-node staging/K8s cluster",
           "(deferred to real-server validation register)")

pass_count = sum(1 for row in results if row["status"] == "PASS")
fail_count = sum(1 for row in results if row["status"] == "FAIL")
blocked_count = sum(1 for row in results if row["status"] == "BLOCKED_ON_PHASE_54_56")
skipped_count = sum(1 for row in results if row["status"] == "SKIPPED")
deferred_count = sum(1 for row in results if row["status"] == "DEFERRED")

matrix = {
    "schema_version": "1.0",
    "timestamp_utc": timestamp_utc,
    "git_head": git_head,
    "environment": "LOCAL_LINUX_PODMAN",
    "preflight_ok": preflight_ok,
    "preflight": preflight,
    "summary": {
        "total_rows": len(results),
        "pass": pass_count,
        "fail": fail_count,
        "blocked": blocked_count,
        "skipped": skipped_count,
        "deferred": deferred_count,
    },
    "scenarios": results,
}

json_out_path.write_text(json.dumps(matrix, indent=2) + "\n", encoding="utf-8")
print(f"[p57-matrix] 3. Wrote JSON matrix to {json_out_path}")

md = [
    "# Phase 57 End-to-End Test Report (17-Scenario Matrix)",
    "",
    f"* **Generated (UTC):** `{timestamp_utc}`",
    f"* **Baseline Commit:** `{git_head}`",
    "* **Environment:** `LOCAL_LINUX_PODMAN` (Ubuntu Linux, Bash, Podman Compose)",
    "* **Runner:** `scripts/verify-phase57-matrix.sh`",
    f"* **Machine-Readable Output:** `{json_out_arg}`",
    f"* **Summary:** `{pass_count} PASS` / `{fail_count} FAIL` / `{blocked_count} BLOCKED_ON_PHASE_54_56` / `{skipped_count} SKIPPED` / `{deferred_count} DEFERRED` (total `{len(results)}` rows; 17 scenarios with 4a/4b split)",
    "",
    "## Phase 54-56 Artifact Pre-Flight",
    "",
    "| Artifact | Path | Pattern | Status | Detail |",
    "| --- | --- | --- | --- | --- |",
]
for pf in preflight:
    md.append(f"| {pf['name']} | `{pf['path']}` | `{pf['pattern']}` | `{pf['status']}` | {pf['detail']} |")

md += [
    "",
    "## 17-Scenario Disposition Summary",
    "",
    "| # | Scenario | Disposition | Status | Evidence Label | Exit | Duration (ms) | Artifact |",
    "| --- | --- | --- | --- | --- | --- | --- | --- |",
]
for row in results:
    md.append(f"| {row['id']} | {row['name']} | {row['disposition']} | `{row['status']}` | `{row['evidence_label']}` | {row['exit_code']} | {row['duration_ms']} | `{row['artifact']}` |")

md += ["", "## Detailed Scenario Evidence", ""]
for row in results:
    anchor = f"s{row['id']}"
    md += [
        f'<a id="{anchor}"></a>',
        f"### Scenario {row['id']}: {row['name']}",
        "",
        f"* **Disposition:** {row['disposition']}",
        f"* **Status:** `{row['status']}`",
        f"* **Evidence Label:** `{row['evidence_label']}`",
        f"* **Command:** `{row['command']}`",
        f"* **Exit Code:** `{row['exit_code']}`",
        f"* **Duration:** `{row['duration_ms']} ms`",
        f"* **Artifact:** `{row['artifact']}`",
        f"* **Notes:** {row['notes']}",
        "",
        "```text",
        row["output"],
        "```",
        "",
    ]

md += [
    "## Evidence Taxonomy & Deferred Scope",
    "",
    "Per `docs/designs/phase-57-tco-benchmarks-release-gate.md`, this report uses the shared 8-label taxonomy (`UNIT_TESTED`, `CONTRACT_TESTED`, `LOCAL_INTEGRATION_TESTED`, `SIMULATED`, `LOAD_TESTED`, `SECURITY_REVIEWED`, `LIVE_SYSTEM_TESTED`, `DEFERRED_TO_REAL_SERVER_VALIDATION`) plus `BLOCKED_ON_PHASE_54_56` for missing prerequisite artifacts and `NOT_VERIFIED` if skipped.",
    "",
    "The following remain explicitly `DEFERRED_TO_REAL_SERVER_VALIDATION` in `docs/validation/real-server-validation-register.md`:",
    "",
    "* **Scenario 4b:** Live external SaaS connector sync (ServiceNow, Dynatrace, ManageEngine vendor sandboxes).",
    "* **Scenario 12 (real network):** Linux `tc netem` 50ms RTT / 5% loss tests (local run uses Go in-process `SIMULATED` fault injection).",
    "* **Scenario 17:** Multi-node HA collector lease rebalance and fenced failover.",
    "* **Human security review & Linux `-race` CI:** Deferred per `AGENTS.md` and `docs/validation/real-server-validation-register.md`.",
    "",
]

report_out_path.write_text("\n".join(md), encoding="utf-8")
print(f"[p57-matrix] 4. Wrote report to {report_out_path}")
print(f"[p57-matrix] DONE: {pass_count} PASS, {fail_count} FAIL, {blocked_count} BLOCKED, {skipped_count} SKIPPED, {deferred_count} DEFERRED")

sys.exit(1 if (fail_count > 0 or blocked_count > 0) else 0)
PY
