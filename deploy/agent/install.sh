#!/bin/sh
# [HUMAN REVIEW] Zenvora Linux Host Agent self-service enrollment installer (Phase 59-03).
# Downloads and verifies ca.crt (DER SHA-256 pin) and agent-core binary (checksums.sha256),
# generates an ECDSA P-256 keypair + CSR locally, enrolls against
# POST /api/v1/connections/agents/enroll, and installs systemd service (or --no-systemd).
# NEVER echo enrollment tokens or private keys.
set -eu
umask 077

ARCH=""
API_URL=""
GATEWAY_ADDR=""
CA_PIN=""
HOST_ID=""
NO_SYSTEMD=0
ALLOW_RE_ENROLL=0
TOKEN_FROM_STDIN=0
INSTALL_DIR="/usr/bin"
ETC_DIR="/etc/zenvora"
PKI_DIR="/etc/zenvora/pki"
STATE_DIR="/var/lib/zenvora"

usage() {
  cat <<'EOF'
Usage: install.sh --api-url <https://host> --gateway-addr <https://host:9443> --ca-pin <64-hex> [options]

Token delivery (avoid argv):
  ZENVORA_ENROLL_TOKEN=<token>   Environment variable (preferred)
  --enroll-token-stdin           Read enrollment token from stdin

Options:
  --arch <amd64|arm64>           Target architecture (auto-detected if omitted)
  --host-id <id>                 Host identifier (defaults to sanitized hostname)
  --install-dir <dir>            Binary install dir (default: /usr/bin)
  --etc-dir <dir>                Config dir (default: /etc/zenvora)
  --state-dir <dir>              SQLite buffer dir (default: /var/lib/zenvora)
  --no-systemd                   Skip systemd unit setup & user creation
  --allow-re-enroll              Allow replacing an existing enrolled host_id
EOF
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --arch) ARCH="${2:-}"; shift 2 ;;
    --api-url) API_URL="${2:-}"; shift 2 ;;
    --gateway-addr) GATEWAY_ADDR="${2:-}"; shift 2 ;;
    --ca-pin) CA_PIN="${2:-}"; shift 2 ;;
    --host-id) HOST_ID="${2:-}"; shift 2 ;;
    --install-dir) INSTALL_DIR="${2:-}"; shift 2 ;;
    --etc-dir) ETC_DIR="${2:-}"; shift 2 ;;
    --state-dir) STATE_DIR="${2:-}"; shift 2 ;;
    --no-systemd) NO_SYSTEMD=1; shift ;;
    --allow-re-enroll) ALLOW_RE_ENROLL=1; shift ;;
    --enroll-token-stdin) TOKEN_FROM_STDIN=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "ERROR: unknown option: $1" >&2; exit 2 ;;
  esac
done

ENROLL_TOKEN="${ZENVORA_ENROLL_TOKEN:-}"
if [ "${TOKEN_FROM_STDIN}" -eq 1 ]; then
  IFS= read -r ENROLL_TOKEN || true
fi
unset ZENVORA_ENROLL_TOKEN

[ -n "${API_URL}" ] || { echo "ERROR: --api-url is required" >&2; exit 2; }
[ -n "${GATEWAY_ADDR}" ] || { echo "ERROR: --gateway-addr is required" >&2; exit 2; }
[ -n "${CA_PIN}" ] || { echo "ERROR: --ca-pin is required" >&2; exit 2; }
[ -n "${ENROLL_TOKEN}" ] || { echo "ERROR: provide enrollment token via ZENVORA_ENROLL_TOKEN or --enroll-token-stdin" >&2; exit 2; }

API_URL="${API_URL%/}"
GATEWAY_ADDR="${GATEWAY_ADDR%/}"
CA_PIN="$(printf '%s' "${CA_PIN}" | tr '[:upper:]' '[:lower:]')"
case "${CA_PIN}" in
  *placeholder*|*sha256_ca_pin*) echo "ERROR: placeholder --ca-pin rejected" >&2; exit 2 ;;
