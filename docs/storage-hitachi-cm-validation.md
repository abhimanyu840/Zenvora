# Hitachi Configuration Manager Real-Array Validation Runbook (`ST-18`)

> **Status:** **Not yet executed against a live Hitachi VSP / Configuration Manager array.**  
> `storage/profiles/packs/hitachi-configuration-manager.json` **must remain `status: "experimental"`** until an operator completes this runbook on a live or lab Hitachi Configuration Manager instance and records a passing parity report.

---

## 1. Prerequisites

| Requirement | Details |
|---|---|
| **Target** | Hitachi VSP block array managed by Hitachi Configuration Manager (REST API v1) |
| **Network & Port** | HTTPS on port `23451` (`/ConfigurationManager/v1/objects/storages/{storage_device_id}/...`) |
| **TLS / CA Cert** | Internal CA certificate bundle (`RootCAs`); never disable TLS verification in production |
| **Account** | Read-only monitoring user (Audit / Storage View role only — no provisioning or modify permissions) |
| **Vault Secret** | Stored under `storage/<site>/<target_id>` (`username`, `password`) — never plaintext in config or fixtures |
| **Storage Device ID** | Target array's Configuration Manager `storageDeviceId` (e.g., `834000xxxxxx`) |

---

## 2. Live Fixture Capture & Sanitization Checklist

Capture read-only responses from the live Configuration Manager instance for the pack's allowlisted endpoints (`pools`, `ports`, `ports/{portId}`, `host-groups`, `host-wwns`, `luns`, and sample `ldevs/{ldevId}`):

1. **Authenticate** via `POST /ConfigurationManager/v1/objects/storages/{storage_device_id}/sessions` (Basic Auth) and verify `Authorization: Session <token>` works for `GET` requests.
2. **Verify 401 re-auth & logout** (`DELETE .../sessions/{session_id}`) cleanly closes the session without leaking tokens into logs.
3. **Sanitize before saving any fixture** to `storage/profiles/fixtures/hitachi-cm/`:
   - [ ] Replace real `storageDeviceId` / array serials with synthetic IDs (e.g., `834000123456`).
   - [ ] Strip or mask management IPs, FQDNs, and internal hostnames.
   - [ ] Anonymize `hostGroupName`, `wwnNickname`, and `hostWwn` if customer-identifying.
   - [ ] Confirm **zero** `password`, `token`, `sessionId`, or `Authorization` headers appear in captured files.

---

## 3. Payload Fields to Verify (`[from OneView code]`)

Confirm the live array's JSON schema and semantics match the assumptions encoded in `hitachi-configuration-manager.json` and `collectors/internal/storagepacks/hitachicm/simulator.go`:

| Endpoint | Field / Behavior | Expected / OneView Assumption |
|---|---|---|
| `/pools` | `usedCapacityRate` | Integer percentage `0..100` matching `(totalPoolCapacity - availableVolumeCapacity) / totalPoolCapacity` |
| `/pools` | `virtualVolumeCapacityRate == -1` | Sentinel `-1` indicates unlimited thin-provisioning subscription (`IsUnlimited = true`, suppresses `pool.oversubscribed`) |
| `/pools` | `totalLocatedCapacity` | Verify presence/units alongside `totalPoolCapacity` and `availableVolumeCapacity` across VSP firmware versions |
| `/host-groups` | Default host group `0` | Port-default group (`hostGroupNumber: 0`) with 0 WWNs and 0 LUNs is excluded from `access.masked` |
| `/ports/{portId}` | `logins[].hostWwn`, `logins[].isLoggedIn` | Exact WWN format (case/colons) matches `/host-wwns` `hostWwn` for login correlation |
| `/host-groups` + `/host-wwns` + `/luns` | 2-step `(portId, hostGroupNumber)` join | Accurately counts `configuredPaths`, `activePaths`, `wwnCount`, and `lunCount` |

---

## 4. Parallel-Run Parity Comparison with OneView

1. Run **Zenvora** `storageengine.Engine.PollNow` against the target Configuration Manager instance (using the signed `hitachi-configuration-manager` pack) and evaluate snapshots with `storagerules.EvaluateAccessGroup` and `storagerules.EvaluatePool`.
2. Run **OneView** against the same array within the same polling window.
3. Compare every host group and pool against the parity criteria in `storage/profiles/fixtures/hitachi-cm/expected-oneview-parity.json`:
   - Path flags: `path.down` (`0/N`), `path.single` (`1/N`), `path.reduced` (`0 < active < configured`), `initiator.logged_out`.
   - Access flags: `access.masked` (`lunCount == 0`, excluding default empty host group `0`).
   - Pool flags: `pool.used_high` (warn `>= 80%`, crit `>= 90%`), `pool.oversubscribed` (suppressed when `virtualVolumeCapacityRate == -1`).
4. Verify `TestOneViewParity` passes against the sanitized live-captured fixture:
   ```powershell
   go -C collectors test -v -run TestOneViewParity ./internal/storagepacks/hitachicm/...
   ```

---

## 5. Promotion Criteria (`experimental` → `supported`)

Only promote `status` in `storage/profiles/packs/hitachi-configuration-manager.json` from `"experimental"` to `"supported"` after **all** of the following are true:

1. Live-array parallel run completed on at least one Hitachi VSP array with zero schema mismatches on the fields in Section 3.
2. 100% parity confirmed between Zenvora `storagerules` findings and OneView outputs across host groups and pools.
3. Sanitized live-array fixture added and `go -C collectors test ./...` + `go -C collectors vet ./...` pass.
4. Pack signature re-signed and verified by `storageprofile.LoadSignedPack`.
