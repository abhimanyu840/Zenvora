# Storage Module Capacity Units & Unlimited Subscription Semantics

**Task:** `ST-06` (Phase 43 — Storage Module S0)  
**Spec:** [`ai-workspace/prompts/specs/04-storage-module.md`](../ai-workspace/prompts/specs/04-storage-module.md) §7.1, §7.2, §8.2, §10.1  
**Metrics Contract:** [`docs/storage-metrics-contract.md`](storage-metrics-contract.md)  
**Postgres Schema:** [`storage/postgres/migrations/00019_storage_module_s0.sql`](../storage/postgres/migrations/00019_storage_module_s0.sql)  
**Health Rules:** [`storage/rules/path-and-capacity.v1.yaml`](../storage/rules/path-and-capacity.v1.yaml)

---

## 1. Canonical Internal Representation

1. **Integer bytes everywhere in storage and ingestion:**
   - All capacity fields in Postgres (`storage_pools.raw_bytes`, `usable_bytes`, `used_bytes`, `free_bytes`, `virtual_alloc_bytes`, and `storage_volumes.size_bytes` in `storage/postgres/migrations/00019_storage_module_s0.sql:157-161,279`) are stored as non-negative `BIGINT` (`int64`, `CHECK (... >= 0)`).
   - In Go collector structs and JSON interchange, byte counts use `int64` (non-negative) or `uint64` where unsigned arithmetic is required.
   - ClickHouse `storage.pool.*_bytes` metrics (`docs/storage-metrics-contract.md:40-42`) emit canonical byte counts using the existing `metrics_samples` table (`Float64` `Gorilla, ZSTD(1)` for gauges, `UInt64` `Delta(8), ZSTD(1)` for counters).
2. **No pre-rounded values in backend/collector pipelines:**
   - Vendor payloads reported in `KiB`, `MiB`, `GiB`, `TiB`, `KB`, `MB`, `GB`, `TB`, or vendor-specific block sizes (e.g., 512-byte blocks) are converted to exact integer bytes at map time before storage or metric emission.
   - All ratios (`used_ratio`, `subscribed_ratio`) are computed from exact integer byte values before any rounding or formatting.
3. **Display units are strictly a UI presentation concern:**
   - Users toggle between binary (`GiB`, `TiB`) and decimal (`GB`, `TB`) in the Storage Capacity screen (`04-storage-module.md:397`) without altering stored data.

---

## 2. Binary (IEC) vs Decimal (SI) Unit Factors

| Family | Unit | Symbol | Exact Factor (bytes) | Power Expression |
|---|---|---|---|---|
| Binary (IEC) | Byte | `B` | `1` | `1024^0` |
| Binary (IEC) | Kibibyte | `KiB` | `1,024` | `1024^1` |
| Binary (IEC) | Mebibyte | `MiB` | `1,048,576` | `1024^2` |
| Binary (IEC) | Gibibyte | `GiB` | `1,073,741,824` | `1024^3` |
| Binary (IEC) | Tebibyte | `TiB` | `1,099,511,627,776` | `1024^4` |
| Binary (IEC) | Pebibyte | `PiB` | `1,125,899,906,842,624` | `1024^5` |
| Decimal (SI) | Byte | `B` | `1` | `1000^0` |
| Decimal (SI) | Kilobyte | `KB` | `1,000` | `1000^1` |
| Decimal (SI) | Megabyte | `MB` | `1,000,000` | `1000^2` |
| Decimal (SI) | Gigabyte | `GB` | `1,000,000,000` | `1000^3` |
| Decimal (SI) | Terabyte | `TB` | `1,000,000,000,000` | `1000^4` |
| Decimal (SI) | Petabyte | `PB` | `1,000,000,000,000,000` | `1000^5` |

> **Warning:** Never confuse `TiB` (`1024^4`) with `TB` (`1000^4`). A `1 TiB` pool is `1.099511627776 TB` (~9.95% larger in decimal TB). At `1 PiB`, the discrepancy is ~12.59%.

---

## 3. Rounding & Display Rules

1. **Integer rounding on ingest:** When converting fractional vendor capacity values to integer bytes, round to the nearest integer (`int(round(value * factor))`) and reject negative values (unless explicitly handled as a vendor sentinel such as `-1` for unlimited subscription — see Section 5).
2. **UI display formatting:**
   - Capacities: display **2 decimal places** by default for `TiB`/`TB`/`PiB`/`PB` and **1–2 decimal places** for `GiB`/`GB`/`MiB`/`MB` (e.g., `1.00 TiB`, `1024.00 GiB`, `1.10 TB`).
   - Percentages (derived from `0.0..1.0` ratios): multiply by `100.0` only at display time; show **1 decimal place** (e.g., `82.5%`).
   - Exact byte counts MUST remain available in tooltips and CSV exports alongside formatted unit columns.
