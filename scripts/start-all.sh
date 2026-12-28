#!/usr/bin/env bash
set -euo pipefail

# Starts the full Zenvora local dev stack on Linux:
#   1. Podman Compose (Kafka, ClickHouse, Postgres+pgvector, Valkey, SeaweedFS)
#   2. Storage migrations & dev seed
#   3. Dev PKI certs (if missing)
#   4. Go ingestion gateway (gateway/)
#   5. Python FastAPI control plane (api/)
#   6. React/Vite frontend (ui/)

PROFILE="standard"
while [[ $# -gt 0 ]]; do
  case "$1" in
    --profile)
      PROFILE="${2:-}"
      shift 2
      ;;
    -h|--help)
      cat <<EOF
Usage: $(basename "$0") [--profile standard|lite]

Environment overrides:
  OCI_COMPOSE   Container compose command (default: "podman compose", fallback: "docker compose")
EOF
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 2
      ;;
  esac
done

if [[ "$PROFILE" != "standard" && "$PROFILE" != "lite" ]]; then
  echo "Invalid --profile '$PROFILE' (expected 'standard' or 'lite')" >&2
  exit 2
fi

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
LOG_DIR="$REPO_ROOT/ai-workspace/logs/start-all"
mkdir -p "$LOG_DIR"

PORTS=(5173 8000 9443 4317 4318)

if [[ -n "${OCI_COMPOSE:-}" ]]; then
  read -r -a COMPOSE_CMD <<< "$OCI_COMPOSE"
elif command -v podman >/dev/null 2>&1; then
  COMPOSE_CMD=(podman compose)
elif command -v docker >/dev/null 2>&1; then
  COMPOSE_CMD=(docker compose)
else
  echo "ERROR: neither podman nor docker found in PATH." >&2
  exit 1
fi

PIDS=()

stop_app_tree() {
  local pid="$1"
  [[ "$pid" -gt 0 ]] || return 0
  if kill -0 "$pid" 2>/dev/null; then
    kill -TERM -- "-$pid" 2>/dev/null || kill -TERM "$pid" 2>/dev/null || true
    sleep 0.5
    kill -KILL -- "-$pid" 2>/dev/null || kill -KILL "$pid" 2>/dev/null || true
  fi
}

clear_app_ports() {
  for port in "${PORTS[@]}"; do
    if command -v fuser >/dev/null 2>&1; then
      fuser -k "${port}/tcp" >/dev/null 2>&1 || true
    elif command -v lsof >/dev/null 2>&1; then
      local pids
      pids="$(lsof -tiTCP:"$port" -sTCP:LISTEN 2>/dev/null || true)"
      if [[ -n "$pids" ]]; then
        kill -TERM $pids 2>/dev/null || true
        sleep 0.3
        kill -KILL $pids 2>/dev/null || true
      fi
    fi
  done
}

cleanup() {
  echo ""
  echo "Stopping Zenvora app processes and freeing ports..."
  for pid in "${PIDS[@]:-}"; do
    stop_app_tree "$pid"
  done
  clear_app_ports
}
trap cleanup EXIT INT TERM

clear_app_ports

echo "[1/6] Starting Compose (${PROFILE} profile) via ${COMPOSE_CMD[*]}..."
if [[ "${COMPOSE_CMD[0]}" == "podman" && ! -S "${XDG_RUNTIME_DIR:-/run/user/$(id -u)}/podman/podman.sock" ]]; then
  echo "  -> Starting rootless podman.socket..."
  systemctl --user start podman.socket || {
    echo "ERROR: podman.socket is not running. Run: systemctl --user enable --now podman.socket" >&2
    exit 1
  }
fi
"${COMPOSE_CMD[@]}" -f "$REPO_ROOT/deploy/compose/compose.yml" --profile "$PROFILE" up -d --wait

echo "[2/6] Running storage migrations & seed..."
(
  cd "$REPO_ROOT/storage"
  go run ./cmd/migrate up
  ZENVORA_ENV=dev go run ./cmd/migrate seed --allow-dev-seed
)

CERT_DIR="$REPO_ROOT/deploy/certs"
if [[ ! -f "$CERT_DIR/ca.crt" ]]; then
  echo "[3/6] Generating dev PKI certs..."
  (
    cd "$REPO_ROOT/gateway"
    go run ./cmd/pki --out-dir ../deploy/certs --tenant-id 11111111-1111-1111-1111-111111111111 --host-id tenantA-host-01
  )
else
  echo "[3/6] Dev PKI certs already exist, skipping."
fi

