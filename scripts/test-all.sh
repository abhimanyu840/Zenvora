#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

echo "=== [1/4] Rust Agent (cargo test) ==="
(cd agent && cargo test --workspace)

echo "=== [2/4] Go Modules (go test -race) ==="
(cd proto/gen/go && go test -race ./...)
(cd mapper && go test -race ./...)
(cd storage && go test -short -race ./...)
(cd gateway && go test -race ./...)
(cd collectors && go test -race ./...)
(cd tests && go test -short -race ./...)

echo "=== [3/4] Python (pytest) ==="
PY_BIN="python3"
if [[ -x "api/.venv/bin/python" ]]; then
  PY_BIN="api/.venv/bin/python"
fi
PYTHONPATH=".:api" "$PY_BIN" -m pytest api/tests connectors/tests ai/tests scripts/tests -q

echo "=== [4/4] Frontend UI (vitest via bun + turbo) ==="
bun --cwd ui run test

echo "ALL TESTS PASSED."
