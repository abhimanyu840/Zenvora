#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REPORT_DIR="$ROOT_DIR/ai-workspace/scale-reports"
mkdir -p "$REPORT_DIR"

PROFILE="smoke"
while [[ $# -gt 0 ]]; do
  case "$1" in
    --profile)
      if [[ $# -lt 2 ]]; then
        echo "ERROR: --profile requires a value (smoke|1h-500k|24h-soak|churn-1m)" >&2
        exit 2
      fi
      PROFILE="$2"
      shift 2
      ;;
    --profile=*)
      PROFILE="${1#*=}"
      shift
      ;;
    -h|--help)
      echo "Usage: bash scripts/run-scale-benchmark.sh [--profile smoke|1h-500k|24h-soak|churn-1m]"
      echo "Env overrides: ZENVORA_GATEWAY_ADDR, ZENVORA_API_URL, ZENVORA_CH_DSN,"
      echo "               ZENVORA_GATEWAY_METRICS_URL, ZENVORA_WRITER_METRICS_URL,"
      echo "               ZENVORA_CA_CERT, ZENVORA_CA_KEY, ZENVORA_TENANT_ID,"
      echo "               ZENVORA_VERIFY_CLICKHOUSE, ZENVORA_API_TOKEN (never echoed)"
      exit 0
      ;;
    *)
      echo "ERROR: unknown argument: $1" >&2
      exit 2
      ;;
  esac
done

case "$PROFILE" in
  smoke|1h-500k|24h-soak|churn-1m) ;;
  *)
    echo "ERROR: invalid --profile '$PROFILE' (expected smoke|1h-500k|24h-soak|churn-1m)" >&2
    exit 2
    ;;
esac

GATEWAY_ADDR="${ZENVORA_GATEWAY_ADDR:-127.0.0.1:9443}"
API_URL="${ZENVORA_API_URL:-http://127.0.0.1:8000}"
CH_DSN="${ZENVORA_CH_DSN:-clickhouse://default:dev_ch_pw@127.0.0.1:9000/zenvora}"
GATEWAY_METRICS_URL="${ZENVORA_GATEWAY_METRICS_URL:-http://127.0.0.1:8081/metrics}"
WRITER_METRICS_URL="${ZENVORA_WRITER_METRICS_URL:-http://127.0.0.1:8083/metrics}"
CA_CERT="${ZENVORA_CA_CERT:-$ROOT_DIR/deploy/certs/ca.crt}"
CA_KEY="${ZENVORA_CA_KEY:-$ROOT_DIR/deploy/certs/ca.key}"
TENANT_ID="${ZENVORA_TENANT_ID:-}"
VERIFY_CH="${ZENVORA_VERIFY_CLICKHOUSE:-false}"

TIMESTAMP="$(date -u +%Y%m%dT%H%M%SZ)"
JSON_REPORT="$REPORT_DIR/${TIMESTAMP}-${PROFILE}.json"
MD_REPORT="$REPORT_DIR/${TIMESTAMP}-${PROFILE}.md"
RSS_LOG="$REPORT_DIR/${TIMESTAMP}-${PROFILE}.rss.log"

OS_NAME="$(uname -s 2>/dev/null || echo unknown)"
UNAME_ALL="$(uname -a 2>/dev/null || echo unknown)"
CPU_COUNT="$(nproc 2>/dev/null || getconf _NPROCESSORS_ONLN 2>/dev/null || echo 0)"
MEM_GB=0
if [[ -r /proc/meminfo ]]; then
  MEM_KB="$(awk '/^MemTotal:/ {print $2}' /proc/meminfo 2>/dev/null || echo 0)"
  MEM_GB=$(( MEM_KB / 1024 / 1024 ))
fi

CERTIFICATION_NOTE="Target-hardware check: Linux host detected"
if [[ "$OS_NAME" != "Linux" ]]; then
  CERTIFICATION_NOTE="NON-CERTIFYING: host OS is ${OS_NAME} (not Linux). Heavy profiles (1h-500k, 24h-soak) remain PENDING_RUN on dedicated Linux benchmark hardware."
  if [[ "$PROFILE" == "1h-500k" || "$PROFILE" == "24h-soak" ]]; then
    echo "WARNING: $CERTIFICATION_NOTE" >&2
  fi
elif [[ "$PROFILE" == "1h-500k" || "$PROFILE" == "24h-soak" ]]; then
  if (( CPU_COUNT < 16 || MEM_GB < 32 )); then
    CERTIFICATION_NOTE="NON-CERTIFYING: host has ${CPU_COUNT} CPUs and ${MEM_GB} GiB RAM (< 16 CPUs / 32 GiB RAM baseline). Results are diagnostic only; target-hardware gate remains PENDING_RUN."
    echo "WARNING: $CERTIFICATION_NOTE" >&2
  fi
fi

# Never echo ZENVORA_API_TOKEN or DSN credentials.
TOKEN_STATUS="unset"
if [[ -n "${ZENVORA_API_TOKEN:-}" ]]; then
  TOKEN_STATUS="set"
fi