esac
if ! printf '%s' "${CA_PIN}" | grep -Eq '^[0-9a-f]{64}$'; then
  echo "ERROR: --ca-pin must be 64 lowercase hex characters" >&2
  exit 2
fi

if [ -z "${ARCH}" ]; then
  case "$(uname -m)" in
    x86_64|amd64) ARCH="amd64" ;;
    aarch64|arm64) ARCH="arm64" ;;
    *) echo "ERROR: unsupported architecture '$(uname -m)'; pass --arch amd64|arm64" >&2; exit 1 ;;
  esac
fi

if [ "${NO_SYSTEMD}" -eq 0 ] && [ "$(id -u)" -ne 0 ]; then
  echo "ERROR: run as root (sudo) or pass --no-systemd" >&2
  exit 1
fi

for cmd in curl openssl sha256sum python3; do
  command -v "${cmd}" >/dev/null 2>&1 || { echo "ERROR: required tool '${cmd}' not found" >&2; exit 1; }
done

if [ -z "${HOST_ID}" ]; then
  raw_host="$(hostname -f 2>/dev/null || hostname)"
  HOST_ID="$(printf '%s' "${raw_host}" | tr -c 'a-zA-Z0-9._-' '-' | sed 's/^-*//;s/-*$//' | cut -c1-128)"
fi
if ! printf '%s' "${HOST_ID}" | grep -Eq '^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$'; then
  echo "ERROR: invalid --host-id '${HOST_ID}'" >&2
  exit 2
fi

PKI_DIR="${ETC_DIR}/pki"
TMP_DIR="$(mktemp -d)"
BACKUP_DIR=""
cleanup() {
  rm -rf "${TMP_DIR}"
}
trap cleanup EXIT INT TERM

echo "[zenvora] Downloading and verifying CA pin..."
if ! curl -fsSL "${API_URL}/api/v1/agent-dist/ca.crt" -o "${TMP_DIR}/ca.crt" 2>/dev/null; then
  curl -fsSLk "${API_URL}/api/v1/agent-dist/ca.crt" -o "${TMP_DIR}/ca.crt"
fi
ACTUAL_PIN="$(openssl x509 -in "${TMP_DIR}/ca.crt" -outform DER | sha256sum | awk '{print $1}' | tr '[:upper:]' '[:lower:]')"
if [ "${ACTUAL_PIN}" != "${CA_PIN}" ]; then
  echo "ERROR: CA pin mismatch (expected ${CA_PIN}, got ${ACTUAL_PIN})" >&2
  exit 1
fi

BIN_NAME="agent-core-linux-${ARCH}"
echo "[zenvora] Downloading ${BIN_NAME} and verifying checksum..."
curl -fsSL --cacert "${TMP_DIR}/ca.crt" "${API_URL}/api/v1/agent-dist/checksums.sha256" -o "${TMP_DIR}/checksums.sha256"
curl -fsSL --cacert "${TMP_DIR}/ca.crt" "${API_URL}/api/v1/agent-dist/${BIN_NAME}" -o "${TMP_DIR}/${BIN_NAME}"
(
  cd "${TMP_DIR}"
  grep " ${BIN_NAME}\$" checksums.sha256 | sha256sum -c -
)

echo "[zenvora] Generating local ECDSA P-256 keypair and CSR..."
openssl ecparam -name prime256v1 -genkey -noout -out "${TMP_DIR}/agent.key"
chmod 0600 "${TMP_DIR}/agent.key"
openssl req -new -key "${TMP_DIR}/agent.key" -subj "/CN=agent-${HOST_ID}" -out "${TMP_DIR}/agent.csr"

AGENT_VERSION="$("${TMP_DIR}/${BIN_NAME}" --version 2>/dev/null || true)"
AGENT_VERSION="$(printf '%s' "${AGENT_VERSION}" | tr -d '[:space:]')"
[ -n "${AGENT_VERSION}" ] || AGENT_VERSION="0.1.0"

