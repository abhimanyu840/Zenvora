#!/bin/sh
# Idempotent single-VM Linux Hosted Lite bootstrap script for Zenvora.
# Provisions 0700/0600 secrets, valkey.conf, .env.hosted, deployment-unique PKI,
# PostgreSQL/ClickHouse migrations, non-seed hosted bootstrap, and verifies /readyz.
# NEVER enable shell tracing (xtrace) in this script to prevent secret disclosure.
set -eu
umask 077

COMPOSE_FILE="${COMPOSE_FILE:-deploy/compose/compose.hosted-lite.yml}"
SECRETS_DIR="${ZENVORA_SECRETS_DIR:-/etc/zenvora/secrets}"
PKI_DIR="${ZENVORA_PKI_DIR:-/etc/zenvora/pki}"
ENV_FILE="${ENV_FILE:-/etc/zenvora/.env.hosted}"
GATEWAY_IMAGE="${GATEWAY_IMAGE:-zenvora/gateway:0.1.0}"
TENANT_NAME="${TENANT_NAME:-}"
TENANT_SLUG="${TENANT_SLUG:-}"
PUBLIC_HOST="${ZENVORA_PUBLIC_HOST:-}"
SITE_ADDRESS="${ZENVORA_SITE_ADDRESS:-:443}"
GATEWAY_DNS="${ZENVORA_GATEWAY_DNS:-}"
GATEWAY_IPS="${ZENVORA_GATEWAY_IPS:-}"
GATEWAY_UID="${GATEWAY_UID:-}"
GATEWAY_GID="${GATEWAY_GID:-}"
VALKEY_UID="${VALKEY_UID:-999}"
TOKEN_OUT="${TOKEN_OUT:-${SECRETS_DIR}/pilot-admin-token}"
NO_BUILD=0
REGENERATE_ENV=0

usage() {
  cat <<'EOF'
Usage: scripts/bootstrap-hosted-lite.sh [options]

Required (via flags or environment):
  --tenant-name <name>     Pilot tenant display name (env: TENANT_NAME)
  --tenant-slug <slug>     Pilot tenant slug (env: TENANT_SLUG)
  --public-host <fqdn>     Public FQDN or IP for CORS and default gateway SAN (env: ZENVORA_PUBLIC_HOST)

Optional:
  --site-address <addr>    Caddy site address (default: :443, env: ZENVORA_SITE_ADDRESS)
  --gateway-dns <csv>      Comma-separated DNS SANs for gateway cert (default: <public-host>,gateway,localhost)
  --gateway-ips <csv>      Comma-separated IP SANs for gateway cert (env: ZENVORA_GATEWAY_IPS)
  --compose-file <path>    Hosted Lite Compose file (default: deploy/compose/compose.hosted-lite.yml)
  --secrets-dir <dir>      Host secrets directory (default: /etc/zenvora/secrets)
  --pki-dir <dir>          Host PKI directory (default: /etc/zenvora/pki)
  --env-file <path>        Generated .env.hosted path (default: /etc/zenvora/.env.hosted)
  --token-out <path>       Initial pilot admin token output path (default: <secrets-dir>/pilot-admin-token)
  --valkey-uid <uid>       UID owning valkey.conf inside container (default: 999)
  --no-build               Skip building local container images
  --regenerate-env         Atomically rewrite .env.hosted from current secret files
  -h, --help               Show this help
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --tenant-name) TENANT_NAME="${2:?missing value for --tenant-name}"; shift 2 ;;
    --tenant-slug) TENANT_SLUG="${2:?missing value for --tenant-slug}"; shift 2 ;;
    --public-host) PUBLIC_HOST="${2:?missing value for --public-host}"; shift 2 ;;
    --site-address) SITE_ADDRESS="${2:?missing value for --site-address}"; shift 2 ;;
    --gateway-dns) GATEWAY_DNS="${2:?missing value for --gateway-dns}"; shift 2 ;;
    --gateway-ips) GATEWAY_IPS="${2:?missing value for --gateway-ips}"; shift 2 ;;
    --compose-file) COMPOSE_FILE="${2:?missing value for --compose-file}"; shift 2 ;;
    --secrets-dir) SECRETS_DIR="${2:?missing value for --secrets-dir}"; shift 2 ;;
    --pki-dir) PKI_DIR="${2:?missing value for --pki-dir}"; shift 2 ;;
    --env-file) ENV_FILE="${2:?missing value for --env-file}"; shift 2 ;;
    --token-out) TOKEN_OUT="${2:?missing value for --token-out}"; shift 2 ;;
    --valkey-uid) VALKEY_UID="${2:?missing value for --valkey-uid}"; shift 2 ;;
    --no-build) NO_BUILD=1; shift ;;
    --regenerate-env) REGENERATE_ENV=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "ERROR: unknown argument: $1" >&2; usage >&2; exit 2 ;;
  esac
