#!/usr/bin/env bash
set -euo pipefail

MODE="unit"
ZENVORA_URL=""
PROM_URL=""
ZENVORA_TOKEN=""
PROM_TOKEN=""
QUERIES_FILE="scripts/promql-live-queries.json"
REL_TOL="1e-4"
ABS_TOL="1e-6"
WINDOW_SECONDS="900"

usage() {
  cat <<'EOF'
Usage:
  scripts/verify-promql-compliance.sh [--mode unit]
  scripts/verify-promql-compliance.sh --mode live \
    --zenvora-url <url> --prom-url <url> \
    [--zenvora-token <tok>] [--prom-token <tok>] \
    [--queries scripts/promql-live-queries.json] \
    [--rel-tol 1e-4] [--abs-tol 1e-6] \
    [--window-seconds 900]

Modes:
  unit   Run offline pytest suite (api/tests/test_promql.py and api/tests/test_promql_conformance.py).
  live   Execute fixed PromQL queries against Zenvora and upstream Prometheus, compare
         values rounded to step using rel_tol/abs_tol, and exit non-zero on mismatch.
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --mode)
      MODE="${2:-}"
      shift 2
      ;;
    --zenvora-url)
      ZENVORA_URL="${2:-}"
      shift 2
      ;;
    --prom-url)
      PROM_URL="${2:-}"
      shift 2
      ;;
    --zenvora-token)
      ZENVORA_TOKEN="${2:-}"
      shift 2
      ;;
    --prom-token)
      PROM_TOKEN="${2:-}"
      shift 2
      ;;
    --queries)
      QUERIES_FILE="${2:-}"
      shift 2
      ;;
    --rel-tol)
      REL_TOL="${2:-}"
      shift 2
      ;;
    --abs-tol)
      ABS_TOL="${2:-}"
      shift 2
      ;;
    --window-seconds)
      WINDOW_SECONDS="${2:-}"
      shift 2
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "ERROR: Unknown argument: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
done

case "$MODE" in
  unit)
    PYTHON_BIN="python3"
    if [[ -x "api/.venv/bin/python" ]]; then
      PYTHON_BIN="api/.venv/bin/python"
    fi
    PYTHONPATH=.:api "$PYTHON_BIN" -m pytest api/tests/test_promql.py api/tests/test_promql_conformance.py -q
    ;;

  live)
    if [[ -z "$ZENVORA_URL" || -z "$PROM_URL" ]]; then
      echo "ERROR: --mode live requires both --zenvora-url and --prom-url" >&2
      usage >&2
      exit 2
    fi
    if [[ ! -f "$QUERIES_FILE" ]]; then
      echo "ERROR: Queries file not found: $QUERIES_FILE" >&2
      exit 2
    fi

    ZENVORA_URL="$ZENVORA_URL" \
    PROM_URL="$PROM_URL" \
    ZENVORA_TOKEN="$ZENVORA_TOKEN" \
    PROM_TOKEN="$PROM_TOKEN" \
    QUERIES_FILE="$QUERIES_FILE" \
    REL_TOL="$REL_TOL" \
    ABS_TOL="$ABS_TOL" \
    WINDOW_SECONDS="$WINDOW_SECONDS" \
    python3 - <<'PY'
import json
import math
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

zenvora_url = os.environ["ZENVORA_URL"].rstrip("/")
prom_url = os.environ["PROM_URL"].rstrip("/")
zenvora_token = os.environ.get("ZENVORA_TOKEN", "")
prom_token = os.environ.get("PROM_TOKEN", "")
queries_file = os.environ["QUERIES_FILE"]
rel_tol = float(os.environ["REL_TOL"])
abs_tol = float(os.environ["ABS_TOL"])
window_s = int(os.environ["WINDOW_SECONDS"])

DUR_MULT = {"s": 1, "m": 60, "h": 3600, "d": 86400, "w": 604800}


def parse_step(raw: str) -> int:
    raw = str(raw).strip()
    if re.fullmatch(r"\d+", raw):
        return max(1, int(raw))
    total = 0
    pos = 0
    for m in re.finditer(r"(\d+)([smhdw])", raw):
        if m.start() != pos:
            raise ValueError(f"Invalid step: {raw!r}")
        total += int(m.group(1)) * DUR_MULT[m.group(2)]
        pos = m.end()
    if pos != len(raw) or total <= 0:
        raise ValueError(f"Invalid step: {raw!r}")
    return total


