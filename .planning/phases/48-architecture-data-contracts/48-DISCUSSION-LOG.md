# Phase 48: Canonical Architecture, Versioned Data Contracts & Conformance Foundation - Discussion Log

> **Audit trail only.** Do not use as input to planning, research, or execution agents.
> Decisions are captured in `48-CONTEXT.md` — this log preserves the alternatives considered during `/grill-me`.

**Date:** 2026-12-16
**Phase:** 48-architecture-data-contracts
**Areas discussed:** Replacement Strategy, Universal Profile Packs, Network Flows & Traps/Syslog, Deterministic Open-Box Correlation, Auto-Discovery, TCO & `lite` Parity, Deliverable Packaging

---

## 1. Replacement Strategy vs. `05`/`06` Coexistence Principle

- **Context:** `05-HUMMINGBIRD-EXISTING-PROBLEMS.md` §1 framed Hummingbird as coexisting without forcing replacement, while the user wants to replace ScienceLogic SL1, LogicMonitor, IBM SevOne, BigPanda, and Moogsoft at lower cost.
- **User's choice:** Frame Hummingbird as **"Coexist Day 1 → Decommission Day 2"**, supporting greenfield standalone, non-disruptive aggregation, and domain-by-domain replacement of all 5 tools.

## 2. Universal Profile Packs (SL1 PowerPacks & LogicMonitor DataSources)

| Option | Description | Selected |
|---|---|---|
| Generalize into Universal Profile Packs | Generalize `storage_profile_packs` in Phase 48 (SNMP tables + REST/Redfish + SSH/WinRM + health rules), keeping `storage-profile.v1` compatible | ✓ |
| Keep packs storage-only | Keep Profile Packs restricted to Storage REST; handle SNMP/SSH/WinRM via separate static configs | |
| SNMP + REST only | Define Universal Profile Pack contract in Phase 48, deferring SSH/WinRM packs | |

**User's choice:** Generalize into Universal Profile Packs in Phase 48 while keeping `storage_profile_packs` / `storage-profile.v1` compatible (`D-01`).

## 3. Network Flows, Traps/Syslog & High-Frequency SNMP (IBM SevOne)

| Option | Description | Selected |
|---|---|---|
| Full Network & Flow contracts in Phase 48 | Add 1st-class `FlowRecord` (NetFlow v9/IPFIX/sFlow), SNMP Trap/Syslog Site-Collector listeners, and sub-minute SNMP `GetBulk` | ✓ |
| Defer NetFlow/IPFIX/sFlow | Include SNMP `GetBulk` + Traps + Syslog in Phase 48, deferring `FlowRecord` | |
| Defer all network/flow contracts | Keep Phase 48 strictly to metrics/logs/events/alerts as originally drafted | |

**User's choice:** Edit Phase 48 contracts to add 1st-class `FlowRecord`, SNMP Trap/Syslog listeners, and sub-minute SNMP `GetBulk` (`D-02`).

## 4. Event Correlation (BigPanda & Moogsoft) vs. No-AI Rule

| Option | Description | Selected |
|---|---|---|
| Deterministic Open-Box Event Correlation | Add 3rd-party alert ingestion, fingerprint dedup, CMDB/tag enrichment, storm suppression, and transparent tag+topology+time rules while keeping LLMs/ML deferred | ✓ |
| Include NLP/ML clustering | Also bring statistical/ML text-similarity clustering into Phase 48 | |
| Passive alert storage only | Defer Open-Box correlation & enrichment rules to a later phase | |

**User's choice:** Add Deterministic Open-Box Event Correlation contracts to Phase 48 while keeping LLMs/ML deferred (`D-03`).

## 5. Site-Collector Auto-Discovery & Topology Discovery

| Option | Description | Selected |
|---|---|---|
| Allowlisted Auto-Discovery Contract | Add CIDR/seed scans, `sysObjectID`/API pack matching, L2/L3/SAN edge discovery (`LLDP`/`CDP`/`ARP`/`BGP`/`WWPN`), and `staged` vs `auto-enroll` policy | ✓ |
| Manual/CSV/CMDB only | Defer active subnet/seed auto-discovery contracts | |
| Unstaged auto-enroll | Auto-enroll every discovered IP immediately without approval queue or allowlist | |

**User's choice:** Add Site-Collector Auto-Discovery & Topology Discovery Contract with allowlists and `staged` vs `auto-enroll` policy (`D-04`).

## 6. TCO-First Architecture & Single-Node `lite` Parity

| Option | Description | Selected |
|---|---|---|
| TCO-first + `lite` parity | Single-binary Go Site Collector (edge 1m flow/trap pre-aggregation + consistent-hash HA), ClickHouse `ZSTD`+rollups+SeaweedFS cold tiering, and 100% contract parity on `lite` mode | ✓ |
| Multi-node Kafka only | Drop single-node `lite` contract parity requirement | |
| Raw WAN forwarding only | Send 100% raw unaggregated NetFlow/Traps over WAN with no edge pre-aggregation | |

**User's choice:** Bake TCO-first architecture and 100% `lite` mode parity into Phase 48 (`D-05`).

## 7. Deliverable Packaging

| Option | Description | Selected |
|---|---|---|
| In-place spec edits + 9 wave plans + queued Phases 49–53 | Edit `05` & `06` in-place, write `competitor-replacement-research.md`, consolidate Phase 48 into 9 wave-parallelized `PLAN.md` files, and queue runtime Phases 49–53 | ✓ |
| 23+ 1:1 granular plans | Generate 23+ 1:1 `PLAN.md` files matching every sub-number in `06` | |
| Separate addendum doc | Keep `05` & `06` untouched and write a separate `07` addendum | |

**User's choice:** Edit `05` & `06` in-place, write research report, generate 9 wave-parallelized Phase 48 plans, and queue Phases 49–53 in `ROADMAP.md` (`D-06`).
