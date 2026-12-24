# Zenvora Hosted Lite Deployment Guide

**Scope:** Single-VM Linux **Hosted Lite** deployment via [deploy/compose/compose.hosted-lite.yml](../../deploy/compose/compose.hosted-lite.yml) (`D-58-12`, `D-58-13`, `D-58-16`).  
**Related Runbooks:**
- Upgrade, migration, and rollback reference: [docs/implementation/phase-49/upgrade-and-rollback-guide.md](../implementation/phase-49/upgrade-and-rollback-guide.md)
- Site Collector lifecycle, probes, and drain gate: [docs/implementation/phase-49/site-collector-design-and-operations.md](../implementation/phase-49/site-collector-design-and-operations.md)
- Air-gap backup & restore procedure: [deploy/airgap/backup-restore.md](../../deploy/airgap/backup-restore.md)

> **Scope note:** This guide covers single-VM **Hosted Lite** only. Local development (`deploy/compose/compose.yml`) remains untouched. Multi-node Kubernetes/Helm and **Standard** profile (Kafka + SeaweedFS) are out of scope here.

---

## 1. Architecture Summary

| Component | Image / Container | Notes |
|---|---|---|
| `postgres` | `docker.io/pgvector/pgvector:0.8.7-pg19-trixie` | `28` Goose migrations (`00001..00028`); `01-init-roles.sh` pre-creates `zenvora_app` (`NOBYPASSRLS`) before `00001` runs |
| `clickhouse` | `docker.io/clickhouse/clickhouse-server:26.8.55-alpine` | `4` Goose migrations (`00001..00004`); dedicated non-`default` user `zenvora`; `backups.xml` mounted read-only |
| `valkey` | `docker.io/valkey/valkey:9.2.1-alpine` | Retained with `0600` mounted `valkey.conf` + RESP2 `AUTH` (`D-58-07`; no `--requirepass` CLI arg). Optional removal remains open for author decision. |
| `migrate` | `zenvora/migrate:0.1.0` | One-shot `up` and `bootstrap-hosted` CLI (never runs dev seed) |
| `gateway` | `zenvora/gateway:0.1.0` | `QUEUE_BACKEND=lite`, publishes `:9443` (raw mTLS), keeps `:8081` internal |
| `api` | `zenvora/api:0.1.0` | `ZENVORA_DEPLOYMENT_PROFILE=lite`, internal `:8000` including `/readyz` |
| `reverse-proxy` | `zenvora/ui:0.1.0` (Caddy) | Publishes `:443`, serves static SPA, proxies `/api/*`, `flush_interval -1` on `/api/v1/metrics/stream` |

Backing stores (`postgres`, `clickhouse`, `valkey`), `api:8000` (including `/readyz`), and `gateway:8081` publish **zero** host ports.

---

## 2. VM Prerequisites & Conditional Firewall

- **Minimum RAM:** `>= 4 GiB` (memory limits in `compose.hosted-lite.yml` sum to ~3.3 GiB across running services).
- **Container runtime:** Podman Compose (`podman compose`) or Docker Compose (`docker compose`).
- **Disk & log rotation:** Container logs are bounded via `json-file` (`max-size: "20m"`, `max-file: "3"`). Size persistent volumes for ClickHouse metrics/logs, `chbackups`, Postgres data, and `/var/backups/zenvora`.
- **Firewall rules:**
  - Allow `:443/tcp` (HTTPS UI & `/api/*`).
  - Allow `:9443/tcp` (raw mTLS for `zenvora-agent` and `zenvora-site-collector`).
  - Allow `:80/tcp` **only** if using public HTTP-01 ACME certificates (see Section 3).
  - Do **not** expose `5432`, `6379`, `8000`, `8081`, `8123`, `9000`, `4317`, or `4318`.

---

## 3. Browser TLS Configuration Gap (`OQ-2`)

`deploy/compose/compose.hosted-lite.yml` publishes only `"443:443"` and `deploy/compose/reverse-proxy/Caddyfile` does not include a custom `tls` directive. Choose one path before exposing `:443` to operators:

