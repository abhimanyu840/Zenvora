# Phase 48 Architecture Decision Log (`ADR-001`..`ADR-016`) (`48-23`)

**Date:** 2026-12-16  
**Plan:** `48-09-PLAN.md` (Wave 6, Requirement `48-23`)  
**Baseline Commit:** `ad2a0f71b74470ecef59950d228b67ee1bd5d10f` (`ad2a0f7`)  
**Total ADRs Indexed:** `16` (`2` pre-existing: `ADR-001`..`ADR-002`; `14` authored in Phase 48: `ADR-003`..`ADR-016`)

---

## 1. Complete ADR Index

| ADR | File | Title | Requirements | Status (on disk) | Human Sign-Off | Runtime Rollout Phase | Key Open Risks / Notes |
|---|---|---|---|---|---|---|---|
| **ADR-001** | `docs/adr/ADR-001-saml-disposition.md` | SAML 2.0 SSO Disposition (`SEC-10`) | `SEC-10`, `G0-4` | Accepted (pending `VER-01`) | `[HUMAN REVIEW]` Pending | Existing (disabled `503`) | Hand-rolled XML-DSig verifier remains gated off (`saml_enabled=False`); replace with vetted library before enabling |
| **ADR-002** | `docs/adr/ADR-002-storage-module-architecture.md` | Vendor-Neutral Storage Module Architecture (`ST-01`) | `ST-01`, `D1–D9` | Accepted (pending Phase S0 `[HUMAN REVIEW]`) | `[HUMAN REVIEW]` Pending | Phases 43–47 (uncommitted on disk) | `00019_storage_module_s0.sql` pending review; real Hitachi array validation still pending (`ROADMAP.md:117`); doc text still cites legacy `Hummingbird` name |
| **ADR-003** | `docs/adr/ADR-003-operating-modes-and-migration-wedge.md` | Operating Modes & Coexist-to-Decommission Migration Wedge (`48-04`) | `48-04`, `D-01`–`D-05` | Accepted (architecture contract locked) | Pending `48-09` Task 3 | Phases 49–53 | Dual-write/shadow windows required before decommissioning incumbent tools |
| **ADR-004** | `docs/adr/ADR-004-collection-strategies-profile-packs-autodiscovery.md` | Collection Strategies, Universal Profile Packs & Site-Collector HA (`48-05`) | `48-05`, `D-01`, `D-02`, `D-04`, `D-05` | Accepted (architecture contract locked) | Pending `48-09` Task 3 | Phases 50–51 | Replaces modulo FNV-1a (`collectors/internal/shard/ring.go:7-18`) with consistent-hash ring in Phase 50 |
| **ADR-005** | `docs/adr/ADR-005-target-local-first-tco-architecture.md` | Target Local-First, TCO-Driven Architecture & `lite` Parity (`48-06`) | `48-06`, `D-05` | Accepted (architecture contract locked) | Pending `48-09` Task 3 | Phases 49–53 | Blocked on `QUEUE_BACKEND=lite` vs. `"none"` mismatch (`values-lite.yaml:12,23` vs. `sink.go:39-79`) |
| **ADR-006** | `docs/adr/ADR-006-canonical-entity-and-relationship-contracts.md` | Canonical Entity & Relationship Contracts (`48-07`, `48-08`) | `48-07`, `48-08` | Accepted (architecture contract locked) | Pending `48-09` Task 3 | Phases 49, 53 | Adds `discovered_staged` lifecycle state & L2/L3/SAN/app edge taxonomy without breaking existing `entities` table |
| **ADR-007** | `docs/adr/ADR-007-telemetry-and-network-flow-contracts.md` | Canonical Telemetry & Network Flow Contracts (`48-09`) | `48-09`, `D-02`, `D-05` | Accepted (Phase 48 architecture contract) | Pending `48-09` Task 3 | Phases 49–51 | `FlowRecord` (NetFlow/IPFIX/sFlow) and SNMP `GetBulk`/Trap/Syslog are contract-only until Phases 50–51 |
| **ADR-008** | `docs/adr/ADR-008-ingestion-envelope-and-delivery-semantics.md` | Canonical Ingestion Envelope & Delivery Semantics (`48-10`) | `48-10`, `D-05` | Accepted (Phase 48 architecture contract) | `[HUMAN REVIEW]` Pending (`tenant_id` derivation) | Phase 49 | Must keep payload `tenant_id` strictly subordinate to mTLS SAN / JWT / API token scope |
| **ADR-009** | `docs/adr/ADR-009-provenance-and-attribute-authority.md` | Multi-Instance Source Provenance & Attribute-Level Authority (`48-11`, `48-12`) | `48-11`, `48-12` | Accepted (architecture contract locked) | Pending `48-09` Task 3 | Phases 49, 53 | Requires `source_instance_id` backfill for existing `entity_source_records` rows (`00005_rca_resolution_enterprise.sql:18-28`) |
| **ADR-010** | `docs/adr/ADR-010-freshness-checkpoints-and-tombstones.md` | Cadence-Derived Freshness, Idempotent Checkpoints & Tombstones (`48-13`, `48-14`) | `48-13`, `48-14` | Accepted (architecture contract locked) | Pending `48-09` Task 3 | Phases 49, 53 | Tombstone ratio guard prevents mass-deletion incidents on partial API responses |
| **ADR-011** | `docs/adr/ADR-011-capability-based-connectors.md` | Capability-Based Connector Manifests (`48-15`) | `48-15` | Accepted (architecture contract locked) | Pending `48-09` Task 3 | Phase 53 | Enforces declared conditional capabilities (no silent unsupported claims) |
| **ADR-012** | `docs/adr/ADR-012-optional-cmdb-and-generic-inventory.md` | Optional CMDB & Read-Only Generic Inventory Adapters (`48-16`) | `48-16` | Accepted (architecture contract locked) | `[HUMAN REVIEW]` Pending (read-only allowlist) | Phases 49, 53 | Arbitrary SQL explicitly prohibited in `inventory-adapter.v1.schema.json` |
| **ADR-013** | `docs/adr/ADR-013-local-first-storage-tiering-and-lite-parity.md` | Local-First Storage Tiering, TCO Placement & `lite`-Mode Parity (`48-17`) | `48-17`, `D-05` | Accepted (Phase 48 architecture contract) | Pending `48-09` Task 3 | Phases 49–51 | **Verified Phase 49 bug:** `values-lite.yaml:12,23` / `_helpers.tpl:116-122` emit `QUEUE_BACKEND=lite` while `sink.go:39-79` expects `"kafka"` or `"none"` |
| **ADR-014** | `docs/adr/ADR-014-contract-versioning-and-compatibility.md` | Contract Versioning & N-2 Compatibility Policy (`48-20`) | `48-20` | Accepted (Phase 48 governance contract) | Pending `48-09` Task 3 | Phase 49 (CI checks) | Wire `tests/contracts/test_phase48_conformance.py` into Linux CI in Phase 49 |
| **ADR-015** | `docs/adr/ADR-015-universal-profile-packs-and-autodiscovery.md` | Universal Signed Profile Packs & Allowlisted Auto-Discovery (`48-09b`) | `48-09b`, `D-01`, `D-04` | Accepted (architecture contract locked) | `[HUMAN REVIEW]` Pending (Ed25519 + SSRF) | Phase 50 | Must define offline Ed25519 key rotation/revocation for air-gapped sites before Phase 50 launch |
| **ADR-016** | `docs/adr/ADR-016-deterministic-open-box-event-correlation.md` | Deterministic Open-Box Event Correlation & Enrichment (`48-10b`) | `48-10b`, `D-03` | Accepted (architecture contract locked) | Pending `48-09` Task 3 | Phase 52 | Prohibits `llm_enabled: true` in correlation rules; requires `original_payload` retention |

---

## 2. Summary Counts

- **Total ADRs:** `16` (`ADR-001`..`ADR-016`)
- **Pre-existing ADRs (pending prior human gates):** `2` (`ADR-001`, `ADR-002`)
- **New Phase 48 ADRs (architecture contract locked, pending `48-09` Task 3 sign-off):** `14` (`ADR-003`..`ADR-016`)
- **ADRs requiring explicit security `[HUMAN REVIEW]`:** `5` (`ADR-001`, `ADR-002`, `ADR-008`, `ADR-012`, `ADR-015`)
- **Superseded / Rejected ADRs:** `0`
