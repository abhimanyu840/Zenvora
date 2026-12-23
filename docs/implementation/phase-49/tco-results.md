# Zenvora Phase 57 TCO Comparison Report

- **Schema Version:** `1.0`
- **Assumptions Date:** `2026-12-24`
- **Currency:** `USD`
- **Formula:** `TCO_monthly = licensing + hardware + storage + WAN + operations`
- **Notice:** No fabricated competitor list prices are used. Vendors without public rate cards display `1x` (parity) and `5x` breakeven `$/host/month` thresholds against Zenvora TCO.

## Measured Benchmark Inputs

- **ClickHouse Compression Ratio:** `8.0374x` (`ch_bench (LIVE_COMPOSE, ZSTD(1), LOCAL_INTEGRATION_TESTED)`)
  - Codec: `ZSTD(1)`, Mode: `LIVE_COMPOSE`, Rows: `10000`, Insert rows/s: `14483.884867599187`, Query p95 ms: `213.268`, Label: `LOCAL_INTEGRATION_TESTED`
- **WAN Byte-Reduction Ratio:** `8.7278x` (`wan_bench (CONTRACT_TESTED)`)
  - Corpus: `100000` flows / `10000` traps, Tuple collapse: `1.01x`, Encoding overhead: `3.58x`, Gzip wire: `8.61x`, End-to-end: `8.73x`, Clear/recovery pairs: `1000/1000`, Label: `CONTRACT_TESTED`, `tc netem`: `DEFERRED_TO_REAL_SERVER_VALIDATION`
- **Scale Report:** Mode `burst`, Step `0.5`, Hosts `100`, Accepted samples `200000`, Sustained RPS `346003.99980623776`, Outcome `PASS`, Environment `LOCAL_WINDOWS_PODMAN`, Label: `LOAD_TESTED`

## Modeled Signal Volumes (Not Load-Generated Locally)

| Signal | MB/host/day (Modeled) | Hot Retention (days) | Cold Retention (days) |
| --- | ---: | ---: | ---: |
| Metrics (raw) | 12 | 30 | 365 (rollups) |
| Logs | 50 | 14 | — |
| Events | 5 | 90 | — |
| Traces | 25 | 7 | — |
| Flows | 40 | 7 | 180 (distributed) |

## Comparison Tables by Profile and Host Tier

### Profile: `distributed` — 50 hosts

Zenvora sizing: `13` vCPU, `34` GiB RAM, `12.20` GB NVMe, `43.74` GB object storage, `6.71` GB/mo WAN egress, `0.25` FTE.

| Vendor | Confidence | Source Date | Licensing | Hardware | Storage | WAN | Operations | Total $/mo | $/host/mo | Multiple vs Zenvora | Breakeven 1x ($/host/mo) | Breakeven 5x ($/host/mo) |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Zenvora | `ESTIMATED` | 2026-12-24 | $0.00 | $526.00 | $2.47 | $0.34 | $3,333.33 | $3,862.14 | $77.24 | 1.00x | — | — |
| BigPanda | `UNKNOWN` | 2026-12-16 | — | — | — | — | — | — | — | — | $77.24 | $386.21 |
| IBM SevOne | `UNKNOWN` | 2026-12-16 | — | — | — | — | — | — | — | — | $77.24 | $386.21 |
| LogicMonitor | `PUBLICLY_VERIFIED` | 2026-12-16 | $1,725.00 | $0.00 | $0.00 | $0.00 | $0.00 | $1,725.00 | $34.50 | 0.45x | — | — |
| Moogsoft | `UNKNOWN` | 2026-12-16 | — | — | — | — | — | — | — | — | $77.24 | $386.21 |
| ScienceLogic SL1 | `ESTIMATED` | 2026-12-16 | — | — | — | — | — | — | — | — | $77.24 | $386.21 |

### Profile: `distributed` — 1,000 hosts

Zenvora sizing: `20` vCPU, `64` GiB RAM, `244.07` GB NVMe, `874.81` GB object storage, `134.27` GB/mo WAN egress, `0.5` FTE.