ENROLL_PKI_DIR="$CERT_DIR/enroll-pki"
if [[ ! -f "$ENROLL_PKI_DIR/enroll-ca.crt" || ! -f "$ENROLL_PKI_DIR/enroll-ca.key" ]]; then
  echo "  -> Generating dev enrollment sub-CA in $ENROLL_PKI_DIR..."
  (
    cd "$REPO_ROOT/gateway"
    go run ./cmd/pki --mode subca --ca-dir "$CERT_DIR" --out-dir "$ENROLL_PKI_DIR"
  )
fi

AGENT_DIST_DIR="${ZENVORA_AGENT_DIST_DIR:-$REPO_ROOT/ai-workspace/agent-dist}"
AGENT_BIN_AMD64="$REPO_ROOT/agent/target/release/agent-core"
if [[ -f "$AGENT_BIN_AMD64" ]]; then
  bash "$REPO_ROOT/scripts/stage-agent-dist.sh" \
    --out-dir "$AGENT_DIST_DIR" \
    --ca-cert "$CERT_DIR/ca.crt" \
    --bin-amd64 "$AGENT_BIN_AMD64"
else
  bash "$REPO_ROOT/scripts/stage-agent-dist.sh" \
    --out-dir "$AGENT_DIST_DIR" \
    --ca-cert "$CERT_DIR/ca.crt"
  echo "  -> Note: $AGENT_BIN_AMD64 not found; staged install.sh + ca.crt only."
fi

echo "[4/6] Starting Go ingestion gateway..."
(
  cd "$REPO_ROOT/gateway"
  export ZENVORA_TLS_CA="$CERT_DIR/ca.crt"
  export ZENVORA_TLS_CERT="$CERT_DIR/gateway.crt"
  export ZENVORA_TLS_KEY="$CERT_DIR/gateway.key"
  exec setsid go run ./cmd/gateway >"$LOG_DIR/gateway.out.log" 2>"$LOG_DIR/gateway.err.log"
) &
PIDS+=($!)

echo "[5/6] Starting Python FastAPI control plane (127.0.0.1:8000)..."
PY_BIN="python3"
if [[ -x "$REPO_ROOT/api/.venv/bin/python" ]]; then
  PY_BIN="$REPO_ROOT/api/.venv/bin/python"
fi
(
  cd "$REPO_ROOT/api"
  export PYTHONPATH="${REPO_ROOT}${PYTHONPATH:+:$PYTHONPATH}"
  export ZENVORA_ENROLL_CA_CERT="${ZENVORA_ENROLL_CA_CERT:-$ENROLL_PKI_DIR/enroll-ca.crt}"
  export ZENVORA_ENROLL_CA_KEY="${ZENVORA_ENROLL_CA_KEY:-$ENROLL_PKI_DIR/enroll-ca.key}"
  export ZENVORA_ENROLL_TRUST_CA_CERT="${ZENVORA_ENROLL_TRUST_CA_CERT:-$CERT_DIR/ca.crt}"
  export ZENVORA_PUBLIC_BASE_URL="${ZENVORA_PUBLIC_BASE_URL:-http://127.0.0.1:8000}"
  export ZENVORA_GATEWAY_MTLS_URL="${ZENVORA_GATEWAY_MTLS_URL:-https://127.0.0.1:9443}"
  export ZENVORA_AGENT_DIST_DIR="$AGENT_DIST_DIR"
  exec setsid "$PY_BIN" -m uvicorn app.main:app --host 127.0.0.1 --port 8000 --reload >"$LOG_DIR/api.out.log" 2>"$LOG_DIR/api.err.log"
) &
PIDS+=($!)

echo "[6/6] Starting Vite frontend (ui/apps/console via bun + turbo)..."
(
  cd "$REPO_ROOT/ui"
  exec setsid bun run dev >"$LOG_DIR/ui.out.log" 2>"$LOG_DIR/ui.err.log"
) &
PIDS+=($!)

echo ""
echo "Zenvora stack is running!"
echo "  Frontend : http://localhost:5173"
echo "  API      : http://127.0.0.1:8000 (docs: http://127.0.0.1:8000/docs)"
echo "  Gateway  : mTLS :9443 | OTLP gRPC :4317 | OTLP HTTP :4318"
echo "  Logs     : $LOG_DIR"
echo ""
echo "Press Ctrl+C to stop all app processes (Podman containers stay up)."

while true; do
  sleep 2
  for pid in "${PIDS[@]}"; do
    if ! kill -0 "$pid" 2>/dev/null; then
      wait "$pid" || rc=$?
      echo "WARNING: Process PID $pid exited (code ${rc:-0}). Check logs in $LOG_DIR." >&2
      exit "${rc:-1}"
    fi
  done
done