echo "[zenvora] Enrolling host '${HOST_ID}' (agent v${AGENT_VERSION})..."
ALLOW_RE_ENROLL_BOOL="false"
[ "${ALLOW_RE_ENROLL}" -eq 1 ] && ALLOW_RE_ENROLL_BOOL="true"
HOST_ID_ENV="${HOST_ID}" \
AGENT_VERSION_ENV="${AGENT_VERSION}" \
CSR_PATH_ENV="${TMP_DIR}/agent.csr" \
REENROLL_ENV="${ALLOW_RE_ENROLL_BOOL}" \
REQ_PATH_ENV="${TMP_DIR}/enroll-req.json" \
ENROLL_TOKEN_ENV="${ENROLL_TOKEN}" \
python3 -c '
import json, os, pathlib, socket
payload = {
    "enrollment_token": os.environ["ENROLL_TOKEN_ENV"],
    "host_id": os.environ["HOST_ID_ENV"],
    "csr_pem": pathlib.Path(os.environ["CSR_PATH_ENV"]).read_text("utf-8"),
    "hostname": socket.gethostname(),
    "agent_version": os.environ["AGENT_VERSION_ENV"],
    "allow_re_enroll": os.environ["REENROLL_ENV"] == "true",
}
pathlib.Path(os.environ["REQ_PATH_ENV"]).write_text(json.dumps(payload), "utf-8")
'
unset ENROLL_TOKEN

HTTP_CODE="$(curl -sS --cacert "${TMP_DIR}/ca.crt" \
  -o "${TMP_DIR}/enroll-resp.json" \
  -w '%{http_code}' \
  -H 'Content-Type: application/json' \
  --data-binary "@${TMP_DIR}/enroll-req.json" \
  "${API_URL}/api/v1/connections/agents/enroll")"
rm -f "${TMP_DIR}/enroll-req.json"

if [ "${HTTP_CODE}" != "200" ]; then
  echo "ERROR: enrollment failed (HTTP ${HTTP_CODE}):" >&2
  cat "${TMP_DIR}/enroll-resp.json" >&2 || true
  exit 1
fi

RESP_PATH_ENV="${TMP_DIR}/enroll-resp.json" \
OUT_DIR_ENV="${TMP_DIR}" \
GW_ADDR_ENV="${GATEWAY_ADDR}" \
PKI_DIR_ENV="${PKI_DIR}" \
STATE_DIR_ENV="${STATE_DIR}" \
python3 -c '
import json, os, pathlib, urllib.parse
data = json.loads(pathlib.Path(os.environ["RESP_PATH_ENV"]).read_text("utf-8"))
out = pathlib.Path(os.environ["OUT_DIR_ENV"])
(out / "client.crt").write_text(data["client_cert_pem"], "utf-8")
(out / "trust-ca.crt").write_text(data["ca_cert_pem"], "utf-8")
gw = (data.get("gateway_addr") or os.environ["GW_ADDR_ENV"]).rstrip("/")
parsed = urllib.parse.urlparse(gw)
domain = parsed.hostname or "localhost"
pki_dir = os.environ.get("PKI_DIR_ENV", "/etc/zenvora/pki")
state_dir = os.environ.get("STATE_DIR_ENV", "/var/lib/zenvora")
tenant_id = data["tenant_id"]
host_id = data["host_id"]
env_lines = [
    f"ZENVORA_GATEWAY_ADDR={gw}",
    f"ZENVORA_DOMAIN_NAME={domain}",
    f"ZENVORA_TENANT_ID={tenant_id}",
    f"ZENVORA_HOST_ID={host_id}",
    f"ZENVORA_CA_CERT={pki_dir}/ca.crt",
    f"ZENVORA_CLIENT_CERT={pki_dir}/agent.crt",
    f"ZENVORA_CLIENT_KEY={pki_dir}/agent.key",
    f"ZENVORA_BUFFER_PATH={state_dir}/agent-buffer.db",
]
(out / "agent.env").write_text("\n".join(env_lines) + "\n", "utf-8")
'

