#!/usr/bin/env bash
set -euo pipefail

DRY_RUN=false
BUILD_ZENVORA=false
OUTPUT_DIR="ai-workspace/scratch/airgap-bundle"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --dry-run)
      DRY_RUN=true
      shift
      ;;
    --build-zenvora)
      BUILD_ZENVORA=true
      shift
      ;;
    --output-dir)
      OUTPUT_DIR="$2"
      shift 2
      ;;
    *)
      echo "Unknown argument: $1" >&2
      exit 1
      ;;
  esac
done

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"
if [[ "${OUTPUT_DIR}" = /* ]]; then
  BUNDLE_DIR="${OUTPUT_DIR}"
else
  BUNDLE_DIR="${REPO_ROOT}/${OUTPUT_DIR}"
fi

echo "[airgap] Building offline bundle (dry_run=${DRY_RUN}) -> ${BUNDLE_DIR}"
rm -rf "${BUNDLE_DIR}"
mkdir -p "${BUNDLE_DIR}/images" "${BUNDLE_DIR}/charts" "${BUNDLE_DIR}/caches"

for f in manifest.yaml gguf-models.yaml install-airgap.sh backup-restore.md; do
  cp "${SCRIPT_DIR}/${f}" "${BUNDLE_DIR}/${f}"
done
chmod +x "${BUNDLE_DIR}/install-airgap.sh"

HELM_CHART_SRC="${REPO_ROOT}/deploy/helm/zenvora"
if [[ ! -f "${HELM_CHART_SRC}/Chart.yaml" ]]; then
  echo "Missing Helm chart at ${HELM_CHART_SRC}" >&2
  exit 1
fi

if [[ "${DRY_RUN}" == "false" ]] && command -v helm >/dev/null 2>&1; then
  helm package "${HELM_CHART_SRC}" -d "${BUNDLE_DIR}/charts"
else
  cp -r "${HELM_CHART_SRC}" "${BUNDLE_DIR}/charts/zenvora"
fi

PYTHON_BIN="python3"
if ! command -v "${PYTHON_BIN}" >/dev/null 2>&1; then
  PYTHON_BIN="python"
fi
"${PYTHON_BIN}" "${SCRIPT_DIR}/generate-sbom.py" --repo-root "${REPO_ROOT}" --output "${BUNDLE_DIR}/sbom.cdx.json"

if [[ "${DRY_RUN}" == "false" ]]; then
  INFRA_IMAGES=(
    "docker.io/apache/kafka:4.3.2|kafka-4.3.2.tar"
    "docker.io/clickhouse/clickhouse-server:26.8.55-alpine|clickhouse-server-26.8.55-alpine.tar"
    "docker.io/pgvector/pgvector:0.8.7-pg19-trixie|pgvector-0.8.7-pg19-trixie.tar"
    "docker.io/valkey/valkey:9.2.1-alpine|valkey-9.2.1-alpine.tar"
    "docker.io/chrislusf/seaweedfs:4.56|seaweedfs-4.56.tar"
  )
  ZENVORA_IMAGES=(
    "zenvora/gateway:0.1.0|zenvora-gateway-0.1.0.tar|gateway"
    "zenvora/storage-writer:0.1.0|zenvora-storage-writer-0.1.0.tar|storage"
    "zenvora/collectors:0.1.0|zenvora-collectors-0.1.0.tar|collectors"
    "zenvora/api:0.1.0|zenvora-api-0.1.0.tar|api"
    "zenvora/ui:0.1.0|zenvora-ui-0.1.0.tar|ui"
  )
  OCI_TOOL="podman"
  if ! command -v podman >/dev/null 2>&1; then
    OCI_TOOL="docker"
  fi
  for entry in "${INFRA_IMAGES[@]}"; do
    ref="${entry%%|*}"
    tar_name="${entry##*|}"
    "${OCI_TOOL}" pull "${ref}"
    "${OCI_TOOL}" save -o "${BUNDLE_DIR}/images/${tar_name}" "${ref}"
  done
  for entry in "${ZENVORA_IMAGES[@]}"; do
    IFS='|' read -r ref tar_name ctx_rel <<< "${entry}"
    ctx_dir="${REPO_ROOT}/${ctx_rel}"
    has_image=false
    if [[ "${OCI_TOOL}" == "podman" ]]; then
      if "${OCI_TOOL}" image exists "${ref}"; then
        has_image=true
      fi
    elif "${OCI_TOOL}" image inspect "${ref}" >/dev/null 2>&1; then
      has_image=true
    fi
    if [[ "${BUILD_ZENVORA}" == "true" || "${has_image}" == "false" ]]; then
      containerfile=""
      for candidate in "${ctx_dir}/Containerfile" "${ctx_dir}/Dockerfile"; do
        if [[ -f "${candidate}" ]]; then
          containerfile="${candidate}"
          break
        fi
      done
      if [[ -n "${containerfile}" ]]; then
        echo "[airgap] Building ${ref} from ${containerfile}..."
        "${OCI_TOOL}" build -t "${ref}" -f "${containerfile}" "${ctx_dir}"
      elif [[ "${has_image}" == "false" ]]; then
        echo "ERROR: Local OCI image ${ref} not found and no Dockerfile/Containerfile in ${ctx_dir}" >&2
        exit 1
      fi
    fi
    "${OCI_TOOL}" save -o "${BUNDLE_DIR}/images/${tar_name}" "${ref}"
  done

  mkdir -p "${BUNDLE_DIR}/caches/python-wheels"
  "${PYTHON_BIN}" -m pip download -r "${REPO_ROOT}/api/requirements.txt" -d "${BUNDLE_DIR}/caches/python-wheels"
  cargo vendor --manifest-path "${REPO_ROOT}/agent/Cargo.toml" "${BUNDLE_DIR}/caches/cargo-vendor"
else
  echo "[airgap] --dry-run active: validating 10-image manifest entries; skipping OCI image save, pip download, and cargo vendor"
  EXPECTED_TARS=(
    "kafka-4.3.2.tar"
    "clickhouse-server-26.8.55-alpine.tar"
    "pgvector-0.8.7-pg19-trixie.tar"
    "valkey-9.2.1-alpine.tar"
    "seaweedfs-4.56.tar"
    "zenvora-gateway-0.1.0.tar"
    "zenvora-storage-writer-0.1.0.tar"
    "zenvora-collectors-0.1.0.tar"
    "zenvora-api-0.1.0.tar"
    "zenvora-ui-0.1.0.tar"
  )
  for tar_name in "${EXPECTED_TARS[@]}"; do
    if ! grep -q "images/${tar_name}" "${BUNDLE_DIR}/manifest.yaml"; then
      echo "ERROR: manifest.yaml missing expected tarball images/${tar_name}" >&2
      exit 1
    fi
  done
fi

(
  cd "${BUNDLE_DIR}"
  find . -type f ! -name 'checksums.sha256' | sed 's|^\./||' | sort | xargs sha256sum > checksums.sha256
)

echo "[airgap] Bundle ready: $(wc -l < "${BUNDLE_DIR}/checksums.sha256") artifacts checksummed in ${BUNDLE_DIR}/checksums.sha256"
