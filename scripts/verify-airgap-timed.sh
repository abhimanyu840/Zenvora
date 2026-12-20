#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BUNDLE_DIR="${ROOT_DIR}/ai-workspace/scratch/airgap-bundle"
PROFILE="lite"
NAMESPACE="zenvora"
RELEASE_NAME="zenvora"
REGISTRY=""
TIMEOUT="25m"
REPORT_FILE="${ROOT_DIR}/ai-workspace/scratch/airgap-install-timed.log"
MAX_SECONDS=1800

while [[ $# -gt 0 ]]; do
  case "$1" in
    --bundle-dir)
      BUNDLE_DIR="$2"
      shift 2
      ;;
    --profile)
      PROFILE="$2"
      shift 2
      ;;
    --namespace)
      NAMESPACE="$2"
      shift 2
      ;;
    --release)
      RELEASE_NAME="$2"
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
    --report)
      REPORT_FILE="$2"
      shift 2
      ;;
    *)
      echo "Unknown argument: $1" >&2
      exit 1
      ;;
  esac
done

mkdir -p "$(dirname "${REPORT_FILE}")"

START_TS=$(date +%s)
START_ISO=$(date -u +"%Y-%m-%dT%H:%M:%SZ")

{
  echo "=== Zenvora Timed Air-Gap Install ==="
  echo "Started:   ${START_ISO}"
  echo "Bundle:    ${BUNDLE_DIR}"
  echo "Profile:   ${PROFILE}"
  echo "Namespace: ${NAMESPACE}"
  echo "Release:   ${RELEASE_NAME}"
  echo "Budget:    < ${MAX_SECONDS}s (30 minutes)"
} | tee "${REPORT_FILE}"

INSTALL_ARGS=(
  --namespace "${NAMESPACE}"
  --release "${RELEASE_NAME}"
  --profile "${PROFILE}"
  --timeout "${TIMEOUT}"
)
if [[ -n "${REGISTRY}" ]]; then
  INSTALL_ARGS+=(--registry "${REGISTRY}")
fi

bash "${BUNDLE_DIR}/install-airgap.sh" "${INSTALL_ARGS[@]}" 2>&1 | tee -a "${REPORT_FILE}"

echo "[airgap-timed] Running pod readiness & smoke probes..." | tee -a "${REPORT_FILE}"
bash "${ROOT_DIR}/scripts/verify-helm-smoke.sh" \
  --mode probe \
  --namespace "${NAMESPACE}" \
  --release "${RELEASE_NAME}" \
  --timeout "${TIMEOUT}" 2>&1 | tee -a "${REPORT_FILE}"

END_TS=$(date +%s)
END_ISO=$(date -u +"%Y-%m-%dT%H:%M:%SZ")
ELAPSED=$((END_TS - START_TS))

{
  echo "Finished:  ${END_ISO}"
  echo "Elapsed:   ${ELAPSED}s (limit: ${MAX_SECONDS}s)"
} | tee -a "${REPORT_FILE}"

if (( ELAPSED >= MAX_SECONDS )); then
  echo "ERROR: Air-gap install exceeded 30-minute SLA (${ELAPSED}s >= ${MAX_SECONDS}s)" | tee -a "${REPORT_FILE}" >&2
  exit 1
fi

echo "PASS: Air-gap install & smoke completed in ${ELAPSED}s (< ${MAX_SECONDS}s)." | tee -a "${REPORT_FILE}"
