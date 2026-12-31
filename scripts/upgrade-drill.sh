#!/usr/bin/env bash
set -euo pipefail

# Zenvora HA-08 N -> N+1 Rolling Upgrade & Rollback Drill
# Runs a background /healthz + /readyz availability probe during rolling
# helm upgrade (or Compose image swap) and optional rollback verification,
# failing when HTTP 5xx responses exceed --max-5xx (default 0).
#
# In --mode dry-run, prints exact commands and emits DRY_RUN status labels
# (never PASS for real cluster HA).

MODE="dry-run"
NAMESPACE="zenvora"
RELEASE="zenvora"
TIMEOUT=120
LOG_FILE=""
MAX_5XX=0
CHART_PATH="deploy/helm/zenvora"
VALUES_FILE="deploy/helm/zenvora/values-ha.yaml"
COMPOSE_FILE="deploy/compose/compose.yml"
API_URL="http://127.0.0.1:8000"
PROBE_INTERVAL=1
VERIFY_ROLLBACK="false"

usage() {
  cat <<EOF
Usage: $0 [options]

Options:
  --mode <dry-run|k8s|compose>   Execution mode (default: dry-run)
  --namespace <ns>               Kubernetes namespace (default: zenvora)
  --release <rel>                Helm release name (default: zenvora)
  --timeout <sec>                Upgrade/rollback timeout in seconds (default: 120)
  --max-5xx <count>              Maximum allowed HTTP 5xx responses during upgrade (default: 0)
  --chart-path <path>            Helm chart path (default: deploy/helm/zenvora)
  --values-file <path>           Helm values overlay (default: deploy/helm/zenvora/values-ha.yaml)
  --api-url <url>                API base URL for /healthz and /readyz probe (default: http://127.0.0.1:8000)
  --verify-rollback              Also execute rollback verification after upgrade
  --log-file <path>              Optional file to append structured drill output
  -h, --help                     Show this help text
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --mode) MODE="$2"; shift 2 ;;
    --namespace) NAMESPACE="$2"; shift 2 ;;
    --release) RELEASE="$2"; shift 2 ;;
    --timeout) TIMEOUT="$2"; shift 2 ;;
    --max-5xx) MAX_5XX="$2"; shift 2 ;;
    --chart-path) CHART_PATH="$2"; shift 2 ;;
    --values-file) VALUES_FILE="$2"; shift 2 ;;
    --api-url) API_URL="$2"; shift 2 ;;
    --verify-rollback) VERIFY_ROLLBACK="true"; shift 1 ;;
    --log-file) LOG_FILE="$2"; shift 2 ;;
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
  line="[$(date -u +%Y-%m-%dT%H:%M:%SZ)] [upgrade-drill] $*"
  echo "${line}"
  if [[ -n "${LOG_FILE}" ]]; then
    mkdir -p "$(dirname "${LOG_FILE}")"
    echo "${line}" >> "${LOG_FILE}"
  fi
}

log "Starting HA-08 upgrade drill mode=${MODE} namespace=${NAMESPACE} release=${RELEASE} timeout=${TIMEOUT}s max_5xx=${MAX_5XX}"

