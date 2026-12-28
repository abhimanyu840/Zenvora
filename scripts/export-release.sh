#!/usr/bin/env bash
set -euo pipefail

# Exports Zenvora as a self-contained linux-amd64 release bundle:
#   - Rust host agent binary (release, stripped, LTO)
#   - Go service binaries (gateway, pki, collectors, storage-writer, migrate)
#   - Production React/Vite frontend bundle (ui/dist)
#   - Clean Python control plane, connectors, and AI packages (+ requirements.txt)
#   - Helm v2 chart, Compose profile, air-gap installer, DB migrations, Protobuf contracts
#   - Docs, CycloneDX 1.5 SBOM, RELEASE_MANIFEST.json, README.md, SHA-256 checksums
#   - Compressed portable tar.gz archive + archive checksum
#
# Explicitly excludes secrets, private keys, deploy/certs/, .env, test caches, and node_modules.

VERSION="0.2.0"
OUTPUT_ROOT="dist"
SKIP_RUST_BUILD=0
SKIP_UI_BUILD=0
SKIP_ARCHIVE=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --version)       VERSION="${2:-}"; shift 2 ;;
    --output-root)   OUTPUT_ROOT="${2:-}"; shift 2 ;;
    --skip-rust-build) SKIP_RUST_BUILD=1; shift ;;
    --skip-ui-build)   SKIP_UI_BUILD=1; shift ;;
    --skip-archive|--skip-zip) SKIP_ARCHIVE=1; shift ;;
    -h|--help)
      cat <<EOF
Usage: $(basename "$0") [--version 0.2.0] [--output-root dist] [--skip-rust-build] [--skip-ui-build] [--skip-archive]
EOF
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 2
      ;;
  esac