| Vendor | Confidence | Source Date | Licensing | Hardware | Storage | WAN | Operations | Total $/mo | $/host/mo | Multiple vs Zenvora | Breakeven 1x ($/host/mo) | Breakeven 5x ($/host/mo) |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Zenvora | `ESTIMATED` | 2026-12-24 | $0.00 | $856.00 | $49.41 | $6.71 | $6,666.67 | $7,578.79 | $7.58 | 1.00x | — | — |
| BigPanda | `UNKNOWN` | 2026-12-16 | — | — | — | — | — | — | — | — | $7.58 | $37.89 |
| IBM SevOne | `UNKNOWN` | 2026-12-16 | — | — | — | — | — | — | — | — | $7.58 | $37.89 |
| LogicMonitor | `PUBLICLY_VERIFIED` | 2026-12-16 | $34,500.00 | $0.00 | $0.00 | $0.00 | $0.00 | $34,500.00 | $34.50 | 4.55x | — | — |
| Moogsoft | `UNKNOWN` | 2026-12-16 | — | — | — | — | — | — | — | — | $7.58 | $37.89 |
| ScienceLogic SL1 | `ESTIMATED` | 2026-12-16 | — | — | — | — | — | — | — | — | $7.58 | $37.89 |

### Profile: `distributed` — 10,000 hosts

Zenvora sizing: `92` vCPU, `352` GiB RAM, `2440.73` GB NVMe, `8748.13` GB object storage, `1342.70` GB/mo WAN egress, `1.5` FTE.

| Vendor | Confidence | Source Date | Licensing | Hardware | Storage | WAN | Operations | Total $/mo | $/host/mo | Multiple vs Zenvora | Breakeven 1x ($/host/mo) | Breakeven 5x ($/host/mo) |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Zenvora | `ESTIMATED` | 2026-12-24 | $0.00 | $4,168.00 | $494.09 | $67.13 | $20,000.00 | $24,729.22 | $2.47 | 1.00x | — | — |
| BigPanda | `UNKNOWN` | 2026-12-16 | — | — | — | — | — | — | — | — | $2.47 | $12.36 |
| IBM SevOne | `UNKNOWN` | 2026-12-16 | — | — | — | — | — | — | — | — | $2.47 | $12.36 |
| LogicMonitor | `PUBLICLY_VERIFIED` | 2026-12-16 | $345,000.00 | $0.00 | $0.00 | $0.00 | $0.00 | $345,000.00 | $34.50 | 13.95x | — | — |
| Moogsoft | `UNKNOWN` | 2026-12-16 | — | — | — | — | — | — | — | — | $2.47 | $12.36 |
| ScienceLogic SL1 | `ESTIMATED` | 2026-12-16 | — | — | — | — | — | — | — | — | $2.47 | $12.36 |

### Profile: `lite` — 50 hosts

Zenvora sizing: `5` vCPU, `9` GiB RAM, `12.20` GB NVMe, `0.00` GB object storage, `6.71` GB/mo WAN egress, `0.25` FTE.

| Vendor | Confidence | Source Date | Licensing | Hardware | Storage | WAN | Operations | Total $/mo | $/host/mo | Multiple vs Zenvora | Breakeven 1x ($/host/mo) | Breakeven 5x ($/host/mo) |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Zenvora | `ESTIMATED` | 2026-12-24 | $0.00 | $186.00 | $1.46 | $0.34 | $3,333.33 | $3,521.13 | $70.42 | 1.00x | — | — |
| BigPanda | `UNKNOWN` | 2026-12-16 | — | — | — | — | — | — | — | — | $70.42 | $352.11 |
| IBM SevOne | `UNKNOWN` | 2026-12-16 | — | — | — | — | — | — | — | — | $70.42 | $352.11 |
| LogicMonitor | `PUBLICLY_VERIFIED` | 2026-12-16 | $1,725.00 | $0.00 | $0.00 | $0.00 | $0.00 | $1,725.00 | $34.50 | 0.49x | — | — |
| Moogsoft | `UNKNOWN` | 2026-12-16 | — | — | — | — | — | — | — | — | $70.42 | $352.11 |
| ScienceLogic SL1 | `ESTIMATED` | 2026-12-16 | — | — | — | — | — | — | — | — | $70.42 | $352.11 |

### Profile: `lite` — 1,000 hosts

Zenvora sizing: `8` vCPU, `24` GiB RAM, `244.07` GB NVMe, `0.00` GB object storage, `134.27` GB/mo WAN egress, `0.5` FTE.

| Vendor | Confidence | Source Date | Licensing | Hardware | Storage | WAN | Operations | Total $/mo | $/host/mo | Multiple vs Zenvora | Breakeven 1x ($/host/mo) | Breakeven 5x ($/host/mo) |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Zenvora | `ESTIMATED` | 2026-12-24 | $0.00 | $336.00 | $29.29 | $6.71 | $6,666.67 | $7,038.67 | $7.04 | 1.00x | — | — |
| BigPanda | `UNKNOWN` | 2026-12-16 | — | — | — | — | — | — | — | — | $7.04 | $35.19 |
| IBM SevOne | `UNKNOWN` | 2026-12-16 | — | — | — | — | — | — | — | — | $7.04 | $35.19 |
| LogicMonitor | `PUBLICLY_VERIFIED` | 2026-12-16 | $34,500.00 | $0.00 | $0.00 | $0.00 | $0.00 | $34,500.00 | $34.50 | 4.90x | — | — |
| Moogsoft | `UNKNOWN` | 2026-12-16 | — | — | — | — | — | — | — | — | $7.04 | $35.19 |
| ScienceLogic SL1 | `ESTIMATED` | 2026-12-16 | — | — | — | — | — | — | — | — | $7.04 | $35.19 |

