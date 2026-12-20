#!/usr/bin/env bash
set -euo pipefail

BUNDLE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
NAMESPACE="zenvora"
RELEASE_NAME="zenvora"
PROFILE="standard"
REGISTRY=""
TIMEOUT="25m"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --namespace)
      NAMESPACE="$2"
      shift 2
      ;;
    --release)
      RELEASE_NAME="$2"
      shift 2
      ;;
    --profile)
      PROFILE="$2"
      shift 2
      ;;
    --registry)
      REGISTRY="$2"
      shift 2
      ;;
    --timeout)
      TIMEOUT="$2"
      shift 2
      ;;
    *)
      echo "Unknown argument: $1" >&2
      exit 1
      ;;
  esac
done

echo "[install-airgap] Step 1/3: Verifying SHA-256 checksums..."
(
  cd "${BUNDLE_DIR}"
  sha256sum -c checksums.sha256
)

echo "[install-airgap] Step 2/3: Loading OCI image tarballs..."
OCI_TOOL=""
if command -v podman >/dev/null 2>&1; then
  OCI_TOOL="podman"
elif command -v docker >/dev/null 2>&1; then
  OCI_TOOL="docker"
fi

if ls "${BUNDLE_DIR}/images/"*.tar >/dev/null 2>&1; then
  for tar_file in "${BUNDLE_DIR}/images/"*.tar; do
    if [[ -n "${OCI_TOOL}" ]]; then
      loaded=$("${OCI_TOOL}" load -i "${tar_file}")
      echo "${loaded}"
      if [[ -n "${REGISTRY}" ]]; then
        src_ref=$(echo "${loaded}" | awk '/Loaded image:/ {print $3}' | tail -n1)
        if [[ -n "${src_ref}" ]]; then
          stripped="${src_ref#docker.io/}"
          dst_ref="${REGISTRY}/${stripped}"
          "${OCI_TOOL}" tag "${src_ref}" "${dst_ref}"
          "${OCI_TOOL}" push "${dst_ref}"
        fi
      fi
    elif command -v ctr >/dev/null 2>&1; then
      ctr -n k8s.io images import "${tar_file}"
    else
      echo "No OCI loader (podman, docker, or ctr) found" >&2
      exit 1
    fi
  done
else
  echo "[install-airgap] No .tar files in images/ (dry-run bundle or pre-loaded registry)"
fi

echo "[install-airgap] Step 3/3: Installing Helm chart (profile=${PROFILE}, timeout=${TIMEOUT})..."
CHART_REF=$(ls "${BUNDLE_DIR}/charts/zenvora-"*.tgz 2>/dev/null | head -n1 || true)
if [[ -z "${CHART_REF}" ]]; then
  CHART_REF="${BUNDLE_DIR}/charts/zenvora"
fi

HELM_ARGS=(
  upgrade --install "${RELEASE_NAME}" "${CHART_REF}"
  --namespace "${NAMESPACE}"
  --create-namespace
  --wait
  --timeout "${TIMEOUT}"
)

case "${PROFILE}" in
  standard)
    ;;
  lite)
    HELM_ARGS+=(-f "${BUNDLE_DIR}/charts/zenvora/values-lite.yaml")
    ;;
  openshift)
    HELM_ARGS+=(-f "${BUNDLE_DIR}/charts/zenvora/values-openshift.yaml")
    ;;
  *)
    echo "Unsupported profile: ${PROFILE} (expected standard|lite|openshift)" >&2
    exit 1
    ;;
esac

if [[ -n "${REGISTRY}" ]]; then
  HELM_ARGS+=(--set "global.imageRegistry=${REGISTRY}")
fi

helm "${HELM_ARGS[@]}"
echo "[install-airgap] Disconnected installation completed successfully."
