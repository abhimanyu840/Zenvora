#!/usr/bin/env bash
set -euo pipefail

# Multi-distro container smoke test for Zenvora agent Linux packages (.deb, .rpm, .tar.gz).
# Verifies package installation, static musl linkage via ldd, systemd unit presence,
# and `zenvora-agent --health-check` exit code 0.

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DIST_DIR="${1:-$ROOT_DIR/dist}"

if [[ -n "${CTR:-}" ]]; then
  CTR="$CTR"
elif command -v podman >/dev/null 2>&1; then
  CTR="podman"
elif command -v docker >/dev/null 2>&1; then
  CTR="docker"
else
  echo "[pkg-verify] ERROR: neither podman nor docker found in PATH" >&2
  exit 1
fi

DEB_FILE=$(find "$DIST_DIR" -maxdepth 2 -name "*.deb" | head -n 1 || true)
RPM_FILE=$(find "$DIST_DIR" -maxdepth 2 -name "*.rpm" | head -n 1 || true)
TAR_FILE=$(find "$DIST_DIR" -maxdepth 2 -name "*.tar.gz" | head -n 1 || true)

if [[ -z "$DEB_FILE" || -z "$RPM_FILE" || -z "$TAR_FILE" ]]; then
  echo "[pkg-verify] ERROR: expected .deb, .rpm, and .tar.gz in $DIST_DIR" >&2
  echo "  DEB=$DEB_FILE" >&2
  echo "  RPM=$RPM_FILE" >&2
  echo "  TAR=$TAR_FILE" >&2
  exit 1
fi

check_static_and_health='
  LDD_OUT=$(ldd "$1" 2>&1 || true)
  echo "$LDD_OUT"
  if ! echo "$LDD_OUT" | grep -qiE "not a dynamic executable|statically linked"; then
    echo "ERROR: expected static musl binary, got: $LDD_OUT" >&2
    exit 1
  fi
  "$1" --health-check
'

echo "[pkg-verify] 1/3 Verifying .deb in debian:bookworm-slim ($DEB_FILE)..."
"$CTR" run --rm -v "$(realpath "$DEB_FILE"):/tmp/agent.deb:ro" debian:bookworm-slim bash -euo pipefail -c "
  dpkg -i /tmp/agent.deb
  test -f /lib/systemd/system/zenvora-agent.service
  bash -c '$check_static_and_health' _ /usr/bin/zenvora-agent
"

echo "[pkg-verify] 2/3 Verifying .rpm in rockylinux:9 ($RPM_FILE)..."
"$CTR" run --rm -v "$(realpath "$RPM_FILE"):/tmp/agent.rpm:ro" rockylinux:9 bash -euo pipefail -c "
  rpm -i /tmp/agent.rpm
  test -f /usr/lib/systemd/system/zenvora-agent.service
  bash -c '$check_static_and_health' _ /usr/bin/zenvora-agent
"

echo "[pkg-verify] 3/3 Verifying .tar.gz in alpine:3.20 ($TAR_FILE)..."
"$CTR" run --rm -v "$(realpath "$TAR_FILE"):/tmp/agent.tar.gz:ro" alpine:3.20 sh -eu -c '
  mkdir -p /tmp/unpack
  tar -xzf /tmp/agent.tar.gz -C /tmp/unpack
  BIN=$(find /tmp/unpack -type f -name "zenvora-agent" -o -type f -name "agent-core" | head -n 1)
  test -n "$BIN"
  chmod +x "$BIN"
  LDD_OUT=$(ldd "$BIN" 2>&1 || true)
  echo "$LDD_OUT"
  # Alpine ldd wraps ld-musl --list: static-PIE musl binaries print either only
  # "/lib/ld-musl-<arch>.so.1 (0x...)" (x86_64) or "Not a valid dynamic program" (aarch64),
  # never "=> <lib>" entries.
  if echo "$LDD_OUT" | grep -qiE "=>|Error loading shared library|not found"; then
    echo "ERROR: expected static musl binary, got dynamic deps: $LDD_OUT" >&2
    exit 1
  fi
  if ! echo "$LDD_OUT" | grep -qiE "not a dynamic executable|statically linked|Not a valid dynamic program|/lib/ld-musl-"; then
    echo "ERROR: expected static musl binary, got: $LDD_OUT" >&2
    exit 1
  fi
  "$BIN" --health-check
'

echo "[pkg-verify] PASS: all Linux packages (.deb, .rpm, .tar.gz) verified"
