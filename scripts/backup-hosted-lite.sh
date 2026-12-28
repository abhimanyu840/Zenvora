#!/bin/sh
set -eu

# Backs up Zenvora Hosted Lite state:
#   1. PostgreSQL full logical dump via zenvora_migrator (BYPASSRLS — never zenvora_app)
#   2. ClickHouse full database backup (BACKUP DATABASE zenvora — includes metrics_series,
#      metrics_samples, logs, events, flows_raw, otel_traces, rollups, MVs, goose_db_version)
#   3. Restricted 0600 archive of host PKI and secrets directories
#
# Usage: scripts/backup-hosted-lite.sh [output-dir]

COMPOSE_FILE="${COMPOSE_FILE:-deploy/compose/compose.hosted-lite.yml}"
ENV_FILE="${ENV_FILE:-/etc/zenvora/.env.hosted}"
OUT_DIR="${1:-/var/backups/zenvora}"
PKI_DIR="${ZENVORA_PKI_DIR:-/etc/zenvora/pki}"
SECRETS_DIR="${ZENVORA_SECRETS_DIR:-/etc/zenvora/secrets}"
OCI_COMPOSE="${OCI_COMPOSE:-podman compose}"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
DEST="${OUT_DIR}/${STAMP}"

mkdir -p "${DEST}"
chmod 0700 "${DEST}"

echo "[backup] PostgreSQL dump via zenvora_migrator -> ${DEST}/zenvora-pg.dump"
${OCI_COMPOSE} -f "${COMPOSE_FILE}" --env-file "${ENV_FILE}" exec -T postgres \
  pg_dump -U "${POSTGRES_USER:-zenvora_migrator}" -d "${POSTGRES_DB:-zenvora}" -Fc --no-owner \
  > "${DEST}/zenvora-pg.dump"
chmod 0600 "${DEST}/zenvora-pg.dump"

CH_ARCHIVE="zenvora-${STAMP}.zip"
echo "[backup] ClickHouse BACKUP DATABASE zenvora -> Disk('backups', '${CH_ARCHIVE}')"
${OCI_COMPOSE} -f "${COMPOSE_FILE}" --env-file "${ENV_FILE}" exec -T clickhouse \
  sh -c 'clickhouse-client --user "${CLICKHOUSE_USER:-zenvora}" --password "${CLICKHOUSE_PASSWORD}" --query "BACKUP DATABASE '"${CLICKHOUSE_DB:-zenvora}"' TO Disk('\''backups'\'', '\'''"${CH_ARCHIVE}"''\'')"'
${OCI_COMPOSE} -f "${COMPOSE_FILE}" --env-file "${ENV_FILE}" exec -T clickhouse \
  cat "/var/lib/clickhouse/backups/${CH_ARCHIVE}" > "${DEST}/zenvora-ch.zip"
chmod 0600 "${DEST}/zenvora-ch.zip"

echo "[backup] PKI + secrets archive -> ${DEST}/zenvora-etc.tar.gz"
tar -C / -czf "${DEST}/zenvora-etc.tar.gz" \
  "${PKI_DIR#/}" \
  "${SECRETS_DIR#/}"
chmod 0600 "${DEST}/zenvora-etc.tar.gz"

(cd "${DEST}" && sha256sum zenvora-pg.dump zenvora-ch.zip zenvora-etc.tar.gz > SHA256SUMS)
chmod 0600 "${DEST}/SHA256SUMS"
echo "[backup] Complete: ${DEST}"