done

if [ -z "${TENANT_NAME}" ] || [ -z "${TENANT_SLUG}" ] || [ -z "${PUBLIC_HOST}" ]; then
  echo "ERROR: --tenant-name, --tenant-slug, and --public-host are required." >&2
  exit 2
fi

if [ -z "${GATEWAY_DNS}" ]; then
  GATEWAY_DNS="${PUBLIC_HOST},gateway,localhost"
fi

# Auto-detect container runtime and compose frontend.
if [ -z "${OCI_BIN:-}" ]; then
  if command -v podman >/dev/null 2>&1; then
    OCI_BIN="podman"
  elif command -v docker >/dev/null 2>&1; then
    OCI_BIN="docker"
  else
    echo "ERROR: neither podman nor docker was found in PATH." >&2
    exit 1
  fi
fi

if [ -z "${OCI_COMPOSE:-}" ]; then
  OCI_COMPOSE="${OCI_BIN} compose"
fi

IS_ROOT=0
if [ "$(id -u)" -eq 0 ]; then
  IS_ROOT=1
fi

generate_hex_secret() {
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -hex 32
  else
    od -An -tx1 -N32 /dev/urandom | tr -d ' \n'
  fi
}

ensure_secret() {
  secret_path="$1"
  if [ -s "${secret_path}" ]; then
    chmod 0600 "${secret_path}"
    return 0
  fi
  tmp_path="${secret_path}.tmp.$$"
  generate_hex_secret > "${tmp_path}"
  chmod 0600 "${tmp_path}"
  mv -f "${tmp_path}" "${secret_path}"
}

read_secret() {
  tr -d '\r\n' < "$1"
}

echo "[bootstrap] Using runtime: ${OCI_BIN} (compose: ${OCI_COMPOSE})"

# 1. Create restricted host directories.
mkdir -p "${SECRETS_DIR}" "${PKI_DIR}" "$(dirname "${ENV_FILE}")"
chmod 0700 "${SECRETS_DIR}" "${PKI_DIR}"
if [ "${IS_ROOT}" -eq 1 ]; then
  chown root:root "${SECRETS_DIR}" "${PKI_DIR}"
fi

# 2. Idempotently generate random secrets (never rotated on re-run).
PG_PW_FILE="${SECRETS_DIR}/postgres_password"
APP_PW_FILE="${SECRETS_DIR}/app_db_password"
CH_PW_FILE="${SECRETS_DIR}/clickhouse_password"
VK_PW_FILE="${SECRETS_DIR}/valkey_password"
LIVE_KEY_FILE="${SECRETS_DIR}/live_internal_key"

ensure_secret "${PG_PW_FILE}"
ensure_secret "${APP_PW_FILE}"
ensure_secret "${CH_PW_FILE}"
ensure_secret "${VK_PW_FILE}"
ensure_secret "${LIVE_KEY_FILE}"

PG_PW="$(read_secret "${PG_PW_FILE}")"
APP_PW="$(read_secret "${APP_PW_FILE}")"
CH_PW="$(read_secret "${CH_PW_FILE}")"
VK_PW="$(read_secret "${VK_PW_FILE}")"
LIVE_KEY="$(read_secret "${LIVE_KEY_FILE}")"

