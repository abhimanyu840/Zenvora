---
phase: 48-architecture-data-contracts
plan: "02"
subsystem: architecture
tags:
  - adr
  - operating-modes
  - collection-strategies
  - lite-parity
  - tco
requires:
  - 48-01
provides:
  - ADR-003 (operating modes & Coexist-to-Decommission migration wedge)
  - ADR-004 (3 collection strategies, universal profile packs, site-collector HA)
  - ADR-005 (target local-first TCO architecture & 100% lite parity)
  - docs/architecture/phase-48/{operating-modes,collection-strategies,target-architecture}.md
affects:
  - 48-03..48-09
  - phases-49-53
tech-stack:
  added: []
  patterns:
    - Coexist Day 1 -> Decommission Day 2 migration wedge
    - Consistent-hash ring upgrade plan for collectors/internal/shard/ring.go:17
    - standard (Kafka KRaft) vs. lite (no Kafka) contract parity
key-files:
  created:
    - docs/adr/ADR-003-operating-modes-and-migration-wedge.md
    - docs/adr/ADR-004-collection-strategies-profile-packs-autodiscovery.md
    - docs/adr/ADR-005-target-local-first-tco-architecture.md
    - docs/architecture/phase-48/operating-modes.md
    - docs/architecture/phase-48/collection-strategies.md
    - docs/architecture/phase-48/target-architecture.md
  modified: []
decisions:
  - "Lock Standalone, Aggregation, and Coexist Day 1 -> Decommission Day 2 modes on one canonical PG+CH store across SL1, LogicMonitor, SevOne, BigPanda, and Moogsoft (ADR-003)"
  - "Lock 3 collection strategies with zero duplicate host agents: Rust Host Agent (agent/crates/), Agentless runtime (collectors/internal/), and single-binary Go Site Collector reusing sitebuf + storagepacks + consistent-hash ring upgrade (ADR-004)"
  - "Mandate 100% contract parity across standard (Kafka KRaft) and lite (no Kafka) deployments, authenticated tenant derivation, tiered CH+SeaweedFS storage, and zero sync vendor API calls on UI reads (ADR-005)"
status: complete
---

# Phase 48 Plan 02: Operating Modes, Collection Strategies & Target Architecture Summary

Authored `ADR-003`, `ADR-004`, `ADR-005` and the three matching architecture specs (`operating-modes.md`, `collection-strategies.md`, `target-architecture.md`) using live Wave 1 repository paths (`proto/zenvora/ingest/v1/`, `zenvora_migrator`/`zenvora_app`, `deploy/helm/zenvora/`).

## Deliverables Created

| File | Lines | Purpose |
|---|---:|---|
| [ADR-003-operating-modes-and-migration-wedge.md](../../../docs/adr/ADR-003-operating-modes-and-migration-wedge.md) | 39 | Standalone, Aggregation & Coexist→Decommission ADR (`48-04`) |
| [ADR-004-collection-strategies-profile-packs-autodiscovery.md](../../../docs/adr/ADR-004-collection-strategies-profile-packs-autodiscovery.md) | 44 | 3 collection strategies, Universal Packs, listeners & HA ADR (`48-05`) |
| [ADR-005-target-local-first-tco-architecture.md](../../../docs/adr/ADR-005-target-local-first-tco-architecture.md) | 41 | Local-first TCO, tiered storage & `lite` parity ADR (`48-06`) |
| [operating-modes.md](../../../docs/architecture/phase-48/operating-modes.md) | 101 | Mermaid diagrams, mode matrix, 5-competitor wedge, dedup & history preservation |
| [collection-strategies.md](../../../docs/architecture/phase-48/collection-strategies.md) | 84 | Responsibility matrix, OS/protocol matrix (`verified`/`planned`/`unsupported`), sequences |
| [target-architecture.md](../../../docs/architecture/phase-48/target-architecture.md) | 130 | Deployment/data-flow/trust Mermaid diagrams, component ownership table, `lite` parity checklist |

## Key Decisions Locked

1. **ADR-003 (`48-04`):** Single canonical PostgreSQL+ClickHouse model supports Standalone, Aggregation, and Coexist Day 1 → Decommission Day 2 across ScienceLogic SL1, LogicMonitor, IBM SevOne, BigPanda, and Moogsoft with dual-source dedup and full local history retention post-retirement.
2. **ADR-004 (`48-05`):** Exactly three collection strategies (one Universal Rust Host Agent in `agent/crates/`, Go Agentless runtime in `collectors/internal/`, and single-binary Go Site Collector reusing `sitebuf` `64 MiB`/`4 MiB`, `storagepacks` generalized to `universal-profile-pack.v1`, planned Trap/Syslog/NetFlow-IPFIX/sFlow listeners, optional edge 1m pre-aggregation, and consistent-hash ring upgrading `collectors/internal/shard/ring.go:17`).
3. **ADR-005 (`48-06`):** 100% contract parity between `standard` (`values.yaml`, Kafka KRaft) and `lite` (`values-lite.yaml`, no Kafka direct durable writer), authenticated `tenant_id` derivation (`zenvora_app` `NOBYPASSRLS`), hot/warm ClickHouse `Gorilla`/`Delta`+`ZSTD(1)` + planned SeaweedFS cold tiering, and zero synchronous vendor API calls on normal UI reads.

## Deviations from Plan

None — plan executed as written. Per parent orchestrator instruction, no runtime files were modified and no `git commit` was run.

## Verification

- `Test-Path` and line counts verified for all 6 deliverable files via PowerShell.
- No runtime tests executed (documentation/ADR-only plan).

## Self-Check: PASSED