3. **Comparison precision:** Health rule thresholds (`used_ratio >= 0.80`, `>= 0.90`) evaluate against the unrounded floating-point ratio derived from exact bytes so boundary values are never misclassified by display rounding.

---

## 4. `used_ratio` Calculation & Zero-Capacity Guard

```text
if usable_bytes is null or usable_bytes <= 0:
    used_ratio = null (do not emit storage.pool.used_ratio; do not divide by zero)
else:
    used_ratio = clamp(used_bytes / usable_bytes, 0.0, 1.0)
```

Rules:
- A zero-capacity or unreported pool (`usable_bytes == 0` or `null`) MUST return `null`/`None` and MUST NOT produce `NaN`, `Inf`, or a `ZeroDivisionError`.
- Negative `used_bytes` values are invalid data and MUST be rejected at validation time (Postgres enforces `CHECK (used_bytes IS NULL OR used_bytes >= 0)`).
- Values slightly above `1.0` due to transient metadata overhead are clamped to `1.0` for `used_ratio`, while raw `used_bytes` and `usable_bytes` remain unmodified.

---

## 5. Unlimited Subscription Semantics (`subscription_unlimited`)

Several vendors (notably **Hitachi Configuration Manager** `virtualVolumeCapacityRate = -1`, per spec §10.1 `04-storage-module.md:336`) represent "no thin-provisioning subscription limit" with a negative sentinel value such as `-1`.

### Canonical Rule

| Neutral Field | Type | Storage Column (`00019_storage_module_s0.sql`) | Meaning |
|---|---|---|---|
| `subscription_unlimited` | `bool` | `storage_pools.is_unlimited` (`BOOLEAN NOT NULL DEFAULT false`) | `true` when the vendor configures no upper bound on virtual allocation (e.g., Hitachi `-1`). |
| `subscription_limit` | `float64 \| null` | `storage_pools.subscription_limit` (`DOUBLE PRECISION`) | Configured ratio limit when `subscription_unlimited == false`; `null` when unlimited. |
| `subscribed_ratio` | `float64 \| null` | ClickHouse `storage.pool.subscribed_ratio` | `virtual_alloc_bytes / usable_bytes` when computable and finite; `null`/omitted if `usable_bytes <= 0` or vendor reports only the `-1` sentinel with no virtual allocation byte count. |

### Normalization Contract

1. **Detecting Hitachi `-1` sentinel:**
   - If vendor `virtualVolumeCapacityRate == -1`:
     - Set `subscription_unlimited = true`.
     - Set `subscription_limit = null`.
     - **Never** emit `-1`, `-1.0`, or `-100%` as `subscribed_ratio` or `used_ratio`.
2. **Rule evaluation guard:**
   - The `pool.oversubscribed` rule (`storage/rules/path-and-capacity.v1.yaml`) MUST guard with `!subscription_unlimited`.
   - When `subscription_unlimited == true`, `pool.oversubscribed` evaluates to `false` (skipped/not applicable) regardless of `virtual_alloc_bytes` or `subscribed_ratio`.
3. **UI display:**
   - Display `Unlimited` (never `-1%` or `N/A%`) for the subscription limit badge when `subscription_unlimited == true`.

---

## 6. Reference Conversion Test Table

| Input Value | Input Unit | Exact Bytes (`int64`) | Equivalent Binary | Equivalent Decimal | Notes |
|---|---|---|---|---|---|
| `1` | `KiB` | `1,024` | `1 KiB` | `1.024 KB` | Exact IEC base step |
| `1` | `KB` | `1,000` | `0.9765625 KiB` | `1 KB` | Exact SI base step |
| `1` | `MiB` | `1,048,576` | `1,024 KiB` | `1.048576 MB` | `1024^2` |
| `1` | `GiB` | `1,073,741,824` | `1,024 MiB` | `1.073741824 GB` | `1024^3` |
| `1` | `TiB` | `1,099,511,627,776` | `1,024 GiB` | `1.099511627776 TB` | Canonical parity check |
| `1` | `TB` | `1,000,000,000,000` | `931.3225746154785 GiB` | `1 TB` | `1000^4` |
| `1` | `PiB` | `1,125,899,906,842,624` | `1,024 TiB` | `1.125899906842624 PB` | `1024^5` |
| `1` | `PB` | `1,000,000,000,000,000` | `909.4947017729282 TiB` | `1 PB` | `1000^5` |
| `used=800 GiB`, `usable=1 TiB` | ratio | — | — | — | `used_ratio = 0.78125` (below `0.80` warn) |
| `used=879,609,302,221`, `usable=1 TiB` | ratio | — | — | — | `used_ratio ≈ 0.800000000000` (triggers `pool.used_high` warning) |
| `used=0`, `usable=0` | ratio | — | — | — | `used_ratio = null` (zero-capacity guard) |
| `virtualVolumeCapacityRate=-1` | Hitachi sentinel | — | — | — | `subscription_unlimited = true`, `subscription_limit = null`, skips `pool.oversubscribed` |