def http_get_json(base_url: str, path: str, params: dict[str, str], token: str) -> tuple[int, dict]:
    qs = urllib.parse.urlencode(params)
    url = f"{base_url}{path}?{qs}"
    req = urllib.request.Request(url, method="GET")
    if token:
        req.add_header("Authorization", f"Bearer {token}")
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            return resp.status, json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", errors="replace")
        try:
            parsed = json.loads(body)
        except json.JSONDecodeError:
            parsed = {"raw": body}
        return exc.code, parsed


def parse_float(raw: str) -> float:
    low = str(raw).strip().lower()
    if low == "nan":
        return math.nan
    if low in ("inf", "+inf"):
        return math.inf
    if low == "-inf":
        return -math.inf
    return float(raw)


def close_val(a: float, b: float) -> bool:
    if math.isnan(a) and math.isnan(b):
        return True
    if math.isinf(a) or math.isinf(b):
        return a == b
    return math.isclose(a, b, rel_tol=rel_tol, abs_tol=abs_tol)


def bucket_ts(ts: float, step_s: int) -> int:
    return int(round(ts / step_s) * step_s)


def index_result(payload: dict, qtype: str, step_s: int) -> dict[tuple[tuple[tuple[str, str], ...], int], float]:
    out = {}
    items = payload.get("data", {}).get("result", [])
    for item in items:
        labels = tuple(sorted((str(k), str(v)) for k, v in item.get("metric", {}).items()))
        if qtype == "instant":
            ts, val = item["value"]
            out[(labels, bucket_ts(float(ts), step_s))] = parse_float(val)
        else:
            for ts, val in item.get("values", []):
                out[(labels, bucket_ts(float(ts), step_s))] = parse_float(val)
    return out


with open(queries_file, encoding="utf-8") as fh:
    queries = json.load(fh)

end_ts = int(time.time())
start_ts = end_ts - window_s
failures = 0

print(f"{'ID':<30} {'TYPE':<8} {'STATUS':<8} {'MAX_DELTA':<14} {'DETAIL'}")
print("-" * 96)

for entry in queries:
    qid = entry["id"]
    expr = entry["query"]
    qtype = entry.get("type", "instant")
    step_raw = entry.get("step", "60s")
    step_s = parse_step(step_raw)
    match_mode = entry.get("match", "value_tol")

    if qtype == "instant":
        path = "/api/v1/query"
        params = {"query": expr, "time": str(end_ts)}
    else:
        path = "/api/v1/query_range"
        params = {
            "query": expr,
            "start": str(start_ts),
            "end": str(end_ts),
            "step": str(step_s),
        }

    z_code, z_body = http_get_json(zenvora_url, path, params, zenvora_token)
    p_code, p_body = http_get_json(prom_url, path, params, prom_token)

    if match_mode == "error_400_bad_data":
        z_ok = z_code == 400 and z_body.get("errorType") == "bad_data"
        status = "PASS" if z_ok else "FAIL"
        if not z_ok:
            failures += 1
        print(f"{qid:<30} {qtype:<8} {status:<8} {'n/a':<14} z_code={z_code} p_code={p_code}")
        continue

    if z_code != 200 or p_code != 200:
        failures += 1
        print(f"{qid:<30} {qtype:<8} {'FAIL':<8} {'n/a':<14} http z={z_code} p={p_code}")
        continue

    z_idx = index_result(z_body, qtype, step_s)
    p_idx = index_result(p_body, qtype, step_s)
    all_keys = sorted(set(z_idx) | set(p_idx))
    missing = len(set(z_idx) ^ set(p_idx))
    max_delta = 0.0
    mismatches = 0

    for k in all_keys:
        if k not in z_idx or k not in p_idx:
            mismatches += 1
            continue
        zv, pv = z_idx[k], p_idx[k]
        if not close_val(zv, pv):
            mismatches += 1
        if math.isfinite(zv) and math.isfinite(pv):
            max_delta = max(max_delta, abs(zv - pv))

    if mismatches == 0:
        print(f"{qid:<30} {qtype:<8} {'PASS':<8} {max_delta:<14.6g} points={len(all_keys)}")
    else:
        failures += 1
        print(
            f"{qid:<30} {qtype:<8} {'FAIL':<8} {max_delta:<14.6g} "
            f"mismatches={mismatches} missing={missing}"
        )

if failures > 0:
    print(f"\nFAIL: {failures} PromQL live query check(s) exceeded tolerance.", file=sys.stderr)
    sys.exit(1)
print("\nPASS: All PromQL live query checks matched within tolerance.")
PY
    ;;

  *)
    echo "ERROR: Invalid --mode '$MODE' (expected 'unit' or 'live')" >&2
    usage >&2
    exit 2
    ;;
esac
