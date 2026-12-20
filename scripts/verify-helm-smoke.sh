#!/usr/bin/env bash
set -euo pipefail

MODE="lint"
PROFILE="lite"
NAMESPACE="zenvora"
RELEASE_NAME="zenvora"
TIMEOUT="15m"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --mode)
      MODE="$2"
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

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CHART_DIR="${ROOT_DIR}/deploy/helm/zenvora"

run_helm_lint_and_template() {
  echo "[helm-smoke] Running Helm lint & template (standard, lite, openshift)..."
  if command -v helm >/dev/null 2>&1; then
    helm lint "${CHART_DIR}"
    helm lint "${CHART_DIR}" -f "${CHART_DIR}/values-lite.yaml"
    helm lint "${CHART_DIR}" -f "${CHART_DIR}/values-openshift.yaml"
    local std_out
    std_out="$(helm template "${RELEASE_NAME}" "${CHART_DIR}")"
    if ! grep -q "app.kubernetes.io/profile:" <<<"${std_out}"; then
      echo "ERROR: rendered standard manifests missing app.kubernetes.io/profile: selector" >&2
      exit 1
    fi
    helm template "${RELEASE_NAME}" "${CHART_DIR}" -f "${CHART_DIR}/values-lite.yaml" >/dev/null
    helm template "${RELEASE_NAME}" "${CHART_DIR}" -f "${CHART_DIR}/values-openshift.yaml" >/dev/null
  else
    local oci_tool="podman"
    if ! command -v podman >/dev/null 2>&1; then
      oci_tool="docker"
    fi
    "${oci_tool}" run --rm --entrypoint sh -v "${CHART_DIR}:/chart:ro,Z" docker.io/alpine/helm:latest -c \
      "set -e; helm lint /chart; helm lint /chart -f /chart/values-lite.yaml; helm lint /chart -f /chart/values-openshift.yaml; std_out=\$(helm template ${RELEASE_NAME} /chart); echo \"\$std_out\" | grep -q 'app.kubernetes.io/profile:' || { echo 'ERROR: rendered standard manifests missing app.kubernetes.io/profile: selector' >&2; exit 1; }; helm template ${RELEASE_NAME} /chart -f /chart/values-lite.yaml >/dev/null; helm template ${RELEASE_NAME} /chart -f /chart/values-openshift.yaml >/dev/null"
  fi
  echo "[helm-smoke] Helm lint & template passed for standard, lite, and openshift."
}

run_cluster_smoke_probes() {
  local api_svc="${RELEASE_NAME}-api"
  local pf_pids=()
  local gw_svcs=()
  local p

  cleanup_port_forwards() {
    local pid
    for pid in "${pf_pids[@]}"; do
      [[ -n "${pid}" ]] && kill "${pid}" >/dev/null 2>&1 || true
    done
  }
  trap cleanup_port_forwards EXIT

  echo "[helm-smoke] Waiting for pods in namespace=${NAMESPACE} (timeout=${TIMEOUT})..."
  kubectl wait --for=condition=Ready pod \
    -l "app.kubernetes.io/instance=${RELEASE_NAME}" \
    -n "${NAMESPACE}" \
    --timeout="${TIMEOUT}"

  for p in agent otlp promwrite json live; do
    if kubectl get svc "${RELEASE_NAME}-gateway-${p}" -n "${NAMESPACE}" >/dev/null 2>&1; then
      gw_svcs+=("${RELEASE_NAME}-gateway-${p}")
    fi
  done
  if [[ ${#gw_svcs[@]} -eq 0 ]]; then
    gw_svcs+=("${RELEASE_NAME}-gateway")
  fi

  echo "[helm-smoke] Port-forwarding ${api_svc}:8000..."
  kubectl port-forward -n "${NAMESPACE}" "svc/${api_svc}" 18000:8000 >/dev/null 2>&1 &
  pf_pids+=($!)

  local local_port=18081
  local gw_ports=()
  local svc
  for svc in "${gw_svcs[@]}"; do
    echo "[helm-smoke] Port-forwarding ${svc}:8081 -> 127.0.0.1:${local_port}..."
    kubectl port-forward -n "${NAMESPACE}" "svc/${svc}" "${local_port}:8081" >/dev/null 2>&1 &
    pf_pids+=($!)
    gw_ports+=("${local_port}")
    local_port=$((local_port + 1))
  done
  sleep 3

  echo "[helm-smoke] Probing API /healthz, /readyz, /metrics..."
  curl -fsS http://127.0.0.1:18000/healthz
  echo ""
  curl -fsS http://127.0.0.1:18000/readyz
  echo ""
  curl -fsS http://127.0.0.1:18000/metrics | head -n 5

  local idx
  for idx in "${!gw_svcs[@]}"; do
    svc="${gw_svcs[${idx}]}"
    local_port="${gw_ports[${idx}]}"
    echo "[helm-smoke] Probing Gateway ${svc} (:${local_port}) /healthz, /readyz, /metrics..."
    curl -fsS "http://127.0.0.1:${local_port}/healthz"
    echo ""
    curl -fsS "http://127.0.0.1:${local_port}/readyz"
    echo ""
    curl -fsS "http://127.0.0.1:${local_port}/metrics" | head -n 5
  done

  echo "[helm-smoke] Cluster smoke probes PASSED."
}

case "${MODE}" in
  lint)
    run_helm_lint_and_template
    ;;
  probe)
    run_cluster_smoke_probes
    ;;
  cluster)
    run_helm_lint_and_template

    if [[ "${PROFILE}" == "standard" || "${PROFILE}" == "openshift" ]]; then
      if ! kubectl get crd kafkas.kafka.strimzi.io >/dev/null 2>&1; then
        echo "ERROR: Strimzi CRD kafkas.kafka.strimzi.io not found. Install Strimzi Operator first or use --profile lite." >&2
        exit 1
      fi
    fi

    HELM_ARGS=(
      upgrade --install "${RELEASE_NAME}" "${CHART_DIR}"
      --namespace "${NAMESPACE}"
      --create-namespace
      --wait
      --timeout "${TIMEOUT}"
    )
    case "${PROFILE}" in
      standard)
        ;;
      lite)
        HELM_ARGS+=(-f "${CHART_DIR}/values-lite.yaml")
        ;;
      openshift)
        HELM_ARGS+=(-f "${CHART_DIR}/values-openshift.yaml")
        ;;
      *)
        echo "Unsupported profile: ${PROFILE} (expected standard|lite|openshift)" >&2
        exit 1
        ;;
    esac

    echo "[helm-smoke] Installing Helm release=${RELEASE_NAME} profile=${PROFILE} namespace=${NAMESPACE}..."
    helm "${HELM_ARGS[@]}"
    run_cluster_smoke_probes
    ;;
  *)
    echo "Unsupported mode: ${MODE} (expected lint|cluster|probe)" >&2
    exit 1
    ;;
esac