# 3. Write 0600 valkey.conf (avoids exposing --requirepass in ps).
VALKEY_CONF="${SECRETS_DIR}/valkey.conf"
if [ ! -s "${VALKEY_CONF}" ] || [ "${REGENERATE_ENV}" -eq 1 ]; then
  tmp_vk="${VALKEY_CONF}.tmp.$$"
  {
    printf 'requirepass %s\n' "${VK_PW}"
    printf 'appendonly yes\n'
  } > "${tmp_vk}"
  chmod 0600 "${tmp_vk}"
  mv -f "${tmp_vk}" "${VALKEY_CONF}"
fi
if [ "${IS_ROOT}" -eq 1 ]; then
  chown "${VALKEY_UID}" "${VALKEY_CONF}"
  chmod 0600 "${VALKEY_CONF}"
else
  echo "[bootstrap] WARN: not running as root; ensure ${VALKEY_CONF} is readable by valkey uid ${VALKEY_UID} (mode 0600)." >&2
fi

# 4. Write 0600 .env.hosted atomically if missing (or when --regenerate-env is set).
if [ ! -s "${ENV_FILE}" ] || [ "${REGENERATE_ENV}" -eq 1 ]; then
  tmp_env="${ENV_FILE}.tmp.$$"
  {
    printf 'ZENVORA_PUBLIC_HOST=%s\n' "${PUBLIC_HOST}"
    printf 'ZENVORA_SITE_ADDRESS=%s\n' "${SITE_ADDRESS}"
    printf 'POSTGRES_USER=zenvora_migrator\n'
    printf 'POSTGRES_DB=zenvora\n'
    printf 'POSTGRES_PASSWORD=%s\n' "${PG_PW}"
    printf 'ZENVORA_APP_DB_PASSWORD=%s\n' "${APP_PW}"
    printf 'CLICKHOUSE_USER=zenvora\n'
    printf 'CLICKHOUSE_DB=zenvora\n'
    printf 'CLICKHOUSE_PASSWORD=%s\n' "${CH_PW}"
    printf 'VALKEY_PASSWORD=%s\n' "${VK_PW}"
    printf 'ZENVORA_VALKEY_CONF=%s\n' "${VALKEY_CONF}"
    printf 'ZENVORA_LIVE_INTERNAL_KEY=%s\n' "${LIVE_KEY}"
    printf 'ZENVORA_PKI_DIR=%s\n' "${PKI_DIR}"
    printf 'ZENVORA_ENROLL_PKI_DIR=%s\n' "${ENROLL_PKI_DIR:-/etc/zenvora/enroll-pki}"
    printf 'ZENVORA_AGENT_DIST_DIR=%s\n' "${AGENT_DIST_DIR:-/var/lib/zenvora/agent-dist}"
    printf 'ZENVORA_PUBLIC_BASE_URL=https://%s\n' "${PUBLIC_HOST}"
    printf 'ZENVORA_GATEWAY_MTLS_URL=https://%s:9443\n' "${PUBLIC_HOST}"
  } > "${tmp_env}"
  chmod 0600 "${tmp_env}"
  mv -f "${tmp_env}" "${ENV_FILE}"
  if [ "${IS_ROOT}" -eq 1 ]; then
    chown root:root "${ENV_FILE}"
  fi
fi

# 5. Build container images from repo root context (unless --no-build).
if [ "${NO_BUILD}" -eq 0 ]; then
  echo "[bootstrap] Building Hosted Lite images"
  ${OCI_COMPOSE} -f "${COMPOSE_FILE}" --env-file "${ENV_FILE}" build
fi

# 6. Issue deployment-unique PKI via gateway image (--entrypoint /usr/local/bin/pki).
PKI_USER_ARGS=""
if [ "${IS_ROOT}" -eq 1 ]; then
  PKI_USER_ARGS="--user 0:0"
fi

if [ ! -f "${PKI_DIR}/ca.key" ]; then
  echo "[bootstrap] Initializing deployment CA in ${PKI_DIR}"
  # shellcheck disable=SC2086
  ${OCI_BIN} run --rm ${PKI_USER_ARGS} --entrypoint /usr/local/bin/pki \
    -v "${PKI_DIR}:/pki:Z" "${GATEWAY_IMAGE}" \
    --mode init --ca-dir /pki --out-dir /pki
