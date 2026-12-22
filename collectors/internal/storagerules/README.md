# storagerules

## Overview

Implements deterministic storage health rule evaluation matching `storage/rules/path-and-capacity.v1.yaml` (OneView parity) for access groups, initiators, storage pools, arrays, and collector sources.

File: [evaluator.go](./evaluator.go).

## Interface

- **State & Severity Constants:**
  - `StateFiring = "firing"` `[evaluator.go:StateFiring]`
  - `SeverityInfo = "info"`, `SeverityWarning = "warning"`, `SeverityCritical = "critical"` `[evaluator.go:SeverityInfo]`
- **Rule ID Constants:**
  - `RulePathSingle = "path.single"`, `RulePathReduced = "path.reduced"`, `RulePathDown = "path.down"`, `RuleInitiatorLoggedOut = "initiator.logged_out"`, `RuleAccessMasked = "access.masked"`, `RuleAccessNoInitiator = "access.no_initiator"` `[evaluator.go:RulePathSingle]`
  - `RulePoolUsedHigh = "pool.used_high"`, `RulePoolOversubscribed = "pool.oversubscribed"`, `RulePoolFullSoon = "pool.full_soon"` `[evaluator.go:RulePoolUsedHigh]`
  - `RuleArrayUnreachable = "array.unreachable"`, `RuleCredentialError = "credential.error"`, `RuleCollectionStale = "collection.stale"` `[evaluator.go:RuleArrayUnreachable]`
- **Default Threshold Constants:**
  - `DefaultPoolUsedWarnRatio = 0.80`, `DefaultPoolUsedCritRatio = 0.90`, `DefaultDaysToFullWarning = 30.0`, `DefaultConsecutiveUnreachablePolls = 3`, `DefaultStaleMultiplier = int64(3)` `[evaluator.go:DefaultPoolUsedWarnRatio]`
- **Snapshot & Output Types:**
  - `Finding` (`RuleID`, `EntityKind`, `EntityID`, `Severity`, `State`, `Reason`, `Evidence`) `[evaluator.go:Finding]`
  - `InitiatorSnapshot`, `AccessGroupSnapshot`, `PoolSnapshot`, `ArraySnapshot`, `SourceSnapshot` `[evaluator.go:InitiatorSnapshot]`
- **Evaluator Functions:**
  - `EvaluateAccessGroup(g AccessGroupSnapshot) []Finding` `[evaluator.go:EvaluateAccessGroup]`
  - `EvaluatePool(p PoolSnapshot) []Finding` `[evaluator.go:EvaluatePool]`
  - `EvaluateArray(a ArraySnapshot) []Finding` `[evaluator.go:EvaluateArray]`
  - `EvaluateSource(s SourceSnapshot) []Finding` `[evaluator.go:EvaluateSource]`

## Invariants

- **Hitachi default empty host group 0 exclusion:** `EvaluateAccessGroup` suppresses `access.masked` when `Vendor` equals `"hitachi"` (trimmed, case-insensitive), `GroupNumber == 0`, and `InitiatorCount == 0` `[evaluator.go:isHitachiDefaultEmptyHostGroup0]`.
- **Initiator identity fallback:** `initiator.logged_out` fires for registered, logged-out initiators using `InitiatorID` or falling back to `InitiatorAddr` when empty `[evaluator.go:EvaluateAccessGroup]`.
- **Unlimited pool exclusion:** `EvaluatePool` skips `pool.oversubscribed` when `IsUnlimited` is `true`, `SubscribedRate < 0`, or `SubscriptionLimit <= 0` `[evaluator.go:EvaluatePool]`.
- **Ratio clamping:** `clampRatio` clamps utilization ratios to `[0, 1]` and maps `NaN` or negative values to `0` `[evaluator.go:clampRatio]`.
- **Pool full-soon projection:** `pool.full_soon` evaluates only when `GrowthBytesPerDay > 0`, preferring `EstimatedDaysToFull` when non-nil and otherwise computing `FreeBytes / GrowthBytesPerDay` if `UsableBytes > 0 && FreeBytes >= 0`; fires when `0 <= daysToFull <= 30.0` `[evaluator.go:EvaluatePool]`.
- **Source field inheritance:** `EvaluateSource` populates missing `arr.SourceID` and `arr.LastSuccessAt` from `s` before calling `EvaluateArray`, fires `credential.error` only when `PollState == "credential_error"`, and fires `collection.stale` when `PollIntervalSec > 0 && SecondsSinceLastSuccess > PollIntervalSec * 3` `[evaluator.go:EvaluateSource]`.

## Side Effects

None.

## Verification

- Windows (PowerShell): `cd collectors; go test ./...`
- Linux/CI: `cd collectors && go test ./...`
