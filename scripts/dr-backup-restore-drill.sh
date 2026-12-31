#!/usr/bin/env bash
set -euo pipefail

# Zenvora HA-07 DR Backup & Restore Drill
# Measures RTO_SECONDS and RPO_ESTIMATE across:
#   - PostgreSQL (pg_dump / pg_restore)
#   - ClickHouse (BACKUP DATABASE / RESTORE DATABASE — never FREEZE)
#   - SeaweedFS sync verification
#
# In compose mode, wraps scripts/backup-hosted-lite.sh and
# scripts/restore-hosted-lite.sh with explicit COMPOSE_FILE, ENV_FILE,
# and CLICKHOUSE_USER overrides.
#
# In --mode dry-run, prints exact commands and emits DRY_RUN status labels
# (never PASS for real cluster HA).

MODE="dry-run"
NAMESPACE="zenvora"
RELEASE="zenvora"
TIMEOUT=120
LOG_FILE=""
RTO_MAX_SECONDS=900
RPO_MAX_SECONDS=300
BACKUP_DIR="/var/backups/zenvora-dr-drill"
COMPOSE_FILE="deploy/compose/compose.hosted-lite.yml"
ENV_FILE="/etc/zenvora/.env.hosted"
CLICKHOUSE_USER="zenvora"
CLICKHOUSE_DB="zenvora"
POSTGRES_DB="zenvora"
POSTGRES_USER="zenvora_migrator"

usage() {
  cat <<EOF
Usage: $0 [options]

Options:
  --mode <dry-run|k8s|compose>   Execution mode (default: dry-run)
  --namespace <ns>               Kubernetes namespace (default: zenvora)
  --release <rel>                Helm release name (default: zenvora)
  --timeout <sec>                Operation timeout in seconds (default: 120)
  --rto-max-seconds <sec>        Maximum allowed RTO in seconds (default: 900)
  --rpo-max-seconds <sec>        Maximum allowed RPO in seconds (default: 300)
  --backup-dir <path>            Backup staging directory (default: /var/backups/zenvora-dr-drill)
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
    --rto-max-seconds) RTO_MAX_SECONDS="$2"; shift 2 ;;
    --rpo-max-seconds) RPO_MAX_SECONDS="$2"; shift 2 ;;
    --backup-dir) BACKUP_DIR="$2"; shift 2 ;;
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
  line="[$(date -u +%Y-%m-%dT%H:%M:%SZ)] [dr-drill] $*"
  echo "${line}"
  if [[ -n "${LOG_FILE}" ]]; then
    mkdir -p "$(dirname "${LOG_FILE}")"
    echo "${line}" >> "${LOG_FILE}"
  fi
}

STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
CH_ARCHIVE="zenvora-dr-${STAMP}.zip"

log "Starting HA-07 DR drill mode=${MODE} namespace=${NAMESPACE} release=${RELEASE} rto_max=${RTO_MAX_SECONDS}s rpo_max=${RPO_MAX_SECONDS}s"

