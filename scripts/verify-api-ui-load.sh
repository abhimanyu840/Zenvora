#!/usr/bin/env bash
set -euo pipefail

# Zenvora API & UI Load / Latency Verification Runner (TEST-02, TEST-03)
#
# NOTE: For --mode live, --ui-url MUST target a built/proxied production UI server
# (e.g. nginx/caddy serving ui/apps/console/dist), NOT the Vite dev server.

MODE="dry-run"
API_URL="http://127.0.0.1:8000"
UI_URL="http://127.0.0.1:5173"
TOKEN=""
QUERY=""
CONCURRENCY=20
DURATION=60
P95_MAX_MS=1000
MAX_ERROR_RATE=5
LOG_FILE=""

usage() {
  cat <<EOF
Usage: $(basename "$0") [options]

Options:
  --mode <dry-run|live>     Execution mode (default: dry-run)
  --api-url <url>           API base URL (default: http://127.0.0.1:8000)
  --ui-url <url>            UI base URL (default: http://127.0.0.1:5173)
                            NOTE: Live runs must target a built/proxied UI, not Vite dev server.
  --token <tok>             Optional Bearer token for authenticated /api/v1/query_range burst
  --query <promql>          PromQL query (required when --token is passed)
  --concurrency <n>         Concurrent workers per endpoint (default: 20)
  --duration <sec>          Burst duration in seconds per endpoint (default: 60)
  --p95-max-ms <ms>         Maximum allowed p95 latency in ms (default: 1000)
  --max-error-rate <pct>    Abort burst early if error rate exceeds pct (default: 5)
  --log-file <path>         Optional path to tee output logs
  -h, --help                Show this help
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --mode)           MODE="${2:-}"; shift 2 ;;
    --api-url)        API_URL="${2:-}"; shift 2 ;;
    --ui-url)         UI_URL="${2:-}"; shift 2 ;;
    --token)          TOKEN="${2:-}"; shift 2 ;;
    --query)          QUERY="${2:-}"; shift 2 ;;
    --concurrency)    CONCURRENCY="${2:-}"; shift 2 ;;
    --duration)       DURATION="${2:-}"; shift 2 ;;
    --p95-max-ms)     P95_MAX_MS="${2:-}"; shift 2 ;;
    --max-error-rate) MAX_ERROR_RATE="${2:-}"; shift 2 ;;
    --log-file)       LOG_FILE="${2:-}"; shift 2 ;;
    -h|--help)        usage; exit 0 ;;
    *)
      echo "ERROR: Unknown option: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
done

if [[ "$MODE" != "dry-run" && "$MODE" != "live" ]]; then
  echo "ERROR: --mode must be 'dry-run' or 'live', got '${MODE}'" >&2
  exit 2
fi

if [[ -n "$TOKEN" && -z "$QUERY" ]]; then
  echo "ERROR: --query <promql> is required when --token is supplied" >&2
  exit 2
fi

API_URL="${API_URL%/}"
UI_URL="${UI_URL%/}"

if [[ -n "$LOG_FILE" ]]; then
  mkdir -p "$(dirname "$LOG_FILE")"
  exec > >(tee -a "$LOG_FILE") 2>&1
fi

if [[ "$MODE" == "dry-run" ]]; then
  echo "[load] Mode: dry-run"
  echo "[load] API URL: ${API_URL}"
  echo "[load] UI URL:  ${UI_URL} (NOTE: live runs must target built/proxied production UI, not Vite dev server)"
  echo "[load] Concurrency: ${CONCURRENCY}, Duration: ${DURATION}s, p95 max: ${P95_MAX_MS}ms, max error rate: ${MAX_ERROR_RATE}%"
  echo "[load] Planned concurrent urllib bursts:"
  echo "  1) GET ${API_URL}/healthz (concurrency=${CONCURRENCY}, duration=${DURATION}s, p95<=${P95_MAX_MS}ms)"
  if [[ -n "$TOKEN" && -n "$QUERY" ]]; then
    echo "  2) GET ${API_URL}/api/v1/query_range?query=<redacted>&start=<now-300>&end=<now>&step=15 (Bearer auth, concurrency=${CONCURRENCY}, duration=${DURATION}s, p95<=${P95_MAX_MS}ms)"
  else
    echo "  2) GET ${API_URL}/api/v1/query_range [SKIPPED — pass --token and --query to enable]"
  fi
  echo "  3) GET ${UI_URL}/ (expect HTTP 200 + non-empty HTML, concurrency=${CONCURRENCY}, duration=${DURATION}s, p95<=${P95_MAX_MS}ms)"
  echo "STATUS=DRY_RUN"
  exit 0
