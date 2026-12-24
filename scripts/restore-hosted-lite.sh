#!/bin/sh
set -eu

# Restores Zenvora Hosted Lite state from a directory produced by backup-hosted-lite.sh.
# Usage: scripts/restore-hosted-lite.sh <backup-dir>

if [ $# -ne 1 ]; then
  echo "Usage: $0 <backup-dir>" >&2
  exit 2
fi

SRC="$1"
COMPOSE_FILE="${COMPOSE_FILE:-deploy/compose/compose.hosted-lite.yml}"
ENV_FILE="${ENV_FILE:-/etc/zenvora/.env.hosted}"
OCI_COMPOSE="${OCI_COMPOSE:-podman compose}"

echo "[restore] Verifying SHA256SUMS in ${SRC}"
(cd "${SRC}" && sha256sum -c SHA256SUMS)

echo "[restore] Restoring PKI + secrets archive (preserving permissions)"
tar -C / -xzpf "${SRC}/zenvora-etc.tar.gz"

echo "[restore] Restoring PostgreSQL via zenvora_migrator"
${OCI_COMPOSE} -f "${COMPOSE_FILE}" --env-file "${ENV_FILE}" exec -T postgres \
  pg_restore -U "${POSTGRES_USER:-zenvora_migrator}" -d "${POSTGRES_DB:-zenvora}" \
  --clean --if-exists < "${SRC}/zenvora-pg.dump"

CH_ARCHIVE="zenvora-restore-$(date -u +%Y%m%dT%H%M%SZ).zip"
echo "[restore] Copying ClickHouse backup archive into Disk('backups')"
${OCI_COMPOSE} -f "${COMPOSE_FILE}" --env-file "${ENV_FILE}" exec -T clickhouse \
  sh -c "cat > /var/lib/clickhouse/backups/${CH_ARCHIVE}" < "${SRC}/zenvora-ch.zip"

echo "[restore] Restoring ClickHouse database"
${OCI_COMPOSE} -f "${COMPOSE_FILE}" --env-file "${ENV_FILE}" exec -T clickhouse \
  sh -c 'clickhouse-client --user "${CLICKHOUSE_USER:-zenvora}" --password "${CLICKHOUSE_PASSWORD}" --query "DROP DATABASE IF EXISTS '"${CLICKHOUSE_DB:-zenvora}"'"'
${OCI_COMPOSE} -f "${COMPOSE_FILE}" --env-file "${ENV_FILE}" exec -T clickhouse \
  sh -c 'clickhouse-client --user "${CLICKHOUSE_USER:-zenvora}" --password "${CLICKHOUSE_PASSWORD}" --query "RESTORE DATABASE '"${CLICKHOUSE_DB:-zenvora}"' FROM Disk('\''backups'\'', '\'''"${CH_ARCHIVE}"''\'')"'

echo "[restore] Post-restore table counts"
${OCI_COMPOSE} -f "${COMPOSE_FILE}" --env-file "${ENV_FILE}" exec -T postgres \
  psql -U "${POSTGRES_USER:-zenvora_migrator}" -d "${POSTGRES_DB:-zenvora}" \
  -c "SELECT count(*) AS pg_tables FROM information_schema.tables WHERE table_schema = 'public';"
${OCI_COMPOSE} -f "${COMPOSE_FILE}" --env-file "${ENV_FILE}" exec -T clickhouse \
  sh -c 'clickhouse-client --user "${CLICKHOUSE_USER:-zenvora}" --password "${CLICKHOUSE_PASSWORD}" --query "SELECT count() AS ch_tables FROM system.tables WHERE database = '\''"${CLICKHOUSE_DB:-zenvora}"'\''"'

echo "[restore] Complete. Restart gateway/api/reverse-proxy if stopped."
