# Zenvora Storage Site Collector — Offline Deployment Guide (`ST-14`)

> **Status:** Phase S1 ships the bounded on-disk FIFO buffer (`collectors/internal/sitebuf`), the hardened systemd unit, and this deployment guide. Runtime enrollment token exchange and signed auto-update are deferred to a follow-up packaging phase (see `44-CONTEXT.md`).

The site collector runs inside each datacenter/private storage network and forwards normalized inventory and metrics over mTLS to the central Zenvora gateway (`:9443`). Storage arrays never expose management APIs to the browser or central control plane.

## 1. Offline / Air-Gap Installation (Linux systemd)

1. Verify the release binary checksum on the air-gapped host (copied from your signed offline bundle):

   ```bash
   sha256sum -c zenvora-site-collector_linux_amd64.sha256
   ```

2. Create the unprivileged service account and required directories:

   ```bash
   sudo useradd --system --no-create-home --shell /usr/sbin/nologin zenvora
   sudo install -o root -g root -m 0755 zenvora-site-collector /usr/local/bin/zenvora-site-collector
   sudo install -d -o root -g zenvora -m 0750 /etc/zenvora
   sudo install -d -o zenvora -g zenvora -m 0750 /var/lib/zenvora/site-buffer
   ```

3. Place the site configuration at `/etc/zenvora/site-collector.yaml` (`0640`, `root:zenvora`), pointing `buffer.dir` to `/var/lib/zenvora/site-buffer`.

4. Install and start the hardened systemd unit:

   ```bash
   sudo install -o root -g root -m 0644 zenvora-site-collector.service /etc/systemd/system/zenvora-site-collector.service
   sudo systemctl daemon-reload
   sudo systemctl enable --now zenvora-site-collector.service
   sudo systemctl status zenvora-site-collector.service
   ```

### Hardening Summary

The unit runs as `zenvora:zenvora` with:
- `NoNewPrivileges=true`
- `ProtectSystem=strict` and `ProtectHome=true`
- `PrivateTmp=true` and `PrivateDevices=true`
- `CapabilityBoundingSet=` (zero Linux capabilities)
- `ReadWritePaths=/var/lib/zenvora/site-buffer` (explicit writable path for `sitebuf.DiskBuffer`)
- `Restart=on-failure`

## 2. mTLS Enrollment Token Flow (15-Minute Single-Use)

Each site collector authenticates to the central Zenvora gateway using a short-lived, site-scoped mTLS client certificate:

1. An admin with `storage:sources:write` / enrollment permissions issues a **single-use enrollment token** for the target site (e.g., `SIFY`, `CDVL`, `BCP`).
2. The token expires after **15 minutes** and is invalidated immediately after its first successful exchange.
3. On initial startup, the collector submits the token together with a locally generated CSR over TLS to the gateway enrollment endpoint.
4. The gateway validates the token, signs the site-scoped client certificate, and returns the certificate and CA bundle. The private key never leaves the collector host.
5. After enrollment, the collector stores the certificate material under `/etc/zenvora/certs/` (`0640`, `root:zenvora`) and deletes the consumed token file.
6. Re-enrollment after revocation or expiry requires issuing a new 15-minute single-use token.

## 3. Disk Buffer Sizing (`sitebuf.DiskBuffer`)

When the central gateway is temporarily unreachable, `collectors/internal/sitebuf` persists outbound payloads as numbered atomic segment files (`00000001.rec`, written via temp file + `Sync` + rename):

| Setting | Default | Notes |
|---|---|---|
| `Dir` | `/var/lib/zenvora/site-buffer` | Must be dedicated local storage writable only by `zenvora` |
| `MaxBytes` | `64 MiB` | Hard cap across all unacked `.rec` files; oldest segments are evicted first when full |
| `MaxItemBytes` | `4 MiB` | Per-record ceiling; oversized payloads are rejected with `ErrItemTooLarge` |

### Sizing Guideline

```text
recommended_max_bytes = average_payload_bytes_per_poll * polls_per_hour * target_outage_hours * 1.25
```

- **Small site (1–3 arrays, 5 min poll, ~256 KiB/poll, 24 h outage):** ~90 MiB → set `MaxBytes` to `128 MiB`.
- **Medium site (5–10 arrays, 5 min poll, ~1 MiB/poll, 24 h outage):** ~360 MiB → set `MaxBytes` to `512 MiB`.
- **Large site (20+ arrays, 1–5 min poll, ~4 MiB/poll, 24 h outage):** allocate `1–2 GiB` on a dedicated partition so eviction never fills `/var`.

On restart, `DiskBuffer.Open` removes stale `.tmp-*` files from interrupted writes and resumes draining remaining `.rec` segments in strict FIFO order. Records are deleted only after `Ack` succeeds following gateway confirmation.

## 4. Windows Service Setup (Offline)

Place the verified binary at `C:\Program Files\Zenvora\zenvora-site-collector.exe`, config at `C:\ProgramData\Zenvora\site-collector.yaml`, and buffer directory at `C:\ProgramData\Zenvora\site-buffer`. Restrict ACLs on `C:\ProgramData\Zenvora` so only `SYSTEM`, `Administrators`, and the service account have access.

### Option A: `sc.exe`

```powershell
sc.exe create ZenvoraSiteCollector `
  binPath= "`"C:\Program Files\Zenvora\zenvora-site-collector.exe`" --config `"C:\ProgramData\Zenvora\site-collector.yaml`"" `
  start= auto `
  obj= "NT SERVICE\ZenvoraSiteCollector" `
  DisplayName= "Zenvora Storage Site Collector"

sc.exe failure ZenvoraSiteCollector reset= 86400 actions= restart/5000/restart/15000/restart/60000
sc.exe start ZenvoraSiteCollector
```

Grant the virtual service account write access to the buffer directory only:

```powershell
icacls "C:\ProgramData\Zenvora\site-buffer" /grant "NT SERVICE\ZenvoraSiteCollector:(OI)(CI)M"
```

### Option B: NSSM (Non-Sucking Service Manager)

```powershell
nssm install ZenvoraSiteCollector "C:\Program Files\Zenvora\zenvora-site-collector.exe"
nssm set ZenvoraSiteCollector AppParameters "--config `"C:\ProgramData\Zenvora\site-collector.yaml`""
nssm set ZenvoraSiteCollector AppDirectory "C:\ProgramData\Zenvora"
nssm set ZenvoraSiteCollector AppStdout "C:\ProgramData\Zenvora\logs\collector.log"
nssm set ZenvoraSiteCollector AppStderr "C:\ProgramData\Zenvora\logs\collector.err.log"
nssm set ZenvoraSiteCollector AppRotateFiles 1
nssm set ZenvoraSiteCollector AppRotateBytes 10485760
nssm set ZenvoraSiteCollector Start SERVICE_AUTO_START
nssm start ZenvoraSiteCollector
```