1. **Public ACME HTTP-01 (Let's Encrypt):**
   - Set `ZENVORA_SITE_ADDRESS=<hosted-fqdn>` in `/etc/zenvora/.env.hosted`.
   - Open `:80/tcp` in the VM firewall.
   - Add a local Compose override publishing `"80:80"` on `reverse-proxy`.
2. **Private / Enterprise CA:**
   - Mount your TLS certificate and private key into `reverse-proxy` (e.g., `/etc/caddy/tls/server.crt` and `server.key`, mode `0600` on host).
   - Override `Caddyfile` with `tls /etc/caddy/tls/server.crt /etc/caddy/tls/server.key`.
   - Trust the issuing CA on pilot operator browsers.

---

## 4. Bootstrap Procedure

Run [scripts/bootstrap-hosted-lite.sh](../../scripts/bootstrap-hosted-lite.sh) as root on the target Linux VM (POSIX `sh`, no `set -x`/xtrace, idempotent across re-runs):

```sh
sudo scripts/bootstrap-hosted-lite.sh \
  --tenant-name "Pilot Org" \
  --tenant-slug "pilot-org" \
  --public-host "zenvora.pilot.example.com" \
  --gateway-dns "zenvora.pilot.example.com,gateway,localhost"
```

What the script configures:
- `/etc/zenvora/secrets/` (`0700 root:root`) with random `0600` secrets, `valkey.conf` (owned by `VALKEY_UID`, default `999`), and `/etc/zenvora/.env.hosted` (`0600`).
- `/etc/zenvora/pki/` initialized via `--entrypoint /usr/local/bin/pki` on `zenvora/gateway:0.1.0`.
- **Runtime UID/GID resolution:** `Containerfile.gateway` creates `zenvora` with `uid 10001` and Alpine default group `gid 101` (`addgroup -S zenvora` without `-g 10001`). The script resolves `GATEWAY_UID` and `GATEWAY_GID` at runtime via `--entrypoint id` (`10001:101`), sets `/etc/zenvora/pki` to `0750 root:${GATEWAY_GID}` for directory traversal, keeps `ca.key` `root:root 0600` (unreadable by `gateway`), and sets `gateway.key` to `${GATEWAY_UID}:${GATEWAY_GID} 0600`.
- Runs `migrate up`, then `migrate bootstrap-hosted` with `--user 0:0` and `ZENVORA_APP_DB_PASSWORD_FILE=/secrets/app_db_password`, then immediately enforces `root:root 0600` on `/etc/zenvora/secrets/pilot-admin-token`.
- Starts `gateway`, `api`, and `reverse-proxy`, then verifies internal `http://127.0.0.1:8000/readyz` returns `{"status": "ready"}`.

### Issuing Distinct Client Certificates

Issue one certificate per pilot host and per Site Collector under the same CA:

```sh
# Linux host agent
sudo podman run --rm --user 0:0 --entrypoint /usr/local/bin/pki \
  -v /etc/zenvora/pki:/pki:Z zenvora/gateway:0.1.0 \
  --mode client --ca-dir /pki --out-dir /pki \
  --client-name pilot-linux-01 \
  --tenant-id "<TENANT_UUID>" \
  --host-id "pilot-linux-01"

# Site Collector (convention: collector-<site-id>)
sudo podman run --rm --user 0:0 --entrypoint /usr/local/bin/pki \
  -v /etc/zenvora/pki:/pki:Z zenvora/gateway:0.1.0 \
  --mode client --ca-dir /pki --out-dir /pki \
  --client-name collector-site-01 \
  --tenant-id "<TENANT_UUID>" \
  --host-id "collector-site-01"
```

---

## 5. Pilot Binary & Certificate Delivery (`scp` + `0600`)

Never commit private keys, tokens, or populated env files to Git. Transfer artifacts to pilot hosts over `scp`:

```sh
scp /etc/zenvora/pki/ca.crt \
    /etc/zenvora/pki/pilot-linux-01.crt \
    /etc/zenvora/pki/pilot-linux-01.key \
    user@pilot-linux-01:/tmp/
```

On the pilot Linux host, place files under `/etc/zenvora` (`0750`), restrict private keys and env files to `0600` owned by `zenvora-agent`, and configure `deploy/agent/zenvora-agent.service` with `deploy/agent/agent.env.example`:

```sh
sudo install -d -o root -g zenvora-agent -m 0750 /etc/zenvora
sudo install -o zenvora-agent -g zenvora-agent -m 0600 /tmp/pilot-linux-01.key /etc/zenvora/agent.key
sudo install -o root -g zenvora-agent -m 0644 /tmp/pilot-linux-01.crt /etc/zenvora/agent.crt
sudo install -o root -g zenvora-agent -m 0644 /tmp/ca.crt /etc/zenvora/ca.crt
sudo install -o zenvora-agent -g zenvora-agent -m 0600 agent.env /etc/zenvora/agent.env
sudo chown zenvora-agent:zenvora-agent /etc/zenvora/agent.key /etc/zenvora/agent.env
rm -f /tmp/pilot-linux-01.key /tmp/pilot-linux-01.crt /tmp/ca.crt
```

Set `ZENVORA_DOMAIN_NAME` in `/etc/zenvora/agent.env` to match a DNS/IP SAN on `gateway.crt` so TLS SNI verification succeeds.

For Site Collector builds (`scripts/build-site-collector.sh`), systemd lifecycle, health probes, and drain gate, follow [docs/implementation/phase-49/site-collector-design-and-operations.md](../implementation/phase-49/site-collector-design-and-operations.md).

---

## 6. Operator First Login

1. Read the initial admin token from `/etc/zenvora/secrets/pilot-admin-token` (`0600`, root-only; never paste into tickets or chat).
2. Open `https://<hosted-fqdn>/login` in a browser.
3. Expand **Advanced** (`LoginPage.tsx`), select the token option, and paste the value into **API Bearer Token**.
4. The bearer token is kept in memory only (not written to `localStorage`) and validated by `resolve_api_token()` in `api/app/auth.py`.

---

## 7. Certificate & Secret Rotation

- **90-day leaf certificates:** Check expiry with at least 14 days lead time:
  ```sh
  openssl x509 -in /etc/zenvora/pki/gateway.crt -noout -checkend 1209600
  ```
  Re-run `--mode gateway` or `--mode client` under the same CA (`ca.key` unchanged), re-apply ownership (`gateway.key` `${GATEWAY_UID}:${GATEWAY_GID} 0600`), restart `gateway` (or pilot agent/collector), and remove superseded keys.
- **Secrets rotation:** Update `ZENVORA_APP_DB_PASSWORD`, `VALKEY_PASSWORD` + `valkey.conf`, or `ZENVORA_LIVE_INTERNAL_KEY` in `/etc/zenvora/.env.hosted` (`0600`) and `/etc/zenvora/secrets/`, then perform a coordinated restart of affected containers (`postgres`/`valkey`, `gateway`, `api`).

---

## 8. Backup, Restore, Upgrade & Rollback

Use the Hosted Lite scripts covering **all three** state components together:
- **Backup:** `sudo scripts/backup-hosted-lite.sh [output-dir]`
  - PostgreSQL logical dump via `zenvora_migrator` (`BYPASSRLS` — **never** `zenvora_app`, which is `NOBYPASSRLS` and fails/exports zero rows under `FORCE ROW LEVEL SECURITY`).
  - ClickHouse `BACKUP DATABASE zenvora` using [deploy/compose/clickhouse/backups.xml](../../deploy/compose/clickhouse/backups.xml) (`Disk('backups', ...)`).
  - Restricted `0600` tarball of `/etc/zenvora/pki` and `/etc/zenvora/secrets` plus `SHA256SUMS`.
- **Restore:** `sudo scripts/restore-hosted-lite.sh <backup-dir>`
- **Upgrade & Rollback:** Always capture a full backup before upgrading. Rollback across **all** Hosted Lite upgrades is **snapshot-based + prior image tags**, **never** `goose down` (for example, `00017_u20_saas_completeness.sql` has no `-- +goose Down` migration).

For general migration compatibility rules and SeaweedFS notes, see [docs/implementation/phase-49/upgrade-and-rollback-guide.md](../implementation/phase-49/upgrade-and-rollback-guide.md) and [deploy/airgap/backup-restore.md](../../deploy/airgap/backup-restore.md).

---

## 9. Troubleshooting & Deferred Standard-Profile Defects

| Symptom | Check / Fix |
|---|---|
| `gateway` permission denied on `/etc/zenvora/pki` or `gateway.key` | Verify runtime `id -u`/`id -g` matches `10001:101` (Alpine default, not `10001:10001`). Ensure `/etc/zenvora/pki` is `0750 root:${GATEWAY_GID}` and `gateway.key` is `${GATEWAY_UID}:${GATEWAY_GID} 0600`. |
| `valkey` exits on startup (`valkey.conf` permission denied) | Confirm `/etc/zenvora/secrets/valkey.conf` is `0600` and owned by `VALKEY_UID` (default `999`). |
| `api` `/readyz` returns `503` | Inspect failing list (`postgres`, `clickhouse`, `valkey`). Verify `ZENVORA_VALKEY_PASSWORD` matches `requirepass` in `valkey.conf`. |
| Agent TLS handshake / SNI error | Verify `ZENVORA_DOMAIN_NAME` in `/etc/zenvora/agent.env` matches a SAN on `gateway.crt` and `ca.crt` matches the deployment CA. |
| `zenvora-agent` fails to start (`agent.env` missing) | Confirm `/etc/zenvora/agent.env` exists (`0600`, owned by `zenvora-agent`). |

### Deferred Standard-Profile & Air-Gap Follow-Ups
- **Standard profile (`FlowsColdArchiver`):** Unsigned S3 `PUT` defect in `FlowsColdArchiver` remains open and deferred out of Hosted Lite (Lite does not deploy SeaweedFS/Kafka).
- **Air-gap bundle script:** `deploy/airgap/build-bundle.sh` build-context alignment with repo-root `deploy/containers/Containerfile.*` remains a deferred follow-up.
