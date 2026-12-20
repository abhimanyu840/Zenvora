#!/usr/bin/env bash
set -euo pipefail

API_BASE="${1:-http://127.0.0.1:8000}"
GATEWAY_HTTP="${2:-http://127.0.0.1:4318}"
BEARER_TOKEN="${ZENVORA_API_TOKEN:-${3:-}}"

if [[ -z "$BEARER_TOKEN" ]]; then
  echo "ERROR: ZENVORA_API_TOKEN is required (env or 3rd arg)." >&2
  exit 1
fi

PY_BIN="python3"
if command -v python3 >/dev/null 2>&1; then PY_BIN="python3"; elif command -v python >/dev/null 2>&1; then PY_BIN="python"; fi

echo "[1/4] Seeding built-in vendor Mapping Profiles..."
SEED_RESP=$(curl -fsS -X POST "$API_BASE/api/v1/telemetry/profiles/seed-presets" \
  -H "Authorization: Bearer $BEARER_TOKEN" -H "Content-Type: application/json")
PROFILE_ID=$("$PY_BIN" -c 'import json,sys; d=json.loads(sys.argv[1]); print(next(p["id"] for p in d["profiles"] if p["name"]=="hitachi-ops-center-analyzer"))' "$SEED_RESP")
echo "  Seeded; hitachi-ops-center-analyzer profile_id=$PROFILE_ID"

echo "[2/4] Registering json_ingest_endpoint slug 'hitachi-ops-push'..."
curl -fsS -X POST "$API_BASE/api/v1/telemetry/json-endpoints" \
  -H "Authorization: Bearer $BEARER_TOKEN" -H "Content-Type: application/json" \
  -d "{\"slug\":\"hitachi-ops-push\",\"profile_id\":\"$PROFILE_ID\",\"enabled\":true}" >/dev/null

NOW_ISO=$(date -u +"%Y-%m-%dT%H:%M:%SZ")

echo "[3/4] Pushing generic flattened JSON and profile-mapped Hitachi Ops Center JSON..."
R1=$(curl -fsS -X POST "$GATEWAY_HTTP/api/v1/ingest/json" \
  -H "Authorization: Bearer $BEARER_TOKEN" -H "Content-Type: application/json" \
  -d "{\"source\":\"custom-app\",\"host_id\":\"e2e-app-01\",\"timestamp\":\"$NOW_ISO\",\"metrics\":{\"queue_depth\":42,\"latency_ms\":1.75},\"labels\":{\"env\":\"e2e\"}}")
echo "  Generic push: $R1"

R2=$(curl -fsS -X POST "$GATEWAY_HTTP/api/v1/ingest/json/hitachi-ops-push" \
  -H "Authorization: Bearer $BEARER_TOKEN" -H "Content-Type: application/json" \
  -d "{\"data\":[{\"storageSerial\":\"VSP360-E2E-01\",\"resourceId\":\"vol-001\",\"timestamp\":\"$NOW_ISO\",\"iops\":4850.5,\"response_time_ms\":1.15}]}")
echo "  Profile-mapped push: $R2"

echo "[4/4] Waiting 2s and verifying via /api/v1/query..."
sleep 2
Q=$(curl -fsS -H "Authorization: Bearer $BEARER_TOKEN" "$API_BASE/api/v1/query?query=storage.hitachi.iops")
echo "  PromQL response: $Q"
echo "v2.2 E2E verification complete."
