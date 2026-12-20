#!/usr/bin/env bash
set -euo pipefail

SKIP_FOOTPRINT=0
RUN_SOAK_IF_UP=1
for arg in "$@"; do
  case "$arg" in
    --skip-footprint) SKIP_FOOTPRINT=1 ;;
    --no-soak) RUN_SOAK_IF_UP=0 ;;
  esac
done

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

echo "=== Phase 6 Delivery Verification ==="

if (( SKIP_FOOTPRINT == 0 )); then
  echo "[1/5] Running agent footprint gate..."
  bash "$ROOT_DIR/scripts/check-agent-footprint.sh"
else
  echo "[1/5] Skipping agent footprint gate (--skip-footprint)"
fi

echo "[2/5] Running PromQL pytest suite..."
PY_BIN="python3"
if [[ -x "$ROOT_DIR/api/.venv/bin/python" ]]; then
  PY_BIN="$ROOT_DIR/api/.venv/bin/python"
fi
PYTHONPATH="$ROOT_DIR:$ROOT_DIR/api" "$PY_BIN" -m pytest api/tests/test_promql.py -q

echo "[3/5] Running Helm lint & template (standard, lite, openshift)..."
CHART_DIR="$ROOT_DIR/deploy/helm/zenvora"
if command -v helm >/dev/null 2>&1; then
  helm lint "$CHART_DIR"
  helm lint "$CHART_DIR" -f "$CHART_DIR/values-lite.yaml"
  helm lint "$CHART_DIR" -f "$CHART_DIR/values-openshift.yaml"
  helm template zenvora "$CHART_DIR" >/dev/null
  helm template zenvora "$CHART_DIR" -f "$CHART_DIR/values-lite.yaml" >/dev/null
  helm template zenvora "$CHART_DIR" -f "$CHART_DIR/values-openshift.yaml" >/dev/null
else
  podman run --rm --entrypoint sh -v "${CHART_DIR}:/chart:ro,Z" docker.io/alpine/helm:latest -c \
    "set -e; helm lint /chart; helm lint /chart -f /chart/values-lite.yaml; helm lint /chart -f /chart/values-openshift.yaml; helm template zenvora /chart >/dev/null; helm template zenvora /chart -f /chart/values-lite.yaml >/dev/null; helm template zenvora /chart -f /chart/values-openshift.yaml >/dev/null"
fi

echo "[4/5] Running air-gap bundle dry-run and load harness tests..."
bash "$ROOT_DIR/deploy/airgap/build-bundle.sh" --dry-run
(cd "$ROOT_DIR/tests" && go vet ./load/... && go test -race -v ./load/...)

echo "[5/5] Checking for live Compose gateway (127.0.0.1:9443) for short soak burst..."
if (( RUN_SOAK_IF_UP == 1 )) && "$PY_BIN" -c "import socket; s=socket.create_connection(('127.0.0.1',9443),1); s.close()" 2>/dev/null && [[ -f "$ROOT_DIR/deploy/certs/ca.crt" ]]; then
  echo "[5/5] Gateway is up; running 10s soak burst (--duration 10s --target-rps 5000)..."
  (cd "$ROOT_DIR/tests" && go run ./load --duration 10s --target-rps 5000 --workers 10 --samples-per-batch 100 --ca-cert ../deploy/certs/ca.crt --ca-key ../deploy/certs/ca.key)
else
  echo "[5/5] Gateway 127.0.0.1:9443 not listening (or certs absent); skipping live soak burst."
fi

echo "=== Phase 6 Delivery Verification PASSED ==="