if [[ "${MODE}" == "dry-run" ]]; then
  log "STATUS=DRY_RUN STEP=background-probe"
  log "  CMD: loop curl -sS -o /dev/null -w '%{http_code}' ${API_URL}/healthz and ${API_URL}/readyz every ${PROBE_INTERVAL}s"
  if [[ "${VALUES_FILE}" != "" ]]; then
    log "STATUS=DRY_RUN STEP=helm-upgrade"
    log "  CMD: helm upgrade ${RELEASE} ${CHART_PATH} -n ${NAMESPACE} -f ${VALUES_FILE} --wait --timeout ${TIMEOUT}s"
  fi
  log "STATUS=DRY_RUN STEP=migration-compat-check"
  log "  CMD: kubectl -n ${NAMESPACE} exec deployment/${RELEASE}-api -- python3 -c \"from app.schema_compat import check_schema_compatibility; from app.config import get_settings; c=get_settings(); check_schema_compatibility(c.pg_app_dsn, c.ch_host, ch_port=c.ch_port, ch_user=c.ch_user, ch_password=c.ch_password, ch_db=c.ch_db)\""
  log "STATUS=DRY_RUN STEP=helm-rollback"
  log "  CMD: helm rollback ${RELEASE} -n ${NAMESPACE} --wait --timeout ${TIMEOUT}s"
  log "STATUS=DRY_RUN METRIC=HTTP_5XX_COUNT=N/A MAX_5XX=${MAX_5XX}"
  log "STATUS=DRY_RUN SUMMARY=HA-08 commands printed; real cluster execution required for PASS."
  exit 0
fi

PROBE_LOG="$(mktemp)"
STOP_FILE="$(mktemp)"
rm -f "${STOP_FILE}"

cleanup() {
  touch "${STOP_FILE}"
  if [[ -n "${PROBE_PID:-}" ]]; then
    wait "${PROBE_PID}" 2>/dev/null || true
  fi
  rm -f "${PROBE_LOG}" "${STOP_FILE}"
}
trap cleanup EXIT

(
  while [[ ! -f "${STOP_FILE}" ]]; do
    for path in /healthz /readyz; do
      code="$(curl -sS -o /dev/null -w '%{http_code}' --max-time 3 "${API_URL}${path}" || echo "000")"
      echo "${path} ${code}" >> "${PROBE_LOG}"
    done
    sleep "${PROBE_INTERVAL}"
  done
) &
PROBE_PID=$!

if [[ "${MODE}" == "k8s" ]]; then
  log "STEP=helm-upgrade"
  helm upgrade "${RELEASE}" "${CHART_PATH}" -n "${NAMESPACE}" -f "${VALUES_FILE}" --wait --timeout "${TIMEOUT}s"

  log "STEP=migration-compat-check"
  kubectl -n "${NAMESPACE}" exec "deployment/${RELEASE}-api" -- \
    python3 -c "from app.schema_compat import check_schema_compatibility; from app.config import get_settings; c=get_settings(); check_schema_compatibility(c.pg_app_dsn, c.ch_host, ch_port=c.ch_port, ch_user=c.ch_user, ch_password=c.ch_password, ch_db=c.ch_db)"

  if [[ "${VERIFY_ROLLBACK}" == "true" ]]; then
    log "STEP=helm-rollback"
    helm rollback "${RELEASE}" -n "${NAMESPACE}" --wait --timeout "${TIMEOUT}s"
  fi
else
  OCI_COMPOSE="${OCI_COMPOSE:-podman compose}"
  log "STEP=compose-rolling-restart"
  ${OCI_COMPOSE} -f "${COMPOSE_FILE}" pull
  ${OCI_COMPOSE} -f "${COMPOSE_FILE}" up -d --no-deps api ui
  sleep 5
fi

touch "${STOP_FILE}"
wait "${PROBE_PID}" 2>/dev/null || true
unset PROBE_PID

TOTAL_PROBES="$(wc -l < "${PROBE_LOG}" | tr -d ' ')"
COUNT_5XX="$(awk '$2 ~ /^5[0-9][0-9]$/ {c++} END {print c+0}' "${PROBE_LOG}")"
log "METRIC=TOTAL_PROBES=${TOTAL_PROBES} HTTP_5XX_COUNT=${COUNT_5XX} MAX_5XX=${MAX_5XX}"

if [[ "${COUNT_5XX}" -gt "${MAX_5XX}" ]]; then
  log "STATUS=FAIL REASON=5xx-threshold-exceeded measured=${COUNT_5XX} max=${MAX_5XX}"
  exit 1
fi

log "STATUS=COMPLETE SUMMARY=HA-08 upgrade drill completed within --max-5xx=${MAX_5XX}."