BACKUP_DIR="$(mktemp -d "${TMP_DIR}/backup.XXXXXX")"
mkdir -p "${INSTALL_DIR}" "${ETC_DIR}" "${PKI_DIR}" "${STATE_DIR}"
for f in "${ETC_DIR}/agent.env" "${PKI_DIR}/agent.crt" "${PKI_DIR}/agent.key" "${PKI_DIR}/ca.crt"; do
  [ -f "${f}" ] && cp -p "${f}" "${BACKUP_DIR}/" || true
done

install -m 0755 "${TMP_DIR}/${BIN_NAME}" "${INSTALL_DIR}/zenvora-agent"
install -m 0640 "${TMP_DIR}/client.crt" "${PKI_DIR}/agent.crt"
install -m 0600 "${TMP_DIR}/agent.key" "${PKI_DIR}/agent.key"
install -m 0640 "${TMP_DIR}/trust-ca.crt" "${PKI_DIR}/ca.crt"
install -m 0600 "${TMP_DIR}/agent.env" "${ETC_DIR}/agent.env"

if [ "${NO_SYSTEMD}" -eq 1 ]; then
  echo "[zenvora] Enrolled (--no-systemd). Start with:"
  echo "  set -a && . ${ETC_DIR}/agent.env && set +a && ${INSTALL_DIR}/zenvora-agent"
  exit 0
fi

if ! id zenvora-agent >/dev/null 2>&1; then
  useradd --system --no-create-home --shell /usr/sbin/nologin zenvora-agent
fi
chown root:zenvora-agent "${ETC_DIR}" "${PKI_DIR}" "${PKI_DIR}/agent.crt" "${PKI_DIR}/ca.crt"
chmod 0750 "${ETC_DIR}" "${PKI_DIR}"
chown zenvora-agent:zenvora-agent "${PKI_DIR}/agent.key" "${ETC_DIR}/agent.env" "${STATE_DIR}"
chmod 0600 "${PKI_DIR}/agent.key" "${ETC_DIR}/agent.env"
chmod 0750 "${STATE_DIR}"

cat > /etc/systemd/system/zenvora-agent.service <<EOF
[Unit]
Description=Zenvora Host Agent
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=zenvora-agent
Group=zenvora-agent
EnvironmentFile=${ETC_DIR}/agent.env
ExecStart=${INSTALL_DIR}/zenvora-agent
Restart=on-failure
RestartSec=5s
TimeoutStopSec=30s
WorkingDirectory=${STATE_DIR}
StateDirectory=zenvora
StateDirectoryMode=0750
ConfigurationDirectory=zenvora
ConfigurationDirectoryMode=0750
ReadOnlyPaths=${ETC_DIR}
ReadWritePaths=${STATE_DIR}
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
PrivateDevices=true
ProtectKernelTunables=true
ProtectKernelModules=true
ProtectKernelLogs=true
ProtectControlGroups=true
RestrictSUIDSGID=true
RestrictRealtime=true
RestrictNamespaces=true
LockPersonality=true
CapabilityBoundingSet=
AmbientCapabilities=
SystemCallArchitectures=native
ProcSubset=all
UMask=0027
StandardOutput=journal
StandardError=journal
SyslogIdentifier=zenvora-agent

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
if ! systemctl enable --now zenvora-agent; then
  echo "ERROR: zenvora-agent failed to start; restoring previous config if present" >&2
  for name in agent.env agent.crt agent.key ca.crt; do
    if [ -f "${BACKUP_DIR}/${name}" ]; then
      if [ "${name}" = "agent.env" ]; then
        cp -p "${BACKUP_DIR}/${name}" "${ETC_DIR}/${name}"
      else
        cp -p "${BACKUP_DIR}/${name}" "${PKI_DIR}/${name}"
      fi
    fi
  done
  exit 1
fi
echo "[zenvora] Agent enrolled and running (zenvora-agent.service)."