echo "[bench] profile=${PROFILE} os=${OS_NAME} cpus=${CPU_COUNT} mem_gb=${MEM_GB} api_token=${TOKEN_STATUS}"
echo "[bench] report_json=${JSON_REPORT}"
echo "[bench] report_md=${MD_REPORT}"

if [[ ! -f "$CA_CERT" || ! -f "$CA_KEY" ]]; then
  echo "ERROR: CA cert/key missing ($CA_CERT, $CA_KEY). Generate dev PKI or set ZENVORA_CA_CERT/ZENVORA_CA_KEY." >&2
  exit 1
fi

LOAD_ARGS=(
  --gateway-addr "$GATEWAY_ADDR"
  --ca-cert "$CA_CERT"
  --ca-key "$CA_KEY"
  --ch-dsn "$CH_DSN"
  --gateway-metrics-url "$GATEWAY_METRICS_URL"
  --writer-metrics-url "$WRITER_METRICS_URL"
  --api-url "$API_URL"
  --report-path "$JSON_REPORT"
  --profile-stages
)

if [[ -n "$TENANT_ID" ]]; then
  LOAD_ARGS+=(--tenant-id "$TENANT_ID")
fi
if [[ "$VERIFY_CH" == "true" || "$VERIFY_CH" == "1" ]]; then
  LOAD_ARGS+=(--verify-clickhouse)
fi

case "$PROFILE" in
  smoke)
    LOAD_ARGS+=(
      --hosts 100
      --samples-per-batch 100
      --workers 16
      --duration 30s
      --target-rps 10000
      --max-drop-rate 0.001
    )
    ;;
  1h-500k)
    LOAD_ARGS+=(
      --hosts 10000
      --samples-per-batch 200
      --workers 200
      --duration 1h
      --target-rps 500000
      --max-drop-rate 0.001
      --query-concurrency 16
      --promql-p95-max 1s
    )
    ;;
  24h-soak)
    LOAD_ARGS+=(
      --hosts 10000
      --samples-per-batch 200
      --workers 200
      --duration 24h
      --target-rps 500000
      --max-drop-rate 0.001
      --query-concurrency 16
      --promql-p95-max 1s
    )
    ;;
  churn-1m)
    LOAD_ARGS+=(
      --hosts 1000
      --samples-per-batch 200
      --workers 100
      --duration 10m
      --target-rps 100000
      --series-target 1000000
      --churn-interval 60s
      --max-drop-rate 0.001
    )
    ;;
esac

RSS_PID=""
cleanup() {
  if [[ -n "$RSS_PID" ]] && kill -0 "$RSS_PID" 2>/dev/null; then
    kill "$RSS_PID" 2>/dev/null || true
    wait "$RSS_PID" 2>/dev/null || true
  fi
}
trap cleanup EXIT

capture_rss_snapshot() {
  {
    echo "=== $(date -u +%Y-%m-%dT%H:%M:%SZ) ==="
    ps -eo pid,comm,rss,vsz,%cpu --sort=-rss 2>/dev/null | head -n 15 || true
    if [[ -r /sys/fs/cgroup/memory.current ]]; then
      echo "cgroup_memory_current_bytes=$(cat /sys/fs/cgroup/memory.current)"
    elif [[ -r /sys/fs/cgroup/memory/memory.usage_in_bytes ]]; then
      echo "cgroup_memory_current_bytes=$(cat /sys/fs/cgroup/memory/memory.usage_in_bytes)"
    fi
  } >>"$RSS_LOG"
}

if [[ "$PROFILE" == "24h-soak" || "$PROFILE" == "1h-500k" ]]; then
  capture_rss_snapshot
  (
    while true; do
      sleep 60
      capture_rss_snapshot
    done
  ) &
  RSS_PID=$!
fi

# Note: ZENVORA_API_TOKEN is inherited via process env and never passed on argv or logged.
STATUS="PASS"
EXIT_CODE=0
set +e
(cd "$ROOT_DIR/tests" && go run ./load "${LOAD_ARGS[@]}")
EXIT_CODE=$?
set -e
if [[ $EXIT_CODE -ne 0 ]]; then
  STATUS="FAIL"
fi

if [[ "$PROFILE" == "24h-soak" || "$PROFILE" == "1h-500k" ]]; then
  capture_rss_snapshot
fi

cat >"$MD_REPORT" <<EOF
# Zenvora Scale Benchmark Report (${PROFILE})

- **Timestamp (UTC):** ${TIMESTAMP}
- **Profile:** \`${PROFILE}\`
- **Status:** \`${STATUS}\` (exit code ${EXIT_CODE})
- **Host:** \`${UNAME_ALL}\`
- **CPUs / RAM:** ${CPU_COUNT} CPUs / ${MEM_GB} GiB RAM
- **API Token Present:** \`${TOKEN_STATUS}\` (value never logged)
- **JSON Report:** \`${JSON_REPORT}\`
- **RSS Snapshot Log:** \`${RSS_LOG}\`
- **Note:** ${CERTIFICATION_NOTE}
EOF

echo "[bench] completed status=${STATUS} exit_code=${EXIT_CODE} summary=${MD_REPORT}"
exit "$EXIT_CODE"
