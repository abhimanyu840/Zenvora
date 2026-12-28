#!/usr/bin/env bash
set -euo pipefail

OUTPUT_DIR="${1:-dist/site-collector}"
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
COLLECTORS_DIR="${REPO_ROOT}/collectors"

if [[ "${OUTPUT_DIR}" = /* ]]; then
  OUT_PATH="${OUTPUT_DIR}"
else
  OUT_PATH="${REPO_ROOT}/${OUTPUT_DIR}"
fi

mkdir -p "${OUT_PATH}"
SUMS_FILE="${OUT_PATH}/SHA256SUMS"
: > "${SUMS_FILE}"

TARGETS=(
  "linux/amd64/"
  "linux/arm64/"
  "windows/amd64/.exe"
)

cd "${COLLECTORS_DIR}"
for entry in "${TARGETS[@]}"; do
  IFS="/" read -r GOOS GOARCH EXT <<< "${entry}"
  FILE_NAME="zenvora-site-collector-${GOOS}-${GOARCH}${EXT}"
  DEST_FILE="${OUT_PATH}/${FILE_NAME}"

  echo "[build-site-collector] building ${FILE_NAME}..."
  CGO_ENABLED=0 GOOS="${GOOS}" GOARCH="${GOARCH}" \
    go build -trimpath -ldflags "-s -w" -o "${DEST_FILE}" ./cmd/collectors

  if command -v sha256sum >/dev/null 2>&1; then
    HASH="$(sha256sum "${DEST_FILE}" | awk '{print $1}')"
  else
    HASH="$(shasum -a 256 "${DEST_FILE}" | awk '{print $1}')"
  fi
  echo "${HASH}  ${FILE_NAME}" >> "${SUMS_FILE}"
  echo "[build-site-collector] built ${FILE_NAME} (sha256=${HASH})"
done

echo "[build-site-collector] wrote ${SUMS_FILE}"
