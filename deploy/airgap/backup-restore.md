# Zenvora Air-Gapped Backup & Restore Runbook

This runbook covers offline backup and disaster-recovery procedures for Zenvora's stateful stores inside a disconnected Kubernetes / OpenShift cluster.

---

## 1. ClickHouse (`metrics_samples`, `logs`, `events`, rollups)

### Backup (Online, Consistent)
```bash
NAMESPACE=zenvora
BACKUP_DATE=$(date -u +%Y%m%dT%H%M%SZ)

kubectl -n "${NAMESPACE}" exec statefulset/zenvora-clickhouse -- \
  clickhouse-client --query "BACKUP DATABASE zenvora TO Disk('backups', 'zenvora-${BACKUP_DATE}.zip')"
```
Copy the archive out of the ClickHouse backup volume to air-gapped offline storage:
```bash
kubectl -n "${NAMESPACE}" cp \
  zenvora-clickhouse-0:/var/lib/clickhouse/backups/zenvora-${BACKUP_DATE}.zip \
  "./zenvora-ch-${BACKUP_DATE}.zip"
sha256sum "./zenvora-ch-${BACKUP_DATE}.zip" > "./zenvora-ch-${BACKUP_DATE}.zip.sha256"
```

### Restore
```bash
sha256sum -c "./zenvora-ch-${BACKUP_DATE}.zip.sha256"
kubectl -n "${NAMESPACE}" cp \
  "./zenvora-ch-${BACKUP_DATE}.zip" \
  zenvora-clickhouse-0:/var/lib/clickhouse/backups/zenvora-${BACKUP_DATE}.zip
kubectl -n "${NAMESPACE}" exec statefulset/zenvora-clickhouse -- \
  clickhouse-client --query "RESTORE DATABASE zenvora FROM Disk('backups', 'zenvora-${BACKUP_DATE}.zip')"
```

---

## 2. PostgreSQL + pgvector (`tenants`, `hosts`, `alerts`, `incidents`, `topology`, `embeddings`)

### Backup (`pg_dump` custom format)
> **WARNING (`FORCE ROW LEVEL SECURITY`):** Always run `pg_dump` / `pg_restore` as `zenvora_migrator` (which holds `BYPASSRLS`), **never** as `zenvora_app` (`NOBYPASSRLS`). Running `pg_dump` as `zenvora_app` silently exports **zero rows** from RLS-protected tables.

```bash
NAMESPACE=zenvora
BACKUP_DATE=$(date -u +%Y%m%dT%H%M%SZ)

kubectl -n "${NAMESPACE}" exec statefulset/zenvora-postgres -- \
  pg_dump -U zenvora_migrator -d zenvora -Fc --no-owner > "./zenvora-pg-${BACKUP_DATE}.dump"
sha256sum "./zenvora-pg-${BACKUP_DATE}.dump" > "./zenvora-pg-${BACKUP_DATE}.dump.sha256"
```

### Restore
```bash
sha256sum -c "./zenvora-pg-${BACKUP_DATE}.dump.sha256"
kubectl -n "${NAMESPACE}" exec -i statefulset/zenvora-postgres -- \
  pg_restore -U zenvora_migrator -d zenvora --clean --if-exists < "./zenvora-pg-${BACKUP_DATE}.dump"
```

---

## 3. SeaweedFS (S3 Object Store for Cold Archives & Agent Bundles)

*(Standard profile only; skipped in `lite` profile.)*

### Backup
1. Quiesce cold-tier writes or snapshot the PVC (`seaweedfs-data`).
2. Copy `/data` or sync the S3 buckets (`zenvora-archives`, `zenvora-models`) to offline media:
```bash
kubectl -n "${NAMESPACE}" exec statefulset/zenvora-seaweedfs -- \
  tar -czf - /data > "./zenvora-seaweedfs-${BACKUP_DATE}.tar.gz"
sha256sum "./zenvora-seaweedfs-${BACKUP_DATE}.tar.gz" > "./zenvora-seaweedfs-${BACKUP_DATE}.tar.gz.sha256"
```

### Restore
```bash
sha256sum -c "./zenvora-seaweedfs-${BACKUP_DATE}.tar.gz.sha256"
kubectl -n "${NAMESPACE}" scale statefulset/zenvora-seaweedfs --replicas=0
# Mount PVC or restore /data before scaling back to 1
kubectl -n "${NAMESPACE}" scale statefulset/zenvora-seaweedfs --replicas=1
```
