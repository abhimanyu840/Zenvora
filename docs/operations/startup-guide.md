# Zenvora Startup Guide (Dev & Production)

Verified startup procedures for local development and production deployments.

> Related references:
> - Single-VM Hosted Lite deep dive: [hosted-lite-deployment-guide.md](./hosted-lite-deployment-guide.md)
> - Agent enrollment design: [phase-59-agent-enrollment-bootstrap.md](../designs/phase-59-agent-enrollment-bootstrap.md)
> - Air-gap bundle & restore: [deploy/airgap/README.md](../../deploy/airgap/README.md) · [deploy/airgap/backup-restore.md](../../deploy/airgap/backup-restore.md)

---

## 1. Local Development Startup

### Prerequisites
- Linux (Ubuntu) with `bash`
- `podman compose` (default) or `docker compose` (override via `OCI_COMPOSE="docker compose"`)
- Go (`go 1.26.1`), Python (`3.11+`, venv at `api/.venv`), Node/npm (`ui/`), Rust (`cargo`, optional for building `agent-core`)

### Step 1 — Start the dev stack
From the repo root:

```bash
bash scripts/start-all.sh
```

*(Pass `--profile lite` to omit Kafka and SeaweedFS; default is `--profile standard`.)*

`scripts/start-all.sh` runs 6 steps automatically:
1. Starts Compose backing stores (`postgres`, `clickhouse`, `valkey`; plus `kafka` and `seaweedfs` in `standard` mode).
2. Runs storage migrations and dev seed.
3. Generates dev PKI in `deploy/certs/` (if missing), generates the `pathlen:0` enrollment sub-CA in `deploy/certs/enroll-pki/` (if missing), and stages `ai-workspace/agent-dist/` via `scripts/stage-agent-dist.sh` (includes `agent/target/release/agent-core` when present).
4. Starts the Go ingestion gateway (`gateway/cmd/gateway`) on `:9443` (mTLS), `:4317` (OTLP gRPC), `:4318` (OTLP HTTP / Prom remote-write / JSON / SSE), and `:8081` (metrics/health).
5. Starts the FastAPI control plane (`api/`) on `http://127.0.0.1:8000` with enrollment env vars and `ZENVORA_AGENT_DIST_DIR` pre-configured.
6. Starts the React/Vite UI (`ui/`) on `http://localhost:5173`.

Logs are written to `ai-workspace/logs/start-all/`.

