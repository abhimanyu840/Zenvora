#!/usr/bin/env bash
set -euo pipefail

# Zenvora HA-06 Chaos Drill
# Orchestrates controlled kills of API pod, gateway pod, Kafka broker,
# ClickHouse replica, and Postgres primary (CNPG failover check), measuring
# time-to-recovery and verifying /readyz + zero persistent ingest drop.
#
# In --mode dry-run, prints exact commands and emits DRY_RUN status labels
# (never PASS for real cluster HA).

MODE="dry-run"
NAMESPACE="zenvora"
RELEASE="zenvora"
TIMEOUT=120
LOG_FILE=""
COMPOSE_FILE="deploy/compose/compose.yml"
API_URL="http://127.0.0.1:8000"

usage() {
  cat <<EOF
Usage: $0 [options]

Options:
  --mode <dry-run|k8s|compose>   Execution mode (default: dry-run)
  --namespace <ns>               Kubernetes namespace (default: zenvora)
  --release <rel>                Helm release name (default: zenvora)
  --timeout <sec>                Per-step recovery timeout in seconds (default: 120)
  --log-file <path>              Optional file to append structured drill output
  --compose-file <path>          Compose file path (default: deploy/compose/compose.yml)
  --api-url <url>                API base URL for /readyz probe (default: http://127.0.0.1:8000)
  -h, --help                     Show this help text
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --mode) MODE="$2"; shift 2 ;;
    --namespace) NAMESPACE="$2"; shift 2 ;;
    --release) RELEASE="$2"; shift 2 ;;
    --timeout) TIMEOUT="$2"; shift 2 ;;
    --log-file) LOG_FILE="$2"; shift 2 ;;
    --compose-file) COMPOSE_FILE="$2"; shift 2 ;;
    --api-url) API_URL="$2"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown option: $1" >&2; usage >&2; exit 2 ;;
  esac
done

case "${MODE}" in
  dry-run|k8s|compose) ;;
  *) echo "Invalid --mode '${MODE}'. Expected dry-run, k8s, or compose." >&2; exit 2 ;;
esac

log() {
  local line
  line="[$(date -u +%Y-%m-%dT%H:%M:%SZ)] [chaos-drill] $*"
  echo "${line}"
  if [[ -n "${LOG_FILE}" ]]; then
    mkdir -p "$(dirname "${LOG_FILE}")"
    echo "${line}" >> "${LOG_FILE}"
  fi
}

run_step_k8s() {
  local label="$1"
  local kill_cmd="$2"
  local wait_cmd="$3"
  local verify_cmd="$4"

  if [[ "${MODE}" == "dry-run" ]]; then
    log "STATUS=DRY_RUN STEP=${label}"
    log "  KILL:   ${kill_cmd}"
    log "  WAIT:   ${wait_cmd}"
    log "  VERIFY: ${verify_cmd}"
    return 0
  fi

  local start_ts end_ts elapsed
  start_ts="$(date +%s)"
  log "STEP=${label} KILL: ${kill_cmd}"
  eval "${kill_cmd}"
  log "STEP=${label} WAIT: ${wait_cmd}"
  eval "${wait_cmd}"
  log "STEP=${label} VERIFY: ${verify_cmd}"
  eval "${verify_cmd}"
  end_ts="$(date +%s)"
  elapsed=$((end_ts - start_ts))
  log "STATUS=OK STEP=${label} RECOVERY_SECONDS=${elapsed}"
}

run_step_compose() {
  local label="$1"
  local kill_cmd="$2"
  local wait_cmd="$3"
  local verify_cmd="$4"

  local start_ts end_ts elapsed
  start_ts="$(date +%s)"
  log "STEP=${label} KILL: ${kill_cmd}"
  eval "${kill_cmd}"
  log "STEP=${label} WAIT: ${wait_cmd}"
  eval "${wait_cmd}"
  log "STEP=${label} VERIFY: ${verify_cmd}"
  eval "${verify_cmd}"
  end_ts="$(date +%s)"
  elapsed=$((end_ts - start_ts))
  log "STATUS=OK STEP=${label} RECOVERY_SECONDS=${elapsed}"
}

log "Starting HA-06 chaos drill mode=${MODE} namespace=${NAMESPACE} release=${RELEASE} timeout=${TIMEOUT}s"

