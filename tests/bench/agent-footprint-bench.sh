#!/usr/bin/env bash
set -euo pipefail

# Reproducible Linux footprint benchmark comparing Zenvora agent RSS and CPU%
# against otel/opentelemetry-collector-contrib, timberio/vector, telegraf,
# and prom/node-exporter under identical 10s host scrape load over a 30s window.

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
COMPOSE_FILE="$ROOT_DIR/tests/bench/compose.bench.yml"
SCRATCH_DIR="$ROOT_DIR/ai-workspace/scratch"
mkdir -p "$SCRATCH_DIR"
OUT_JSON="$SCRATCH_DIR/agent-footprint-bench.json"

if [[ -n "${CTR:-}" ]]; then
  CTR="$CTR"
elif command -v podman >/dev/null 2>&1; then
  CTR="podman"
elif command -v docker >/dev/null 2>&1; then
  CTR="docker"
else
  echo "[bench] ERROR: neither podman nor docker found in PATH" >&2
  exit 1
fi

BIN_PATH="${ZENVORA_AGENT_BIN:-$ROOT_DIR/agent/target/release/agent-core}"
if [[ ! -x "$BIN_PATH" ]]; then
  echo "[bench] Building Zenvora release binary..."
  cargo build --release --manifest-path "$ROOT_DIR/agent/Cargo.toml"
fi
export ZENVORA_AGENT_BIN="$BIN_PATH"

cleanup() {
  "$CTR" compose -f "$COMPOSE_FILE" down --remove-orphans >/dev/null 2>&1 || true
}
trap cleanup EXIT

echo "[bench] Starting 5-agent comparison stack..."
"$CTR" compose -f "$COMPOSE_FILE" up -d

echo "[bench] Warming up for 5s..."
sleep 5

CONTAINERS=(
  "zenvora-bench-agent"
  "zenvora-bench-otel"
  "zenvora-bench-vector"
  "zenvora-bench-telegraf"
  "zenvora-bench-node-exporter"
)

declare -A RSS_SAMPLES
declare -A CPU_SAMPLES
SAMPLES=6
INTERVAL_SECS=5

for i in $(seq 1 "$SAMPLES"); do
  for c in "${CONTAINERS[@]}"; do
    PID=$("$CTR" inspect --format '{{.State.Pid}}' "$c" 2>/dev/null || echo "0")
    RSS_KB=0
    if [[ "$PID" -gt 0 && -r "/proc/$PID/status" ]]; then
      RSS_KB=$(awk '/^VmRSS:/ {print $2}' "/proc/$PID/status" 2>/dev/null || echo "0")
    else
      MEM_STR=$("$CTR" stats --no-stream --format '{{.MemUsage}}' "$c" 2>/dev/null | awk '{print $1}' || echo "0B")
      RSS_KB=$(echo "$MEM_STR" | awk '
        /GiB$/ { printf "%.0f", $1 * 1024 * 1024; next }
        /MiB$/ { printf "%.0f", $1 * 1024; next }
        /KiB$/ { printf "%.0f", $1; next }
        { print 0 }
      ')
    fi
    CPU_PCT=$("$CTR" stats --no-stream --format '{{.CPUPerc}}' "$c" 2>/dev/null | tr -d '%' || echo "0")
    RSS_SAMPLES["$c"]="${RSS_SAMPLES[$c]:-} ${RSS_KB:-0}"
    CPU_SAMPLES["$c"]="${CPU_SAMPLES[$c]:-} ${CPU_PCT:-0}"
  done
  if (( i < SAMPLES )); then
    sleep "$INTERVAL_SECS"
  fi
done

echo ""
echo "| Agent | Avg VmRSS (MiB) | Peak VmRSS (MiB) | Avg CPU (%) |"
echo "|-------|-----------------|------------------|-------------|"

JSON_ROWS=""
for c in "${CONTAINERS[@]}"; do
  STATS=$(awk -v rss_list="${RSS_SAMPLES[$c]}" -v cpu_list="${CPU_SAMPLES[$c]}" '
    BEGIN {
      n = split(rss_list, r, " ");
      rsum = 0; rmax = 0; rcnt = 0;
      for (i = 1; i <= n; i++) {
        if (r[i] != "") {
          v = r[i] + 0;
          rsum += v;
          if (v > rmax) rmax = v;
          rcnt++;
        }
      }
      m = split(cpu_list, p, " ");
      csum = 0; ccnt = 0;
      for (i = 1; i <= m; i++) {
        if (p[i] != "") {
          csum += (p[i] + 0);
          ccnt++;
        }
      }
      avg_mib = (rcnt > 0) ? (rsum / rcnt) / 1024.0 : 0;
      max_mib = rmax / 1024.0;
      avg_cpu = (ccnt > 0) ? (csum / ccnt) : 0;
      printf "%.2f %.2f %.2f", avg_mib, max_mib, avg_cpu;
    }
  ')
  AVG_MIB=$(echo "$STATS" | awk '{print $1}')
  MAX_MIB=$(echo "$STATS" | awk '{print $2}')
  AVG_CPU=$(echo "$STATS" | awk '{print $3}')
  printf "| %-27s | %15s | %16s | %11s |\n" "$c" "$AVG_MIB" "$MAX_MIB" "$AVG_CPU"
  ROW="{\"container\":\"$c\",\"avg_rss_mib\":$AVG_MIB,\"peak_rss_mib\":$MAX_MIB,\"avg_cpu_pct\":$AVG_CPU}"
  if [[ -z "$JSON_ROWS" ]]; then
    JSON_ROWS="$ROW"
  else
    JSON_ROWS="$JSON_ROWS,$ROW"
  fi
done

printf '{"window_secs":%d,"samples":%d,"results":[%s]}\n' "$((SAMPLES * INTERVAL_SECS))" "$SAMPLES" "$JSON_ROWS" > "$OUT_JSON"
echo ""
echo "[bench] Wrote JSON report to $OUT_JSON"