done

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
if [[ "$OUTPUT_ROOT" = /* ]]; then
  OUT_ROOT_ABS="$OUTPUT_ROOT"
else
  OUT_ROOT_ABS="$REPO_ROOT/$OUTPUT_ROOT"
fi

ARCH="$(uname -m)"
case "$ARCH" in
  x86_64)  PLATFORM="linux-amd64" ;;
  aarch64) PLATFORM="linux-arm64" ;;
  *)       PLATFORM="linux-${ARCH}" ;;
esac

RELEASE_NAME="zenvora-${VERSION}-${PLATFORM}"
STAGE_DIR="$OUT_ROOT_ABS/$RELEASE_NAME"
ARCHIVE_PATH="$OUT_ROOT_ABS/${RELEASE_NAME}.tar.gz"

echo "[export] Exporting Zenvora v${VERSION} (${PLATFORM}) -> ${STAGE_DIR}"

rm -rf "$STAGE_DIR"
mkdir -p "$STAGE_DIR"/{bin,ui,control-plane,deploy,storage,proto,docs}

copy_clean_tree() {
  local src="$1"
  local dst="$2"
  mkdir -p "$dst"
  python3 - "$src" "$dst" <<'PY'
import os, shutil, sys

src, dst = sys.argv[1], sys.argv[2]
exclude_dirs = {"__pycache__", ".pytest_cache", ".ruff_cache", ".venv", "tests", "node_modules", "target"}
exclude_exts = {".pyc", ".pyo", ".key", ".pem", ".crt", ".db", ".db-wal", ".db-shm"}
exclude_names = {".env"}

for root, dirs, files in os.walk(src):
    dirs[:] = [d for d in dirs if d not in exclude_dirs]
    rel_root = os.path.relpath(root, src)
    target_root = dst if rel_root == "." else os.path.join(dst, rel_root)
    for fname in files:
        if fname in exclude_names:
            continue
        if any(fname.endswith(ext) for ext in exclude_exts):
            continue
        os.makedirs(target_root, exist_ok=True)
        shutil.copy2(os.path.join(root, fname), os.path.join(target_root, fname))
PY
}

# 1. Rust Host Agent (release binary)
AGENT_BIN_SRC="$REPO_ROOT/agent/target/release/agent-core"
if [[ "$SKIP_RUST_BUILD" -eq 0 || ! -f "$AGENT_BIN_SRC" ]]; then
  echo "[export] [1/8] Building Rust host agent (release)..."
  (cd "$REPO_ROOT/agent" && cargo build --release --bin agent-core)
else
  echo "[export] [1/8] Reusing existing Rust release binary: $AGENT_BIN_SRC"
fi
cp "$AGENT_BIN_SRC" "$STAGE_DIR/bin/zenvora-agent"
chmod 755 "$STAGE_DIR/bin/zenvora-agent"

# 2. Go Binaries (gateway, pki, collectors, storage-writer, migrate)
echo "[export] [2/8] Building Go release binaries..."
build_go_bin() {
  local dir="$1" pkg="$2" out="$3"
  echo "  -> go build ${dir}/${pkg} -> ${out}"
  (cd "$REPO_ROOT/$dir" && go build -trimpath -ldflags "-s -w" -o "$STAGE_DIR/bin/$out" "$pkg")
  chmod 755 "$STAGE_DIR/bin/$out"
}
build_go_bin "gateway"    "./cmd/gateway"    "zenvora-gateway"
build_go_bin "gateway"    "./cmd/pki"        "zenvora-pki"
build_go_bin "collectors" "./cmd/collectors" "zenvora-collectors"
build_go_bin "storage"    "./cmd/writer"     "zenvora-storage-writer"
build_go_bin "storage"    "./cmd/migrate"    "zenvora-migrate"

# 3. Frontend UI (production build)
UI_DIST_SRC="$REPO_ROOT/ui/apps/console/dist"
if [[ "$SKIP_UI_BUILD" -eq 0 || ! -f "$UI_DIST_SRC/index.html" ]]; then
  echo "[export] [3/8] Building production UI (turbo build @zenvora/console)..."
  (cd "$REPO_ROOT/ui" && bun run build:console)
else
  echo "[export] [3/8] Reusing existing ui/apps/console/dist"
fi
cp -a "$UI_DIST_SRC/." "$STAGE_DIR/ui/"

# 4. Control Plane, Connectors & AI (clean Python bundle)
echo "[export] [4/8] Exporting Python control-plane, connectors, and ai..."
copy_clean_tree "$REPO_ROOT/api/app" "$STAGE_DIR/control-plane/api/app"
cp "$REPO_ROOT/api/requirements.txt" "$STAGE_DIR/control-plane/api/requirements.txt"
if [[ -f "$REPO_ROOT/ai-workspace/openapi.json" ]]; then
  cp "$REPO_ROOT/ai-workspace/openapi.json" "$STAGE_DIR/control-plane/openapi.json"
fi
copy_clean_tree "$REPO_ROOT/connectors" "$STAGE_DIR/control-plane/connectors"
copy_clean_tree "$REPO_ROOT/ai" "$STAGE_DIR/control-plane/ai"

# 5. Deploy manifests (Helm chart, Compose, Air-gap) - NO certs/ or .env
echo "[export] [5/8] Exporting deploy manifests (Helm, Compose, Air-gap)..."
copy_clean_tree "$REPO_ROOT/deploy/helm/zenvora" "$STAGE_DIR/deploy/helm/zenvora"
copy_clean_tree "$REPO_ROOT/deploy/compose" "$STAGE_DIR/deploy/compose"
copy_clean_tree "$REPO_ROOT/deploy/airgap" "$STAGE_DIR/deploy/airgap"
copy_clean_tree "$REPO_ROOT/storage/clickhouse/migrations" "$STAGE_DIR/storage/clickhouse/migrations"
copy_clean_tree "$REPO_ROOT/storage/postgres/migrations" "$STAGE_DIR/storage/postgres/migrations"
if [[ -d "$REPO_ROOT/proto" ]]; then
  copy_clean_tree "$REPO_ROOT/proto" "$STAGE_DIR/proto"
fi

# 6. Documentation
echo "[export] [6/8] Exporting documentation..."
find "$REPO_ROOT/docs" -maxdepth 1 -type f -name "*.md" -exec cp {} "$STAGE_DIR/docs/" \;
cp "$REPO_ROOT/AGENTS.md" "$STAGE_DIR/docs/ARCHITECTURE_RULES.md"

# 7. CycloneDX 1.5 SBOM + Release README + RELEASE_MANIFEST.json
echo "[export] [7/8] Generating CycloneDX 1.5 SBOM and release metadata..."
python3 "$REPO_ROOT/deploy/airgap/generate-sbom.py" --repo-root "$REPO_ROOT" --output "$STAGE_DIR/sbom.cdx.json"

GIT_COMMIT="$(git -C "$REPO_ROOT" rev-parse --short HEAD 2>/dev/null || echo "unknown")"

python3 - "$STAGE_DIR" "$VERSION" "$PLATFORM" "$GIT_COMMIT" <<'PY'
import datetime, hashlib, json, os, sys

stage_dir, version, platform, git_commit = sys.argv[1:5]
bin_dir = os.path.join(stage_dir, "bin")
bins = []
for name in sorted(os.listdir(bin_dir)):
    full = os.path.join(bin_dir, name)
    if not os.path.isfile(full):
        continue
    h = hashlib.sha256()
    with open(full, "rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    size = os.path.getsize(full)
    bins.append({
        "name": name,
        "bytes": size,
        "sizeMB": round(size / (1024 * 1024), 2),
        "sha256": h.hexdigest(),
    })

manifest = {
    "product": "Zenvora Observability & Correlation Platform",
    "version": version,
    "platform": platform,
    "gitCommit": git_commit,
    "exportedAt": datetime.datetime.now(datetime.timezone.utc).isoformat(),
    "binaries": bins,
    "ports": {
        "agentMtlsGateway": 9443,
        "otlpGrpc": 4317,
        "otlpHttpPromRw": 4318,
        "controlPlaneApi": 8000,
        "frontendUi": 5173,
        "clickhouseHttp": 8123,
        "postgres": 5432,
        "valkey": 6379,
        "kafka": 9092,
        "seaweedfs": 8333,
    },
    "deployProfiles": ["standard", "lite", "openshift", "airgap"],
    "securityNotes": [
        "Private keys and dev PKI certs (deploy/certs/) are intentionally excluded.",
        "Generate fresh tenant/host certs with bin/zenvora-pki before starting gateway/agent.",
        "Copy deploy/compose/.env.example to .env and configure real secrets before production deployment.",
    ],
}

with open(os.path.join(stage_dir, "RELEASE_MANIFEST.json"), "w", encoding="utf-8") as f:
    json.dump(manifest, f, indent=2)
    f.write("\n")
PY

cat > "$STAGE_DIR/README.md" <<EOF
# Zenvora v${VERSION} Release Bundle (\`${PLATFORM}\`)

Lightweight, hybrid, self-hosted enterprise observability and correlation platform.

- **Commit:** \`${GIT_COMMIT}\`
- **Platform:** \`${PLATFORM}\`
- **Supply Chain:** \`sbom.cdx.json\` (CycloneDX 1.5 JSON) + \`checksums.sha256\`

## Quick Start (Single-Host Pilot)

1. Start backing stores:
   \`\`\`bash
   podman compose -f deploy/compose/compose.yml --profile standard up -d --wait
   \`\`\`
2. Run migrations and seed initial tenant:
   \`\`\`bash
   ./bin/zenvora-migrate up
   ./bin/zenvora-migrate seed --allow-dev-seed
   \`\`\`
3. Generate mTLS certificates (never reuse dev keys in production):
   \`\`\`bash
   ./bin/zenvora-pki --out-dir ./certs --tenant-id 00000000-0000-0000-0000-000000000001 --host-id host-01
   \`\`\`
4. Start gateway, storage writer, control-plane API, and static UI server (see \`docs/onboarding.md\`).
5. Start host agent:
   \`\`\`bash
   ./bin/zenvora-agent --gateway-addr https://127.0.0.1:9443 --tenant-id 00000000-0000-0000-0000-000000000001 --host-id host-01 --interval-secs 5
   \`\`\`

## Verify Checksums

\`\`\`bash
sha256sum -c checksums.sha256
\`\`\`
EOF

# 8. SHA-256 Checksums + Portable Archive
echo "[export] [8/8] Generating checksums.sha256..."
(
  cd "$STAGE_DIR"
  find . -type f ! -name "checksums.sha256" | sort | sed 's|^\./||' | xargs sha256sum > checksums.sha256
)

if [[ "$SKIP_ARCHIVE" -eq 0 ]]; then
  echo "[export] Creating portable archive -> ${ARCHIVE_PATH}"
  rm -f "$ARCHIVE_PATH" "${ARCHIVE_PATH}.sha256"
  tar -czf "$ARCHIVE_PATH" -C "$OUT_ROOT_ABS" "$RELEASE_NAME"
  ARCHIVE_HASH="$(sha256sum "$ARCHIVE_PATH" | awk '{print $1}')"
  printf "%s  %s\n" "$ARCHIVE_HASH" "$(basename "$ARCHIVE_PATH")" > "${ARCHIVE_PATH}.sha256"
  ARCHIVE_SIZE="$(du -h "$ARCHIVE_PATH" | awk '{print $1}')"
  echo "[export] DONE: ${ARCHIVE_PATH} (${ARCHIVE_SIZE}, SHA256=${ARCHIVE_HASH})"
else
  FILE_COUNT="$(wc -l < "$STAGE_DIR/checksums.sha256" | tr -d ' ')"
  echo "[export] DONE: ${STAGE_DIR} (${FILE_COUNT} files checksummed)"
fi
