# Zenvora Local Dev Stack (Podman Compose)

This Compose stack provisions the backing stores for Zenvora local development using pinned rootless OCI images and `:Z` volume labels.

## Profiles

- **`standard` (full stack with Kafka 4.3.2 KRaft):**
  ```powershell
  podman compose -f deploy/compose/compose.yml --profile standard up -d --wait
  ```
  Starts `kafka` (`:9092`), `clickhouse` (`:8123`, `:9000`), `postgres` (`:5432`), `valkey` (`:6379`), and `seaweedfs` (`:8333`).

- **`lite` (no Kafka — for 2 GiB RAM hosts):**
  ```powershell
  podman compose -f deploy/compose/compose.yml --profile lite up -d --wait
  ```
  Starts `clickhouse`, `postgres`, `valkey`, and `seaweedfs` without Kafka.

## Windows 11 Podman Memory Note

The default Windows Podman WSL2 VM (`podman-machine-default`) ships with 2 GiB RAM. All services in `compose.yml` have tight `mem_limit` caps (`1792m` total in `standard`, `1280m` in `lite`), including `KAFKA_HEAP_OPTS="-Xmx384m -Xms256m"`. If you need extra headroom for concurrent workloads on Windows, resize the Podman machine:

```powershell
podman machine stop
podman machine set --memory 4096
podman machine start
```

## Migrations & Dev Seed

After the stack is healthy:

```powershell
cd storage
go run ./cmd/migrate up
go run ./cmd/migrate seed
```

Copy `deploy/compose/.env.example` to `deploy/compose/.env` only if you want to override the dev-only fallback credentials. Never commit `.env` or production secrets.
