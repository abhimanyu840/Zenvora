#!/usr/bin/env bash
set -euo pipefail

# Stages Zenvora Linux agent distribution artifacts for Caddy (/api/v1/agent-dist/*)
# and generates checksums.sha256 using plain basenames so `sha256sum -c` works anywhere.

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT_DIR="${REPO_ROOT}/ai-workspace/agent-dist"
CA_CERT=""
BIN_AMD64=""
BIN_ARM64=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --out-dir) OUT_DIR="${2:-}"; shift 2 ;;
    --ca-cert) CA_CERT="${2:-}"; shift 2 ;;
    --bin-amd64) BIN_AMD64="${2:-}"; shift 2 ;;
    --bin-arm64) BIN_ARM64="${2:-}"; shift 2 ;;
    -h|--help)
      cat <<'EOF'
Usage: scripts/stage-agent-dist.sh [--out-dir <dir>] [--ca-cert <path>] [--bin-amd64 <path>] [--bin-arm64 <path>]
EOF
      exit 0
      ;;
    *) echo "Unknown option: $1" >&2; exit 2 ;;
  esac
done

mkdir -p "$OUT_DIR"
install -m 0644 "${REPO_ROOT}/deploy/agent/install.sh" "${OUT_DIR}/install.sh"

if [[ -n "$CA_CERT" ]]; then
  [[ -f "$CA_CERT" ]] || { echo "ERROR: --ca-cert not found: $CA_CERT" >&2; exit 1; }
  install -m 0644 "$CA_CERT" "${OUT_DIR}/ca.crt"
fi

if [[ -n "$BIN_AMD64" ]]; then
  [[ -f "$BIN_AMD64" ]] || { echo "ERROR: --bin-amd64 not found: $BIN_AMD64" >&2; exit 1; }
  install -m 0755 "$BIN_AMD64" "${OUT_DIR}/agent-core-linux-amd64"
fi

if [[ -n "$BIN_ARM64" ]]; then
  [[ -f "$BIN_ARM64" ]] || { echo "ERROR: --bin-arm64 not found: $BIN_ARM64" >&2; exit 1; }
  install -m 0755 "$BIN_ARM64" "${OUT_DIR}/agent-core-linux-arm64"
fi

(
  cd "$OUT_DIR"
  FILES=(install.sh)
  [[ -f agent-core-linux-amd64 ]] && FILES+=(agent-core-linux-amd64)
  [[ -f agent-core-linux-arm64 ]] && FILES+=(agent-core-linux-arm64)
  sha256sum "${FILES[@]}" > checksums.sha256
)

echo "Staged agent dist artifacts in ${OUT_DIR}"
