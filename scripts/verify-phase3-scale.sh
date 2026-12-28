#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
COMPOSE_FILE="$ROOT_DIR/deploy/compose/compose.yml"
SCRATCH_DIR="$ROOT_DIR/ai-workspace/scratch"
BIN_DIR="$SCRATCH_DIR/phase3-bin"
LOG_DIR="$SCRATCH_DIR/phase3-logs"
MIDPOINT_MARKER="$SCRATCH_DIR/phase3-midpoint-$$.txt"
mkdir -p "$BIN_DIR" "$LOG_DIR"

TENANT_ID="00000000-0000-0000-0000-000000000001"
HOST_ID="dev-host-01"

PY_BIN="python3"
if [[ -x "$ROOT_DIR/api/.venv/bin/python" ]]; then
  PY_BIN="$ROOT_DIR/api/.venv/bin/python"
fi

echo "[scale] 1. Starting Podman Compose (standard profile)..."
podman compose -f "$COMPOSE_FILE" --profile standard up -d --wait

echo "[scale] 2. Running storage migrations and idempotent seed..."
(cd "$ROOT_DIR/storage" && go run ./cmd/migrate up && ZENVORA_ENV=dev go run ./cmd/migrate seed)

echo "[scale] 3. Generating dev mTLS PKI into deploy/certs/..."
(cd "$ROOT_DIR/gateway" && go run ./cmd/pki --out-dir ../deploy/certs --tenant-id "$TENANT_ID" --host-id "$HOST_ID")

echo "[scale] 4. Building writer, gateway, and load test binaries..."
WRITER_BIN="$BIN_DIR/writer"
GATEWAY_BIN="$BIN_DIR/gateway"
LOAD_BIN="$BIN_DIR/load"
(cd "$ROOT_DIR/storage" && go build -o "$WRITER_BIN" ./cmd/writer)
(cd "$ROOT_DIR/gateway" && go build -o "$GATEWAY_BIN" ./cmd/gateway)
(cd "$ROOT_DIR/tests" && go build -o "$LOAD_BIN" ./load)

WRITER_PID=""
GATEWAY_PID=""
API_PID=""
LOAD_PID=""

cleanup() {
  for p in "$LOAD_PID" "$API_PID" "$GATEWAY_PID" "$WRITER_PID"; do
    if [[ -n "$p" ]] && kill -0 "$p" 2>/dev/null; then
      kill "$p" 2>/dev/null || true
      wait "$p" 2>/dev/null || true
    fi
  done
  rm -f "$MIDPOINT_MARKER"
}
trap cleanup EXIT

start_writer() {
  (cd "$ROOT_DIR" && "$WRITER_BIN" >"$LOG_DIR/writer.out.log" 2>"$LOG_DIR/writer.err.log") &
  WRITER_PID=$!
}

start_gateway() {
  (cd "$ROOT_DIR" && QUEUE_BACKEND=kafka ZENVORA_GATEWAY_LISTEN=127.0.0.1:9443 "$GATEWAY_BIN" >"$LOG_DIR/gateway.out.log" 2>"$LOG_DIR/gateway.err.log") &
  GATEWAY_PID=$!
}

wait_tcp() {
  local port="$1"
  for _ in $(seq 1 30); do
    if "$PY_BIN" -c "import socket; s=socket.create_connection(('127.0.0.1',$port),1); s.close()" 2>/dev/null; then
      return 0
    fi
    sleep 0.3
  done
  return 1
}

echo "[scale] 5. Starting storage/writer, gateway, and api..."
start_writer
start_gateway
(cd "$ROOT_DIR/api" && PYTHONPATH="$ROOT_DIR:$ROOT_DIR/api" "$PY_BIN" -m uvicorn app.main:app --host 127.0.0.1 --port 8000 >"$LOG_DIR/api.out.log" 2>"$LOG_DIR/api.err.log") &
API_PID=$!

for _ in $(seq 1 30); do
  if curl -fsS "http://127.0.0.1:8000/healthz" >/dev/null 2>&1; then
    break
  fi
  sleep 0.5
done
curl -fsS "http://127.0.0.1:8000/healthz" >/dev/null
wait_tcp 9443
sleep 3

echo "[scale] 6. Running 1,000-host load test (>= 50k metrics/sec) with mid-stream restart..."
(cd "$ROOT_DIR" && "$LOAD_BIN" \
  -hosts 1000 \
  -samples-per-batch 100 \
  -batches-per-host 1 \
  -tail-batches-per-host 1 \
  -tail-pause 1s \
  -workers 100 \
  -min-rate 50000 \
  -verify-clickhouse \
  -settle-timeout 90s \
  -midpoint-marker "$MIDPOINT_MARKER" >"$LOG_DIR/load.out.log" 2>"$LOG_DIR/load.err.log") &
LOAD_PID=$!

for _ in $(seq 1 120); do
  if [[ -f "$MIDPOINT_MARKER" ]]; then
    BURST_RATE=$(tr -d '[:space:]' < "$MIDPOINT_MARKER")
    echo "[scale] Midpoint reached (burst rate: $BURST_RATE metrics/sec). Restarting gateway and writer..."
    kill "$GATEWAY_PID" 2>/dev/null || true; wait "$GATEWAY_PID" 2>/dev/null || true
    kill "$WRITER_PID" 2>/dev/null || true; wait "$WRITER_PID" 2>/dev/null || true
    start_writer
    start_gateway
    wait_tcp 9443
    echo "[scale] Gateway and storage/writer restarted."
    break
  fi
  if ! kill -0 "$LOAD_PID" 2>/dev/null; then
    break
  fi
  sleep 0.25
done

wait "$LOAD_PID"
cat "$LOG_DIR/load.out.log" "$LOG_DIR/load.err.log"

echo "[scale] 7. Running live cross-tenant isolation suite (ZENVORA_INTEGRATION=1)..."
(cd "$ROOT_DIR/tests" && ZENVORA_INTEGRATION=1 go test -race -v ./isolation/...)

echo "[scale] PHASE 3 SCALE & ISOLATION GATE PASSED"
