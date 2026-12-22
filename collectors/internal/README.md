# collectors/internal

## Overview
Internal Go packages implementing Zenvora's sharded agentless pollers, passive network telemetry listeners, declarative profile pack loaders/engines, storage health rule evaluation, Vault credential resolution, SSRF defenses, rate limiting, and crash-safe disk spooling.

## Subdirectories & Boundaries
- **autodiscovery**: [./autodiscovery/README.md](./autodiscovery/README.md) - Bounded, SSRF-guarded site-local auto-discovery engine and fail-closed policy validator expanding allowlisted IPv4 CIDRs and matching signed universal packs.
- **cloud**: [./cloud/README.md](./cloud/README.md) - Multi-provider cloud polling collector (`aws`, `azure`, `gcp`) with pluggable `CloudAdapter` overrides and Vault credential validation.
- **k8s**: [./k8s/README.md](./k8s/README.md) - Kubernetes `/api/v1/nodes` and `/api/v1/pods` poller with Bearer token auth and optional custom CA PEM emitting node/pod gauges.
- **netflow**: [./netflow/README.md](./netflow/README.md) - Bounded UDP listener, NetFlow v5/v9, IPFIX, and sFlow v5 decoders, LRU+TTL template cache, and windowed edge pre-aggregator with `__overflow__` bucketing.
- **ratelimit**: [./ratelimit/README.md](./ratelimit/README.md) - Thread-safe per-key token-bucket rate limiter (`golang.org/x/time/rate`) with bounded exponential backoff.
- **restapi**: [./restapi/README.md](./restapi/README.md) - Universal REST/Redfish/Swordfish HTTP/JSON collector with connect-time SSRF DNS pinning, Vault-backed auth (single-flight, cookie jar, CSRF echo, lockout), pagination, and control-plane sync.
- **shard**: [./shard/README.md](./shard/README.md) - Deterministic target-to-shard ownership partitioning via legacy FNV-1a modulo hashing and SplitMix64 virtual-node consistent hashing.
- **sitebuf**: [./sitebuf/README.md](./sitebuf/README.md) - Zero-dependency, mutex-protected bounded on-disk FIFO queue using atomic `.rec` segment files with drop-oldest eviction.
- **snmp**: [./snmp/README.md](./snmp/README.md) - SNMP v2c and v3 (USM AuthPriv SHA-256/AES) poller with bounded `GetBulk` walks, OID allowlisting, and wrap-safe Counter32/Counter64 delta tracking.
- **snmptrap**: [./snmptrap/README.md](./snmptrap/README.md) - Bounded passive UDP SNMP trap listener with per-source rate limiting, OID-to-event mapping, and `sitebuf` spooling.
- **ssh**: [./ssh/README.md](./ssh/README.md) - Linux/Unix SSH poller (`cat /proc/loadavg /proc/meminfo`) emitting `ssh.cpu.load1` and `ssh.memory.utilization` gauges.
- **storageengine**: [./storageengine/README.md](./storageengine/README.md) - Declarative `zenvora/storage-profile/v1` REST collection pipeline runner with allowlist gating, same-origin/SSRF checks, 5 hard poll budgets, pagination, bounded `foreach`, and `async_job` polling.
- **storagepacks**: [./storagepacks/README.md](./storagepacks/README.md) - Intermediate blueprint grouping vendor-specific storage profile pack simulators and parity harnesses (`hitachicm`).
- **storageprofile**: [./storageprofile/README.md](./storageprofile/README.md) - `zenvora/storage-profile/v1` pack schema, strict validation, read-only allowlist matching, and detached Ed25519 signature verification before JSON decode.
- **storagerules**: [./storagerules/README.md](./storagerules/README.md) - Deterministic storage health rule evaluator for access groups, initiators, pools, arrays, and sources.
- **syslog**: [./syslog/README.md](./syslog/README.md) - Bounded UDP/TCP/TLS 1.2+ syslog listener supporting RFC 6587 octet-counting, RFC 5424/3164/raw parsing, and `ingestv1.Envelope` emission.
- **universalpack**: [./universalpack/README.md](./universalpack/README.md) - `zenvora/universal-profile-pack/v1` schema, detached and embedded Ed25519+SHA-256 signature verification, deterministic device fingerprint matching, and legacy storage-profile v1 adaptation.
- **vault**: [./vault/README.md](./vault/README.md) - Tenant-scoped `CredentialProvider`, strict `tenants/<tenant_id>/<secret_ref>` path builder, HashiCorp Vault KV v2 client, and `StaticDevProvider`.
- **winrm**: [./winrm/README.md](./winrm/README.md) - Windows host WinRM poller executing PowerShell CIM queries and emitting `winrm.cpu.utilization` and `winrm.memory.utilization` gauges.