if [[ "${MODE}" == "dry-run" ]]; then
  log "STATUS=DRY_RUN STEP=postgres-backup"
  log "  CMD: kubectl -n ${NAMESPACE} exec deploy/${RELEASE}-postgres -- pg_dump -U ${POSTGRES_USER} -d ${POSTGRES_DB} -Fc --no-owner > ${BACKUP_DIR}/zenvora-pg-${STAMP}.dump"
  log "STATUS=DRY_RUN STEP=postgres-restore"
  log "  CMD: kubectl -n ${NAMESPACE} exec -i deploy/${RELEASE}-postgres -- pg_restore -U ${POSTGRES_USER} -d ${POSTGRES_DB} --clean --if-exists < ${BACKUP_DIR}/zenvora-pg-${STAMP}.dump"
  log "STATUS=DRY_RUN STEP=clickhouse-backup"
  log "  CMD: kubectl -n ${NAMESPACE} exec ${RELEASE}-clickhouse-0 -- clickhouse-client --user ${CLICKHOUSE_USER} --query \"BACKUP DATABASE ${CLICKHOUSE_DB} TO Disk('backups', '${CH_ARCHIVE}')\""
  log "STATUS=DRY_RUN STEP=clickhouse-restore"
  log "  CMD: kubectl -n ${NAMESPACE} exec ${RELEASE}-clickhouse-0 -- clickhouse-client --user ${CLICKHOUSE_USER} --query \"RESTORE DATABASE ${CLICKHOUSE_DB} FROM Disk('backups', '${CH_ARCHIVE}')\""
  log "STATUS=DRY_RUN STEP=seaweedfs-sync-verify"
  log "  CMD: kubectl -n ${NAMESPACE} exec ${RELEASE}-seaweedfs-0 -- weed shell -cmd='volume.list'"
  log "STATUS=DRY_RUN STEP=compose-hosted-lite-wrapper"
  log "  CMD: COMPOSE_FILE=${COMPOSE_FILE} ENV_FILE=${ENV_FILE} CLICKHOUSE_USER=${CLICKHOUSE_USER} sh scripts/backup-hosted-lite.sh ${BACKUP_DIR}"
  log "  CMD: COMPOSE_FILE=${COMPOSE_FILE} ENV_FILE=${ENV_FILE} CLICKHOUSE_USER=${CLICKHOUSE_USER} sh scripts/restore-hosted-lite.sh ${BACKUP_DIR}/${STAMP}"
  log "STATUS=DRY_RUN METRIC=RTO_SECONDS=N/A RPO_ESTIMATE=N/A TARGET_RTO_MAX=${RTO_MAX_SECONDS}s TARGET_RPO_MAX=${RPO_MAX_SECONDS}s"
  log "STATUS=DRY_RUN SUMMARY=HA-07 commands printed; real cluster/compose execution required for PASS."
  exit 0
fi

START_EPOCH="$(date +%s)"

if [[ "${MODE}" == "compose" ]]; then
  log "STEP=compose-backup COMPOSE_FILE=${COMPOSE_FILE} ENV_FILE=${ENV_FILE} CLICKHOUSE_USER=${CLICKHOUSE_USER}"
  COMPOSE_FILE="${COMPOSE_FILE}" \
  ENV_FILE="${ENV_FILE}" \
  CLICKHOUSE_USER="${CLICKHOUSE_USER}" \
  sh scripts/backup-hosted-lite.sh "${BACKUP_DIR}"

  LATEST_DIR="$(ls -1dt "${BACKUP_DIR}"/*/ | head -n 1)"
  BACKUP_DONE_EPOCH="$(date +%s)"

  log "STEP=compose-restore SRC=${LATEST_DIR}"
  COMPOSE_FILE="${COMPOSE_FILE}" \
  ENV_FILE="${ENV_FILE}" \
  CLICKHOUSE_USER="${CLICKHOUSE_USER}" \
  sh scripts/restore-hosted-lite.sh "${LATEST_DIR}"

  END_EPOCH="$(date +%s)"
  RTO_SECONDS=$((END_EPOCH - BACKUP_DONE_EPOCH))
  RPO_ESTIMATE=$((BACKUP_DONE_EPOCH - START_EPOCH))
  log "METRIC=RTO_SECONDS=${RTO_SECONDS} RPO_ESTIMATE=${RPO_ESTIMATE}"
