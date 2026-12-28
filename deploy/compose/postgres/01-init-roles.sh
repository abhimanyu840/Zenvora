#!/bin/sh
set -eu

if [ -z "${ZENVORA_APP_DB_PASSWORD:-}" ]; then
  echo "ERROR: ZENVORA_APP_DB_PASSWORD must be set and non-empty" >&2
  exit 1
fi
if [ "${ZENVORA_APP_DB_PASSWORD}" = "dev_app_pw" ]; then
  echo "ERROR: ZENVORA_APP_DB_PASSWORD must not use dev_app_pw" >&2
  exit 1
fi

# Pre-create zenvora_app with the host-managed password before Goose migration
# 00001_init_core.sql runs so the role never exists with the dev default password.
psql -v ON_ERROR_STOP=1 --username "${POSTGRES_USER}" --dbname "${POSTGRES_DB}" \
  --set=app_pw="${ZENVORA_APP_DB_PASSWORD}" <<'EOSQL'
SELECT format(
  'CREATE ROLE zenvora_app LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS',
  :'app_pw'
)
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'zenvora_app') \gexec

SELECT format('ALTER ROLE zenvora_app WITH PASSWORD %L', :'app_pw') \gexec
EOSQL
