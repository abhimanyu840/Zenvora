#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
LOG_DIR="$REPO_ROOT/ai-workspace/scratch/e2e-logs"
BIN_DIR="$REPO_ROOT/ai-workspace/scratch/e2e-bin"
mkdir -p "$LOG_DIR" "$BIN_DIR"

API_PORT="${API_PORT:-18000}"
GW_HTTP_PORT="${GW_HTTP_PORT:-14318}"
GW_GRPC_PORT="${GW_GRPC_PORT:-19443}"
GW_OTLP_PORT="${GW_OTLP_PORT:-14317}"
JWKS_PORT="${JWKS_PORT:-18089}"
QUICK="${QUICK:-0}"

if [[ -n "${COMPOSE_CMD:-}" ]]; then
  COMPOSE_CMD="$COMPOSE_CMD"
elif command -v podman >/dev/null 2>&1; then
  COMPOSE_CMD="podman compose"
elif command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; then
  COMPOSE_CMD="docker compose"
else
  echo "[api-e2e] ERROR: neither podman nor docker found in PATH" >&2
  exit 1
fi

echo "[api-e2e] 1. Starting compose stack (standard profile)..."
$COMPOSE_CMD -f "$REPO_ROOT/deploy/compose/compose.yml" --profile standard up -d --wait

echo "[api-e2e] 2. Running storage migrations & seed..."
(cd "$REPO_ROOT/storage" && go run ./cmd/migrate up && ZENVORA_ENV=dev go run ./cmd/migrate seed)
(cd "$REPO_ROOT/gateway" && go run ./cmd/pki --out-dir ../deploy/certs --tenant-id 11111111-1111-1111-1111-111111111111 --host-id tenantA-host-01)

PYTHON_BIN="$REPO_ROOT/api/.venv/bin/python"
[[ -x "$PYTHON_BIN" ]] || PYTHON_BIN="python3"

echo "[api-e2e] 3. Seeding E2E tenants, roles, OIDC JWKS, and telemetry..."
"$PYTHON_BIN" "$REPO_ROOT/tests/api/seed.py"

echo "[api-e2e] 4. Building writer & gateway..."
(cd "$REPO_ROOT/storage" && go build -o "$BIN_DIR/writer" ./cmd/writer)
(cd "$REPO_ROOT/gateway" && go build -o "$BIN_DIR/gateway" ./cmd/gateway)

PIDS=()
cleanup() {
  for pid in "${PIDS[@]:-}"; do
    kill "$pid" >/dev/null 2>&1 || true
  done
}
trap cleanup EXIT

"$PYTHON_BIN" -m http.server "$JWKS_PORT" --bind 127.0.0.1 --directory "$REPO_ROOT/ai-workspace/e2e-seed" >"$LOG_DIR/jwks.log" 2>&1 &
PIDS+=($!)

QUEUE_BACKEND=kafka ZENVORA_KAFKA_TOPIC="zenvora.metrics.e2e" ZENVORA_KAFKA_GROUP="zenvora-writer-e2e-$$" "$BIN_DIR/writer" >"$LOG_DIR/writer.log" 2>&1 &
PIDS+=($!)

QUEUE_BACKEND=kafka \
  ZENVORA_KAFKA_TOPIC="zenvora.metrics.e2e" \
  ZENVORA_GATEWAY_LISTEN="127.0.0.1:$GW_GRPC_PORT" \
  ZENVORA_OTLP_GRPC_LISTEN="127.0.0.1:$GW_OTLP_PORT" \
  ZENVORA_OTLP_HTTP_LISTEN="127.0.0.1:$GW_HTTP_PORT" \
  "$BIN_DIR/gateway" >"$LOG_DIR/gateway.log" 2>&1 &
PIDS+=($!)

PYTHONPATH="$REPO_ROOT:$REPO_ROOT/api" \
  ZENVORA_OIDC_ISSUER="https://e2e-oidc.local" \
  ZENVORA_OIDC_AUDIENCE="zenvora-api" \
  ZENVORA_OIDC_JWKS_URL="http://127.0.0.1:$JWKS_PORT/oidc_jwks.json" \
  ZENVORA_ALLOW_PRIVATE_SSO_URLS="true" \
  ZENVORA_SAML_ENABLED="true" \
  "$PYTHON_BIN" -m uvicorn app.main:app --host 127.0.0.1 --port "$API_PORT" >"$LOG_DIR/api.log" 2>&1 &
PIDS+=($!)

for i in $(seq 1 40); do
  if curl -sf "http://127.0.0.1:$API_PORT/healthz" >/dev/null && curl -sf "http://127.0.0.1:$GW_HTTP_PORT/healthz" >/dev/null; then
    break
  fi
  sleep 0.5
done

export ZENVORA_API_URL="http://127.0.0.1:$API_PORT"
export ZENVORA_GATEWAY_HTTP_URL="http://127.0.0.1:$GW_HTTP_PORT"
export BASE_URL="$ZENVORA_API_URL"
export GATEWAY_HTTP_URL="$ZENVORA_GATEWAY_HTTP_URL"

if [[ "$QUICK" == "1" ]]; then
  echo "[api-e2e] 5. Running quick smoke (pytest contract + Newman)..."
  "$PYTHON_BIN" -m pytest "$REPO_ROOT/tests/api/pytest/test_contract_openapi.py" -v
  bash "$REPO_ROOT/tests/api/newman/run.sh"
else
  echo "[api-e2e] 5. Running full pytest API suite..."
  "$PYTHON_BIN" -m pytest "$REPO_ROOT/tests/api/pytest" -v --junitxml="$REPO_ROOT/tests/api/newman/reports/pytest-api.xml"
  echo "[api-e2e] 6. Running Newman collection..."
  bash "$REPO_ROOT/tests/api/newman/run.sh"
fi

echo "[api-e2e] All checks complete."
