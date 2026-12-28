#!/usr/bin/env bash
set -euo pipefail

MAX_BINARY_BYTES=7340032  # 7 MiB
MAX_RSS_BYTES=10485760    # 10 MiB

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

echo "[footprint] Building release binary..."
cargo build --release --manifest-path "$ROOT_DIR/agent/Cargo.toml"

BIN_PATH="$ROOT_DIR/agent/target/release/agent-core"
if [[ ! -f "$BIN_PATH" && -f "$ROOT_DIR/agent/target/release/agent-core.exe" ]]; then
  BIN_PATH="$ROOT_DIR/agent/target/release/agent-core.exe"
fi
if [[ ! -f "$BIN_PATH" ]]; then
  echo "[footprint] ERROR: Release binary not found at $BIN_PATH" >&2
  exit 1
fi

BINARY_BYTES=$(wc -c < "$BIN_PATH" | tr -d ' ')
echo "[footprint] Release binary: $BINARY_BYTES bytes / limit $MAX_BINARY_BYTES bytes (7.00 MiB)"

SCRATCH_DIR="$ROOT_DIR/ai-workspace/scratch"
mkdir -p "$SCRATCH_DIR"
TEMP_DB="$SCRATCH_DIR/agent-footprint-$$.db"

PID=""
cleanup() {
  if [[ -n "$PID" ]] && kill -0 "$PID" 2>/dev/null; then
    kill -9 "$PID" 2>/dev/null || true
    wait "$PID" 2>/dev/null || true
  fi
  rm -f "${TEMP_DB}"*
}
trap cleanup EXIT

"$BIN_PATH" --interval-secs 60 --buffer-path "$TEMP_DB" --gateway-addr "https://127.0.0.1:19443" >/dev/null 2>&1 &
PID=$!
sleep 5

RSS_BYTES=0
if [[ -r "/proc/$PID/status" ]]; then
  RSS_KB=$(awk '/^VmRSS:/ {print $2}' "/proc/$PID/status")
  RSS_BYTES=$(( ${RSS_KB:-0} * 1024 ))
else
  RSS_KB=$(ps -o rss= -p "$PID" | tr -d ' ')
  RSS_BYTES=$(( ${RSS_KB:-0} * 1024 ))
fi

echo "[footprint] Idle RSS: $RSS_BYTES bytes / limit $MAX_RSS_BYTES bytes (10.00 MiB)"

FAILED=0
if (( BINARY_BYTES > MAX_BINARY_BYTES )); then
  echo "[footprint] FAIL: Release binary ($BINARY_BYTES bytes) exceeds 7 MiB ($MAX_BINARY_BYTES bytes)" >&2
  FAILED=1
fi
if (( RSS_BYTES > MAX_RSS_BYTES )); then
  echo "[footprint] FAIL: Idle RSS ($RSS_BYTES bytes) exceeds 10 MiB ($MAX_RSS_BYTES bytes)" >&2
  FAILED=1
fi
if (( FAILED != 0 )); then
  exit 1
fi

echo "[footprint] PASS: Binary ($BINARY_BYTES B <= $MAX_BINARY_BYTES B) and Idle RSS ($RSS_BYTES B <= $MAX_RSS_BYTES B)"