### Profile: `lite` — 10,000 hosts

Zenvora sizing: `44` vCPU, `168` GiB RAM, `2440.73` GB NVMe, `0.00` GB object storage, `1342.70` GB/mo WAN egress, `1.5` FTE.

| Vendor | Confidence | Source Date | Licensing | Hardware | Storage | WAN | Operations | Total $/mo | $/host/mo | Multiple vs Zenvora | Breakeven 1x ($/host/mo) | Breakeven 5x ($/host/mo) |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Zenvora | `ESTIMATED` | 2026-12-24 | $0.00 | $1,992.00 | $292.89 | $67.13 | $20,000.00 | $22,352.02 | $2.24 | 1.00x | — | — |
| BigPanda | `UNKNOWN` | 2026-12-16 | — | — | — | — | — | — | — | — | $2.24 | $11.18 |
| IBM SevOne | `UNKNOWN` | 2026-12-16 | — | — | — | — | — | — | — | — | $2.24 | $11.18 |
| LogicMonitor | `PUBLICLY_VERIFIED` | 2026-12-16 | $345,000.00 | $0.00 | $0.00 | $0.00 | $0.00 | $345,000.00 | $34.50 | 15.43x | — | — |
| Moogsoft | `UNKNOWN` | 2026-12-16 | — | — | — | — | — | — | — | — | $2.24 | $11.18 |
| ScienceLogic SL1 | `ESTIMATED` | 2026-12-16 | — | — | — | — | — | — | — | — | $2.24 | $11.18 |

## Competitor Pricing Provenance & Caveats

| Vendor | Confidence | Source Date | Source | Notes |
| --- | --- | --- | --- | --- |
| LogicMonitor | `PUBLICLY_VERIFIED` | 2026-12-16 | `ai-workspace/competitor-replacement-research.md` | Public HU list range $16.00-$53.00/HU/mo across tiers (PaaS billed at ~7 HUs). Baseline row uses midpoint ($34.50/host/mo, licensing-only SaaS floor). |
| ScienceLogic SL1 | `ESTIMATED` | 2026-12-16 | `ai-workspace/competitor-replacement-research.md` | Per-device/node monthly subscription with separate automation/AI tiers; no public rate card. Breakeven thresholds emitted instead of guessed pricing. |
| IBM SevOne | `UNKNOWN` | 2026-12-16 | `ai-workspace/competitor-replacement-research.md` | Custom enterprise capex/opex per object/interface and flow GB/hr; no public rate card. Compare private quote against 1x/5x breakeven thresholds. |
| BigPanda | `UNKNOWN` | 2026-12-16 | `ai-workspace/competitor-replacement-research.md` | Annual SaaS subscription tiered by event/alert ingestion volume; no public rate card. Compare private quote against 1x/5x breakeven thresholds. |
| Moogsoft | `UNKNOWN` | 2026-12-16 | `ai-workspace/competitor-replacement-research.md` | Event-volume / Dell APEX enterprise packaging; no public rate card. Compare private quote against 1x/5x breakeven thresholds. |

## Zenvora Unit Cost Assumptions

| Cost Key | Value (USD) | Confidence | Source Date | Citation |
| --- | ---: | --- | --- | --- |
| `vcpu_monthly_usd` | 30.0000 | `ESTIMATED` | 2026-12-24 | `internal_assumption` |
| `ram_gb_monthly_usd` | 4.0000 | `ESTIMATED` | 2026-12-24 | `internal_assumption` |
| `nvme_gb_monthly_usd` | 0.1200 | `ESTIMATED` | 2026-12-24 | `internal_assumption` |
| `object_gb_monthly_usd` | 0.0230 | `ESTIMATED` | 2026-12-24 | `internal_assumption` |
| `wan_egress_gb_usd` | 0.0500 | `ESTIMATED` | 2026-12-24 | `internal_assumption` |
| `fte_annual_loaded_usd` | 160000.0000 | `ESTIMATED` | 2026-12-24 | `internal_assumption` |