fi

if [ ! -f "${PKI_DIR}/gateway.key" ]; then
  echo "[bootstrap] Issuing gateway certificate (SAN DNS: ${GATEWAY_DNS})"
  if [ -n "${GATEWAY_IPS}" ]; then
    # shellcheck disable=SC2086
    ${OCI_BIN} run --rm ${PKI_USER_ARGS} --entrypoint /usr/local/bin/pki \
      -v "${PKI_DIR}:/pki:Z" "${GATEWAY_IMAGE}" \
      --mode gateway --ca-dir /pki --out-dir /pki \
      --dns-names "${GATEWAY_DNS}" --ip-addrs "${GATEWAY_IPS}"
  else
    # shellcheck disable=SC2086
    ${OCI_BIN} run --rm ${PKI_USER_ARGS} --entrypoint /usr/local/bin/pki \
      -v "${PKI_DIR}:/pki:Z" "${GATEWAY_IMAGE}" \
      --mode gateway --ca-dir /pki --out-dir /pki \
      --dns-names "${GATEWAY_DNS}"
  fi
fi

# Dedicated pathlen:0 enrollment sub-CA for services.api (UID/GID 10001:10001).
# Root ca.key and gateway.key stay isolated in ${PKI_DIR}.
ENROLL_PKI_DIR="${ENROLL_PKI_DIR:-/etc/zenvora/enroll-pki}"
AGENT_DIST_DIR="${AGENT_DIST_DIR:-/var/lib/zenvora/agent-dist}"
mkdir -p "${ENROLL_PKI_DIR}" "${AGENT_DIST_DIR}"
if [ ! -f "${ENROLL_PKI_DIR}/enroll-ca.key" ]; then
  echo "[bootstrap] Issuing pathlen:0 enrollment sub-CA in ${ENROLL_PKI_DIR}"
  # shellcheck disable=SC2086
  ${OCI_BIN} run --rm ${PKI_USER_ARGS} --entrypoint /usr/local/bin/pki \
    -v "${PKI_DIR}:/ca:ro,Z" -v "${ENROLL_PKI_DIR}:/enroll:Z" "${GATEWAY_IMAGE}" \
    --mode subca --ca-dir /ca --out-dir /enroll
fi
if [ -f "${PKI_DIR}/ca.crt" ]; then
  cp -f "${PKI_DIR}/ca.crt" "${ENROLL_PKI_DIR}/ca.crt"
fi
if [ "${IS_ROOT}" -eq 1 ]; then
  chown 10001:10001 "${ENROLL_PKI_DIR}"
  chmod 0700 "${ENROLL_PKI_DIR}"
  [ -f "${ENROLL_PKI_DIR}/enroll-ca.key" ] && chown 10001:10001 "${ENROLL_PKI_DIR}/enroll-ca.key" && chmod 0600 "${ENROLL_PKI_DIR}/enroll-ca.key"
  [ -f "${ENROLL_PKI_DIR}/enroll-ca.crt" ] && chown 10001:10001 "${ENROLL_PKI_DIR}/enroll-ca.crt" && chmod 0644 "${ENROLL_PKI_DIR}/enroll-ca.crt"
  [ -f "${ENROLL_PKI_DIR}/ca.crt" ] && chown 10001:10001 "${ENROLL_PKI_DIR}/ca.crt" && chmod 0644 "${ENROLL_PKI_DIR}/ca.crt"
  chmod 0755 "${AGENT_DIST_DIR}"
fi

# Resolve gateway container UID/GID at runtime (Alpine default: 10001:101).
if [ -z "${GATEWAY_UID}" ]; then
  GATEWAY_UID="$("${OCI_BIN}" run --rm --entrypoint id "${GATEWAY_IMAGE}" -u | tr -d '\r\n')"
fi
if [ -z "${GATEWAY_GID}" ]; then
  GATEWAY_GID="$("${OCI_BIN}" run --rm --entrypoint id "${GATEWAY_IMAGE}" -g | tr -d '\r\n')"
fi

