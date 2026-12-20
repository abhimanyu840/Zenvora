#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../../.." && pwd)"
COLLECTION="$REPO_ROOT/tests/api/postman/zenvora.postman_collection.json"
ENV_FILE="${NEWMAN_ENV:-$REPO_ROOT/tests/api/postman/env.ci.postman_environment.json}"
REPORTS_DIR="$SCRIPT_DIR/reports"
SEED_JSON="${SEED_JSON:-$REPO_ROOT/ai-workspace/e2e-seed/seed_output.json}"
MIN_REQUESTS="${MIN_REQUESTS:-50}"

mkdir -p "$REPORTS_DIR"

if [[ -f "$SEED_JSON" ]]; then
  eval "$(python3 -c "
import json
d = json.load(open('$SEED_JSON'))
tA = d['tokens']['tenantA']
tB = d['tokens']['tenantB']
print(f'export ADMIN_TOKEN=\"{tA[\"admin\"]}\"')
print(f'export OPERATOR_TOKEN=\"{tA[\"operator\"]}\"')
print(f'export AUDITOR_TOKEN=\"{tA[\"auditor\"]}\"')
print(f'export VIEWER_TOKEN=\"{tA[\"viewer\"]}\"')
print(f'export TENANT_A_TOKEN=\"{tA[\"admin\"]}\"')
print(f'export TENANT_B_TOKEN=\"{tB[\"admin\"]}\"')
print(f'export TENANT_B_OP_TOKEN=\"{tB[\"operator\"]}\"')
")"
fi

REPORTERS="cli,junit,json"
EXTRA_ARGS=()
if npx --no-install newman-reporter-htmlextra --version >/dev/null 2>&1 || node -e "require('newman-reporter-htmlextra')" >/dev/null 2>&1; then
  REPORTERS="cli,junit,json,htmlextra"
  EXTRA_ARGS+=(--reporter-htmlextra-export "$REPORTS_DIR/newman.html")
fi

echo "[newman] Running full collection against $ENV_FILE..."
npx --yes newman run "$COLLECTION" \
  -e "$ENV_FILE" \
  --env-var "base_url=${BASE_URL:-http://127.0.0.1:8000}" \
  --env-var "gateway_http_url=${GATEWAY_HTTP_URL:-http://127.0.0.1:4318}" \
  --env-var "admin_token=${ADMIN_TOKEN:-}" \
  --env-var "operator_token=${OPERATOR_TOKEN:-}" \
  --env-var "auditor_token=${AUDITOR_TOKEN:-}" \
  --env-var "viewer_token=${VIEWER_TOKEN:-}" \
  --env-var "tenantA_token=${TENANT_A_TOKEN:-}" \
  --env-var "tenantB_token=${TENANT_B_TOKEN:-}" \
  --env-var "tenantB_operator_token=${TENANT_B_OP_TOKEN:-}" \
  --reporters "$REPORTERS" \
  --reporter-junit-export "$REPORTS_DIR/newman.xml" \
  --reporter-json-export "$REPORTS_DIR/newman.json" \
  "${EXTRA_ARGS[@]}"

echo "[newman] Checking minimum executed request count (>= $MIN_REQUESTS)..."
python3 -c "
import json, sys
r = json.load(open('$REPORTS_DIR/newman.json'))
stats = r['run']['stats']['requests']
total = stats.get('total', 0)
failed = stats.get('failed', 0)
assertions = r['run']['stats']['assertions']
print(f'Executed requests={total}, failed_requests={failed}, assertions={assertions.get(\"total\",0)}, failed_assertions={assertions.get(\"failed\",0)}')
if total < $MIN_REQUESTS:
    print(f'ERROR: executed requests ({total}) below minimum ($MIN_REQUESTS)', file=sys.stderr)
    sys.exit(1)
if assertions.get('failed', 0) > 0:
    sys.exit(1)
"
