#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(git rev-parse --show-toplevel)"
SCIP_DIR="$REPO_ROOT/ai-workspace/scratch/scip"
SPANNERCG_PKG="@google-cloud/spannercg@0.1.19"

export PATH="$HOME/.local/bin:$(go env GOPATH)/bin:$PATH"

rm -rf "$SCIP_DIR"
mkdir -p "$SCIP_DIR"

SCIP_ARGS=()

add_scip() {
  local path="$1"
  if [[ -s "$path" ]]; then
    SCIP_ARGS+=("--scip" "$path")
  else
    echo "ERROR: SCIP artifact missing or empty: $path" >&2
    exit 1
  fi
}

echo "==> [1/4] Rust SCIP index (agent/)"
rust-analyzer scip "$REPO_ROOT/agent" --output "$SCIP_DIR/rust-agent.scip"
add_scip "$SCIP_DIR/rust-agent.scip"

echo "==> [2/4] Go SCIP indexes (gateway, mapper, collectors, storage, tests)"
for mod in gateway mapper collectors storage tests; do
  echo "  -> indexing $mod"
  (
    cd "$REPO_ROOT/$mod"
    scip-go index --module-root="$REPO_ROOT/$mod" --output="$SCIP_DIR/go-${mod}.scip"
  )
  add_scip "$SCIP_DIR/go-${mod}.scip"
done

echo "==> [3/4] TypeScript SCIP index (ui/)"
scip-typescript index --cwd "$REPO_ROOT/ui" --no-progress-bar --output "$SCIP_DIR/ts-ui.scip"
add_scip "$SCIP_DIR/ts-ui.scip"

echo "==> [4/4] Python SCIP indexes (api, connectors, ai)"
for pkg in api connectors ai; do
  echo "  -> indexing $pkg"
  scip-python index \
    --cwd "$REPO_ROOT/$pkg" \
    --project-name "zenvora-${pkg}" \
    --output "$SCIP_DIR/py-${pkg}.scip"
  add_scip "$SCIP_DIR/py-${pkg}.scip"
done

echo "==> Generated SCIP artifacts:"
ls -lh "$SCIP_DIR"

echo "==> Publishing to SpannerCG (--store-source)"
npx -y "$SPANNERCG_PKG" index --store-source "${SCIP_ARGS[@]}" "$REPO_ROOT"