else
  mkdir -p "${BACKUP_DIR}"
  PG_DUMP_FILE="${BACKUP_DIR}/zenvora-pg-${STAMP}.dump"

  log "STEP=postgres-backup"
  PG_COUNT_BEFORE="$(kubectl -n "${NAMESPACE}" exec "${RELEASE}-postgres-0" -- psql -U "${POSTGRES_USER}" -d "${POSTGRES_DB}" -tAc "SELECT count(*) FROM information_schema.tables WHERE table_schema='public';")"
  kubectl -n "${NAMESPACE}" exec "${RELEASE}-postgres-0" -- pg_dump -U "${POSTGRES_USER}" -d "${POSTGRES_DB}" -Fc --no-owner > "${PG_DUMP_FILE}"

  log "STEP=clickhouse-backup"
  CH_COUNT_BEFORE="$(kubectl -n "${NAMESPACE}" exec "${RELEASE}-clickhouse-0" -- clickhouse-client --user "${CLICKHOUSE_USER}" --query "SELECT count() FROM system.tables WHERE database='${CLICKHOUSE_DB}'")"
  kubectl -n "${NAMESPACE}" exec "${RELEASE}-clickhouse-0" -- clickhouse-client --user "${CLICKHOUSE_USER}" --query "BACKUP DATABASE ${CLICKHOUSE_DB} TO Disk('backups', '${CH_ARCHIVE}')"

  BACKUP_DONE_EPOCH="$(date +%s)"

  log "STEP=postgres-restore"
  kubectl -n "${NAMESPACE}" exec -i "${RELEASE}-postgres-0" -- pg_restore -U "${POSTGRES_USER}" -d "${POSTGRES_DB}" --clean --if-exists < "${PG_DUMP_FILE}"
  PG_COUNT_AFTER="$(kubectl -n "${NAMESPACE}" exec "${RELEASE}-postgres-0" -- psql -U "${POSTGRES_USER}" -d "${POSTGRES_DB}" -tAc "SELECT count(*) FROM information_schema.tables WHERE table_schema='public';")"

  log "STEP=clickhouse-restore"
  kubectl -n "${NAMESPACE}" exec "${RELEASE}-clickhouse-0" -- clickhouse-client --user "${CLICKHOUSE_USER}" --query "DROP DATABASE IF EXISTS ${CLICKHOUSE_DB}"
  kubectl -n "${NAMESPACE}" exec "${RELEASE}-clickhouse-0" -- clickhouse-client --user "${CLICKHOUSE_USER}" --query "RESTORE DATABASE ${CLICKHOUSE_DB} FROM Disk('backups', '${CH_ARCHIVE}')"
  CH_COUNT_AFTER="$(kubectl -n "${NAMESPACE}" exec "${RELEASE}-clickhouse-0" -- clickhouse-client --user "${CLICKHOUSE_USER}" --query "SELECT count() FROM system.tables WHERE database='${CLICKHOUSE_DB}'")"

  log "STEP=seaweedfs-sync-verify"
  kubectl -n "${NAMESPACE}" exec "${RELEASE}-seaweedfs-0" -- weed shell -cmd='volume.list'

  END_EPOCH="$(date +%s)"
  RTO_SECONDS=$((END_EPOCH - BACKUP_DONE_EPOCH))
  RPO_ESTIMATE=$((BACKUP_DONE_EPOCH - START_EPOCH))

  log "PARITY postgres_tables_before=${PG_COUNT_BEFORE} postgres_tables_after=${PG_COUNT_AFTER}"
  log "PARITY clickhouse_tables_before=${CH_COUNT_BEFORE} clickhouse_tables_after=${CH_COUNT_AFTER}"
  if [[ "${PG_COUNT_BEFORE}" != "${PG_COUNT_AFTER}" || "${CH_COUNT_BEFORE}" != "${CH_COUNT_AFTER}" ]]; then
    log "STATUS=FAIL REASON=table-count-mismatch"
    exit 1
  fi
  log "METRIC=RTO_SECONDS=${RTO_SECONDS} RPO_ESTIMATE=${RPO_ESTIMATE}"
fi

if [[ "${RTO_SECONDS}" -gt "${RTO_MAX_SECONDS}" ]]; then
  log "STATUS=FAIL REASON=rto-exceeded measured=${RTO_SECONDS}s max=${RTO_MAX_SECONDS}s"
  exit 1
fi
if [[ "${RPO_ESTIMATE}" -gt "${RPO_MAX_SECONDS}" ]]; then
  log "STATUS=FAIL REASON=rpo-exceeded measured=${RPO_ESTIMATE}s max=${RPO_MAX_SECONDS}s"
  exit 1
fi

log "STATUS=COMPLETE SUMMARY=HA-07 DR drill within RTO/RPO targets."
