#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
COMPOSE_FILE="$ROOT_DIR/deploy/compose/compose.yml"
SCRATCH_DIR="$ROOT_DIR/ai-workspace/scratch"
BIN_DIR="$SCRATCH_DIR/e2e-bin"
LOG_DIR="$SCRATCH_DIR/e2e-logs"
mkdir -p "$BIN_DIR" "$LOG_DIR"

TENANT_ID="00000000-0000-0000-0000-000000000001"
HOST_ID="dev-host-01"
DEV_TOKEN="hb_dev_token_local_only_00000001"

PY_BIN="python3"
if [[ -x "$ROOT_DIR/api/.venv/bin/python" ]]; then
  PY_BIN="$ROOT_DIR/api/.venv/bin/python"
fi

echo "[e2e] 1. Starting Podman Compose (standard profile)..."
podman compose -f "$COMPOSE_FILE" --profile standard up -d --wait

echo "[e2e] 2. Running storage migrations and idempotent seed..."
(cd "$ROOT_DIR/storage" && go run ./cmd/migrate up && ZENVORA_ENV=dev go run ./cmd/migrate seed)

echo "[e2e] 3. Generating dev mTLS PKI into deploy/certs/..."
(cd "$ROOT_DIR/gateway" && go run ./cmd/pki --out-dir ../deploy/certs --tenant-id "$TENANT_ID" --host-id "$HOST_ID")

echo "[e2e] 4. Building writer, gateway, and agent release binaries..."
WRITER_BIN="$BIN_DIR/writer"
GATEWAY_BIN="$BIN_DIR/gateway"
AGENT_BIN="$ROOT_DIR/agent/target/release/agent-core"
(cd "$ROOT_DIR/storage" && go build -o "$WRITER_BIN" ./cmd/writer)
(cd "$ROOT_DIR/gateway" && go build -o "$GATEWAY_BIN" ./cmd/gateway)
cargo build --release --manifest-path "$ROOT_DIR/agent/Cargo.toml"

AGENT_DB="$SCRATCH_DIR/e2e-agent-$$.db"
WRITER_PID=""
GATEWAY_PID=""
API_PID=""
AGENT_PID=""

cleanup() {
  for p in "$AGENT_PID" "$API_PID" "$GATEWAY_PID" "$WRITER_PID"; do
    if [[ -n "$p" ]] && kill -0 "$p" 2>/dev/null; then
      kill "$p" 2>/dev/null || true
      wait "$p" 2>/dev/null || true
    fi
  done
  rm -f "${AGENT_DB}"*
}
trap cleanup EXIT

echo "[e2e] 5. Starting storage/writer, gateway (QUEUE_BACKEND=kafka), and api..."
(cd "$ROOT_DIR" && "$WRITER_BIN" >"$LOG_DIR/writer.out.log" 2>"$LOG_DIR/writer.err.log") &
WRITER_PID=$!

(cd "$ROOT_DIR" && QUEUE_BACKEND=kafka ZENVORA_GATEWAY_LISTEN=127.0.0.1:9443 "$GATEWAY_BIN" >"$LOG_DIR/gateway.out.log" 2>"$LOG_DIR/gateway.err.log") &
GATEWAY_PID=$!

(cd "$ROOT_DIR/api" && PYTHONPATH="$ROOT_DIR:$ROOT_DIR/api" "$PY_BIN" -m uvicorn app.main:app --host 127.0.0.1 --port 8000 >"$LOG_DIR/api.out.log" 2>"$LOG_DIR/api.err.log") &
API_PID=$!

for i in $(seq 1 30); do
  if curl -fsS "http://127.0.0.1:8000/healthz" >/dev/null 2>&1; then
    break
  fi
  sleep 0.5
done
curl -fsS "http://127.0.0.1:8000/healthz" >/dev/null

for i in $(seq 1 20); do
  if "$PY_BIN" -c "import socket; s=socket.create_connection(('127.0.0.1',9443),1); s.close()" 2>/dev/null; then
    break
  fi
  sleep 0.5
done

echo "[e2e] 6. Running agent-core for ~8 seconds (interval=1s)..."
(cd "$ROOT_DIR" && "$AGENT_BIN" --gateway-addr "https://127.0.0.1:9443" --tenant-id "$TENANT_ID" --host-id "$HOST_ID" --interval-secs 1 --buffer-path "$AGENT_DB" >"$LOG_DIR/agent.out.log" 2>"$LOG_DIR/agent.err.log") &
AGENT_PID=$!
sleep 8

echo "[e2e] 7. Verifying ClickHouse metrics_samples row count..."
CH_COUNT=0
for i in $(seq 1 15); do
  CH_COUNT=$(curl -fsSG "http://127.0.0.1:8123/" \
    --data-urlencode "user=default" \
    --data-urlencode "password=dev_ch_pw" \
    --data-urlencode "database=zenvora" \
    --data-urlencode "query=SELECT count() FROM metrics_samples WHERE tenant_id = '$TENANT_ID'" | tr -d '[:space:]')
  if [[ -n "$CH_COUNT" ]] && (( CH_COUNT > 0 )); then
    break
  fi
  sleep 1
done
echo "[e2e] ClickHouse metrics_samples count for tenant $TENANT_ID: $CH_COUNT"
(( CH_COUNT > 0 ))

echo "[e2e] 8. Verifying API auth isolation (401 on spoofed X-Tenant-ID without Bearer)..."
SPOOF_STATUS=$(curl -s -o /dev/null -w "%{http_code}" -H "X-Tenant-ID: $TENANT_ID" \
  "http://127.0.0.1:8000/api/v1/metrics/query?metric_name=system.cpu.utilization&window=15m")
echo "[e2e] Spoofed X-Tenant-ID without Bearer returned HTTP $SPOOF_STATUS"
[[ "$SPOOF_STATUS" == "401" ]]

echo "[e2e] 9. Verifying API /query with valid Bearer token..."
QUERY_JSON=$(curl -fsS -H "Authorization: Bearer $DEV_TOKEN" \
  "http://127.0.0.1:8000/api/v1/metrics/query?metric_name=system.cpu.utilization&window=15m")
"$PY_BIN" -c 'import json, sys; d=json.loads(sys.argv[1]); pts=d.get("points", []); print(f"[e2e] /query points={len(pts)}"); assert len(pts) > 0' "$QUERY_JSON"

echo "[e2e] 10. Verifying API /stream SSE..."
SSE_OUT=$(curl -fsSN --max-time 6 -H "Authorization: Bearer $DEV_TOKEN" \
  "http://127.0.0.1:8000/api/v1/metrics/stream?metric_name=system.cpu.utilization" || true)
echo "$SSE_OUT" | grep -q "event: sample"

cleanup
trap - EXIT

echo "[e2e] 11. Running agent footprint gate..."
bash "$ROOT_DIR/scripts/check-agent-footprint.sh"

echo "[e2e] 12. Building ui production bundle..."
bun --cwd "$ROOT_DIR/ui" run build:console

echo "[e2e] PASS: Full Phase 2 vertical slice and agent footprint gate verified."