### Step 2 — Start the Kafka → ClickHouse writer (required in `standard` mode)
`scripts/start-all.sh` launches `gateway` with default `QUEUE_BACKEND=kafka` ([gateway/cmd/gateway/main.go](../../gateway/cmd/gateway/main.go#L71)), which publishes to Kafka (`zenvora.metrics.v1`). It does **not** currently launch the consumer that writes Kafka messages into ClickHouse.

In a second terminal:

```bash
cd storage && go run ./cmd/writer
```

*(Default writer env vars in [storage/cmd/writer/main.go](../../storage/cmd/writer/main.go#L36-L52): `ZENVORA_KAFKA_BROKERS=127.0.0.1:9092`, `ZENVORA_KAFKA_GROUP=zenvora-writer-v1`, `ZENVORA_CH_DSN=clickhouse://default:dev_ch_pw@127.0.0.1:9000/zenvora`, health/metrics on `:8083`.)*

> If you instead run the gateway with `QUEUE_BACKEND=lite`, the gateway writes directly to ClickHouse via `LiteSink` and `storage/cmd/writer` is not needed.

### Step 3 — Build & enroll the local Linux agent (optional)
If `agent/target/release/agent-core` is not built yet:

```bash
make build-agent
```

Then enroll from the UI:
1. Open `http://localhost:5173/#/integrations?wizard=add-server`.
2. Choose **Linux (x86_64)** and copy the generated one-line install command.
3. Run it in your terminal.
   - The command pipes the single-use token via `--enroll-token-stdin` (compatible with Ubuntu `sudo-rs` and classic `sudo`).
   - If the same `host_id` was previously registered in the DB, append ` --allow-re-enroll` (with a space before the flag) after the `--ca-pin "..."` argument.
4. Confirm the agent service is running:

```bash
sudo systemctl status zenvora-agent.service --no-pager
```

### Dev Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| Home shows "server encountered an unexpected problem" and `:8000` is down | ClickHouse hit its dev `mem_limit: 1024m` (`921.60 MiB` internal cap) during API startup schema check | `podman restart compose-clickhouse-1 && bash scripts/start-all.sh` |
| Wizard says "Self-service enrollment is not configured" | API started without `ZENVORA_ENROLL_*` env vars or `deploy/certs/enroll-pki/` missing | Restart via `bash scripts/start-all.sh` (it generates `enroll-pki` and exports all env vars) |
| `POST /api/v1/connections/agents/enroll` returns `409 Conflict` | `host_id` already exists in the DB | Get a fresh token in the wizard and append ` --allow-re-enroll` |
| Wizard stays on "Waiting for first data..." while agent is active | `storage/cmd/writer` is not running (messages pile up in Kafka `zenvora.metrics.v1`) | Run `cd storage && go run ./cmd/writer` |
| `404` on `/api/v1/agent-dist/*` | `ai-workspace/agent-dist/` was not staged | Run `bash scripts/stage-agent-dist.sh --out-dir ai-workspace/agent-dist --ca-cert deploy/certs/ca.crt --bin-amd64 agent/target/release/agent-core` |
| Regenerating dev PKI + enrollment sub-CA manually | Old root CA had `pathlen:0` | `cd gateway && go run ./cmd/pki --out-dir ../deploy/certs --force && go run ./cmd/pki --mode subca --ca-dir ../deploy/certs --out-dir ../deploy/certs/enroll-pki` *(note `--ca-dir`, not `--ca-cert`/`--ca-key`)* |

---

## 2. Production Startup — Single-VM Hosted Lite

Uses [deploy/compose/compose.hosted-lite.yml](../../deploy/compose/compose.hosted-lite.yml) (`QUEUE_BACKEND=lite`, Caddy reverse proxy, no Kafka/SeaweedFS). See [hosted-lite-deployment-guide.md](./hosted-lite-deployment-guide.md) for full security, TLS, and backup details.

### Prerequisites
- Linux VM with `>= 4 GiB` RAM
- `podman compose` or `docker compose`
- Firewall rules:
  - **Allow** `:443/tcp` (HTTPS UI & `/api/*`)
  - **Allow** `:9443/tcp` (raw mTLS for `zenvora-agent` and `zenvora-site-collector`)
  - **Allow** `:80/tcp` *only* if using public HTTP-01 ACME TLS
  - **Do not expose** `5432`, `6379`, `8000`, `8081`, `8123`, `9000`, `4317`, `4318`

### Step 1 — Bootstrap the VM
Run as root from the repo root (idempotent; safe to re-run):

```sh
sudo scripts/bootstrap-hosted-lite.sh \
  --tenant-name "Pilot Org" \
  --tenant-slug "pilot-org" \
  --public-host "zenvora.pilot.example.com" \
  --gateway-dns "zenvora.pilot.example.com,gateway,localhost"
```

This script:
- Creates `/etc/zenvora/secrets/` (`0700`), `valkey.conf` (`0600`), and `/etc/zenvora/.env.hosted` (`0600`).
- Issues a deployment-unique root CA and gateway cert in `/etc/zenvora/pki/`.
- Issues a dedicated `pathlen:0` enrollment sub-CA in `/etc/zenvora/enroll-pki/` (`10001:10001`, `0700`/`0600`).
- Runs `migrate up` and non-seed `migrate bootstrap-hosted`, writing the initial admin token to `/etc/zenvora/secrets/pilot-admin-token` (`0600`, root-only).
- Starts `gateway`, `api`, and `reverse-proxy`, then verifies `http://127.0.0.1:8000/readyz` returns `{"status": "ready"}`.

### Step 2 — Stage agent distribution artifacts
Stage `install.sh`, `ca.crt`, and release binaries into `/var/lib/zenvora/agent-dist` (served read-only by Caddy at `/api/v1/agent-dist/*`):

```bash
sudo bash scripts/stage-agent-dist.sh \
  --out-dir /var/lib/zenvora/agent-dist \
  --ca-cert /etc/zenvora/pki/ca.crt \
  --bin-amd64 /path/to/agent-core-linux-amd64
```

### Step 3 — Configure Browser TLS (before exposing `:443`)
Choose one option from [hosted-lite-deployment-guide.md](./hosted-lite-deployment-guide.md#3-browser-tls-configuration-gap-oq-2):
- **Public ACME (Let's Encrypt):** set `ZENVORA_SITE_ADDRESS=<hosted-fqdn>`, open `:80/tcp`, and publish `80:80` on `reverse-proxy`.
- **Private / Enterprise CA:** mount your TLS cert/key into `reverse-proxy` and configure `tls` in `Caddyfile`.

### Step 4 — Onboard target Linux hosts
Open `https://<public-host>/#/integrations?wizard=add-server`, copy the generated command, and run it on each target Linux server. The agent enrolls via the sub-CA, verifies `checksums.sha256` and the CA pin, and starts `zenvora-agent.service` over mTLS `:9443`.

### Day-2 Start / Stop / Restart (Hosted Lite)

```sh
# Status
podman compose -f deploy/compose/compose.hosted-lite.yml --env-file /etc/zenvora/.env.hosted ps

# Stop
podman compose -f deploy/compose/compose.hosted-lite.yml --env-file /etc/zenvora/.env.hosted down

# Start again
podman compose -f deploy/compose/compose.hosted-lite.yml --env-file /etc/zenvora/.env.hosted up -d --wait
```

---

## 3. Production Startup — Kubernetes / Helm & Air-Gap

- **Kubernetes / OpenShift (Helm v2):** Single chart at `deploy/helm/zenvora/` with three profiles:
  - `deploy/helm/zenvora/values.yaml` (`standard` — includes Kafka + SeaweedFS + writer)
  - `deploy/helm/zenvora/values-lite.yaml` (`lite`)
  - `deploy/helm/zenvora/values-openshift.yaml` (`openshift`)
- **Air-Gap Bundle:** Use `deploy/airgap/build-bundle.sh` to package and `deploy/airgap/install-airgap.sh` to install. See [deploy/airgap/README.md](../../deploy/airgap/README.md).

---

## 4. Verification Checklist

| Check | Command | Expected |
|---|---|---|
| API health (dev) | `curl -sS http://127.0.0.1:8000/healthz` | HTTP `200` |
| API readiness (prod, inside container) | `podman compose -f deploy/compose/compose.hosted-lite.yml --env-file /etc/zenvora/.env.hosted exec -T api python -c 'import urllib.request; print(urllib.request.urlopen("http://127.0.0.1:8000/readyz").read().decode())'` | `{"status": "ready"}` |
| Gateway up & metrics (dev) | `curl -sS http://127.0.0.1:8081/metrics \| grep zenvora_pipeline_gateway_up` | `zenvora_pipeline_gateway_up 1` |
| Agent service | `sudo systemctl status zenvora-agent.service --no-pager` | `active (running)` |
| Agent mTLS connection | `ss -tn \| grep :9443` | `ESTAB` sockets |
| Kafka backlog (dev, `standard`) | `podman exec compose-kafka-1 /opt/kafka/bin/kafka-get-offsets.sh --bootstrap-server localhost:9092 --topic zenvora.metrics.v1` | Offset advances every 10s |
| ClickHouse ingested rows | `podman exec compose-clickhouse-1 clickhouse-client --query "SELECT count(), max(timestamp) FROM zenvora.metrics_samples"` | Count > 0 and increasing |
| Writer health (dev, `standard`) | `curl -sS http://127.0.0.1:8083/healthz` | HTTP `200` |