fi

echo "[load] Mode: live (concurrency=${CONCURRENCY}, duration=${DURATION}s, p95_max_ms=${P95_MAX_MS}, max_error_rate=${MAX_ERROR_RATE}%)"

python3 - "$API_URL" "$UI_URL" "$TOKEN" "$QUERY" "$CONCURRENCY" "$DURATION" "$P95_MAX_MS" "$MAX_ERROR_RATE" <<'PY'
import concurrent.futures
import math
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

api_url, ui_url, token, query, conc_s, dur_s, p95_max_s, max_err_s = sys.argv[1:9]
concurrency = max(1, int(conc_s))
duration = max(1, int(dur_s))
p95_max_ms = float(p95_max_s)
max_error_rate = float(max_err_s)


def percentile(sorted_vals: list[float], pct: float) -> float:
    if not sorted_vals:
        return 0.0
    idx = math.ceil((pct / 100.0) * len(sorted_vals)) - 1
    idx = max(0, min(idx, len(sorted_vals) - 1))
    return sorted_vals[idx]


def run_burst(name: str, url: str, headers: dict[str, str], check_html: bool = False) -> tuple[bool, str]:
    stop_event = threading.Event()
    lock = threading.Lock()
    latencies_ms: list[float] = []
    total = 0
    errors = 0
    aborted = False
    deadline = time.monotonic() + duration

    def worker() -> None:
        nonlocal total, errors, aborted
        while not stop_event.is_set() and time.monotonic() < deadline:
            req = urllib.request.Request(url, headers=headers, method="GET")
            t0 = time.perf_counter()
            ok = False
            try:
                with urllib.request.urlopen(req, timeout=10) as resp:
                    body = resp.read()
                    if resp.status == 200:
                        if check_html:
                            text = body.decode("utf-8", errors="ignore").lower()
                            ok = len(body) > 0 and ("<html" in text or "<!doctype html" in text)
                        else:
                            ok = True
            except (urllib.error.URLError, TimeoutError, OSError):
                ok = False
            elapsed_ms = (time.perf_counter() - t0) * 1000.0
            with lock:
                total += 1
                latencies_ms.append(elapsed_ms)
                if not ok:
                    errors += 1
                if total >= concurrency and ((errors / total) * 100.0) > max_error_rate:
                    aborted = True
                    stop_event.set()

    with concurrent.futures.ThreadPoolExecutor(max_workers=concurrency) as pool:
        futures = [pool.submit(worker) for _ in range(concurrency)]
        for fut in futures:
            fut.result()

    latencies_ms.sort()
    p50 = percentile(latencies_ms, 50)
    p95 = percentile(latencies_ms, 95)
    p99 = percentile(latencies_ms, 99)
    err_rate = (errors / total * 100.0) if total else 100.0
    print(
        f"[load] {name}: total={total} errors={errors} err_rate={err_rate:.2f}% "
        f"p50={p50:.1f}ms p95={p95:.1f}ms p99={p99:.1f}ms aborted={aborted}"
    )
    if aborted:
        return False, f"{name} aborted early: error rate {err_rate:.2f}% > max {max_error_rate}%"
    if errors > 0:
        return False, f"{name} failed: {errors} errors observed"
    if p95 > p95_max_ms:
        return False, f"{name} failed: p95 {p95:.1f}ms > limit {p95_max_ms}ms"
    return True, "ok"


targets: list[tuple[str, str, dict[str, str], bool]] = [
    ("api_healthz", f"{api_url}/healthz", {}, False),
]

if token and query:
    now = int(time.time())
    qs = urllib.parse.urlencode(
        {"query": query, "start": now - 300, "end": now, "step": 15}
    )
    targets.append(
        (
            "api_query_range",
            f"{api_url}/api/v1/query_range?{qs}",
            {"Authorization": f"Bearer {token}"},
            False,
        )
    )

targets.append(("ui_root", f"{ui_url}/", {}, True))

overall_ok = True
for name, url, headers, check_html in targets:
    ok, reason = run_burst(name, url, headers, check_html=check_html)
    if not ok:
        print(f"[load] FAIL: {reason}", file=sys.stderr)
        overall_ok = False
        break

if not overall_ok:
    print("STATUS=FAIL")
    sys.exit(1)

print("STATUS=PASS")
PY