if [ "${IS_ROOT}" -eq 1 ]; then
  chown "root:${GATEWAY_GID}" "${PKI_DIR}"
  chmod 0750 "${PKI_DIR}"
  if [ -f "${PKI_DIR}/ca.key" ]; then
    chown root:root "${PKI_DIR}/ca.key"
    chmod 0600 "${PKI_DIR}/ca.key"
  fi
  if [ -f "${PKI_DIR}/gateway.key" ]; then
    chown "${GATEWAY_UID}:${GATEWAY_GID}" "${PKI_DIR}/gateway.key"
    chmod 0600 "${PKI_DIR}/gateway.key"
  fi
  if [ -f "${PKI_DIR}/ca.crt" ]; then
    chmod 0644 "${PKI_DIR}/ca.crt"
  fi
  if [ -f "${PKI_DIR}/gateway.crt" ]; then
    chmod 0644 "${PKI_DIR}/gateway.crt"
  fi
else
  echo "[bootstrap] WARN: not running as root; run manually:" >&2
  echo "  chown root:${GATEWAY_GID} ${PKI_DIR} && chmod 0750 ${PKI_DIR}" >&2
  echo "  chown root:root ${PKI_DIR}/ca.key && chmod 0600 ${PKI_DIR}/ca.key" >&2
  echo "  chown ${GATEWAY_UID}:${GATEWAY_GID} ${PKI_DIR}/gateway.key && chmod 0600 ${PKI_DIR}/gateway.key" >&2
fi

# 7. Start backing stores, run migrations, and run non-seed bootstrap-hosted.
echo "[bootstrap] Starting backing stores (postgres, clickhouse, valkey)"
${OCI_COMPOSE} -f "${COMPOSE_FILE}" --env-file "${ENV_FILE}" up -d --wait postgres clickhouse valkey

echo "[bootstrap] Running database migrations (up)"
${OCI_COMPOSE} -f "${COMPOSE_FILE}" --env-file "${ENV_FILE}" run --rm migrate up

echo "[bootstrap] Running bootstrap-hosted for tenant '${TENANT_SLUG}'"
TOKEN_BASENAME="$(basename "${TOKEN_OUT}")"
${OCI_COMPOSE} -f "${COMPOSE_FILE}" --env-file "${ENV_FILE}" run --rm \
  --user 0:0 \
  -e ZENVORA_APP_DB_PASSWORD_FILE=/secrets/app_db_password \
  -v "${SECRETS_DIR}:/secrets:Z" \
  migrate bootstrap-hosted \
  --tenant-name "${TENANT_NAME}" \
  --tenant-slug "${TENANT_SLUG}" \
  --token-out "/secrets/${TOKEN_BASENAME}"

if [ -f "${TOKEN_OUT}" ]; then
  if [ "${IS_ROOT}" -eq 1 ]; then
    chown root:root "${TOKEN_OUT}"
  fi
  chmod 0600 "${TOKEN_OUT}"
fi

# 8. Start application stack and verify internal /readyz.
echo "[bootstrap] Starting gateway, api, and reverse-proxy"
${OCI_COMPOSE} -f "${COMPOSE_FILE}" --env-file "${ENV_FILE}" up -d --wait gateway api reverse-proxy

echo "[bootstrap] Verifying internal api /readyz"
${OCI_COMPOSE} -f "${COMPOSE_FILE}" --env-file "${ENV_FILE}" exec -T api \
  python -c 'import json, sys, urllib.request; body = json.loads(urllib.request.urlopen("http://127.0.0.1:8000/readyz", timeout=5).read().decode("utf-8")); assert body.get("status") == "ready", body; print("READYZ_OK:", json.dumps(body))'

cat <<EOF

[bootstrap] Hosted Lite bootstrap complete.
  Env file:        ${ENV_FILE} (0600)
  PKI directory:   ${PKI_DIR} (0750 root:${GATEWAY_GID}; ca.key root:root 0600; gateway.key ${GATEWAY_UID}:${GATEWAY_GID} 0600)
  Admin token:     ${TOKEN_OUT} (0600, root-only — do not print or commit)
  Published ports: :443 (HTTPS UI/API), :9443 (raw mTLS gateway)
  Next steps:      docs/operations/hosted-lite-deployment-guide.md
EOF