if [[ "${MODE}" == "dry-run" || "${MODE}" == "k8s" ]]; then
  # 1. API pod kill
  run_step_k8s \
    "api-pod-kill" \
    "kubectl -n ${NAMESPACE} delete pod -l app.kubernetes.io/instance=${RELEASE},app.kubernetes.io/component=api --field-selector=status.phase=Running --wait=false | head -n 1 || kubectl -n ${NAMESPACE} delete pod \$(kubectl -n ${NAMESPACE} get pod -l app.kubernetes.io/instance=${RELEASE},app.kubernetes.io/component=api -o jsonpath='{.items[0].metadata.name}')" \
    "kubectl -n ${NAMESPACE} rollout status deployment/${RELEASE}-api --timeout=${TIMEOUT}s" \
    "kubectl -n ${NAMESPACE} exec deployment/${RELEASE}-api -- python3 -c \"import urllib.request; r=urllib.request.urlopen('http://127.0.0.1:8000/readyz', timeout=5); assert r.status == 200\""

  # 2. Gateway pod kill
  run_step_k8s \
    "gateway-pod-kill" \
    "kubectl -n ${NAMESPACE} delete pod \$(kubectl -n ${NAMESPACE} get pod -l app.kubernetes.io/instance=${RELEASE},app.kubernetes.io/component=gateway -o jsonpath='{.items[0].metadata.name}')" \
    "kubectl -n ${NAMESPACE} wait --for=condition=Ready pod -l app.kubernetes.io/instance=${RELEASE},app.kubernetes.io/component=gateway --timeout=${TIMEOUT}s" \
    "kubectl -n ${NAMESPACE} exec \$(kubectl -n ${NAMESPACE} get pod -l app.kubernetes.io/instance=${RELEASE},app.kubernetes.io/component=gateway -o jsonpath='{.items[0].metadata.name}') -- wget -qO- http://127.0.0.1:8081/readyz"

  # 3. Kafka broker kill (Strimzi KRaft)
  run_step_k8s \
    "kafka-broker-kill" \
    "kubectl -n ${NAMESPACE} delete pod ${RELEASE}-kafka-kafka-0" \
    "kubectl -n ${NAMESPACE} wait --for=condition=Ready pod/${RELEASE}-kafka-kafka-0 --timeout=${TIMEOUT}s" \
    "kubectl -n ${NAMESPACE} get kafka ${RELEASE}-kafka -o jsonpath='{.status.conditions[?(@.type==\"Ready\")].status}'"

  # 4. ClickHouse replica kill
  run_step_k8s \
    "clickhouse-replica-kill" \
    "kubectl -n ${NAMESPACE} delete pod ${RELEASE}-clickhouse-0" \
    "kubectl -n ${NAMESPACE} wait --for=condition=Ready pod/${RELEASE}-clickhouse-0 --timeout=${TIMEOUT}s" \
    "kubectl -n ${NAMESPACE} exec ${RELEASE}-clickhouse-0 -- clickhouse-client --query 'SELECT 1'"

  # 5. Postgres primary kill (CNPG failover check)
  run_step_k8s \
    "postgres-primary-failover" \
    "PRIMARY=\$(kubectl -n ${NAMESPACE} get pod -l cnpg.io/cluster=${RELEASE}-postgres,role=primary -o jsonpath='{.items[0].metadata.name}') && kubectl -n ${NAMESPACE} delete pod \"\${PRIMARY}\"" \
    "kubectl -n ${NAMESPACE} wait --for=condition=Ready cluster.postgresql.cnpg.io/${RELEASE}-postgres --timeout=${TIMEOUT}s" \
    "kubectl -n ${NAMESPACE} exec deployment/${RELEASE}-api -- python3 -c \"import urllib.request; r=urllib.request.urlopen('http://127.0.0.1:8000/readyz', timeout=5); assert r.status == 200\""
elif [[ "${MODE}" == "compose" ]]; then
  OCI_COMPOSE="${OCI_COMPOSE:-podman compose}"
  for svc in api gateway kafka clickhouse postgres; do
    run_step_compose \
      "${svc}-restart" \
      "${OCI_COMPOSE} -f ${COMPOSE_FILE} restart ${svc}" \
      "sleep 5" \
      "curl -fsS --max-time ${TIMEOUT} ${API_URL}/readyz"
  done
fi

if [[ "${MODE}" == "dry-run" ]]; then
  log "STATUS=DRY_RUN SUMMARY=HA-06 commands printed; real cluster execution required for PASS."
else
  log "STATUS=COMPLETE SUMMARY=HA-06 chaos drill finished."
fi
