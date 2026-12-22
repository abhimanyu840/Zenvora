# Universal Telemetry Mapper

## Overview

Shared Go library (`github.com/abhimanyu840/Zenvora/mapper`, `package mapper`) that validates declarative JSON mapping profiles, evaluates extraction rules using `tidwall/gjson` and sandboxed `cel-go`, and flattens profile-less generic JSON pushes into protobuf `ingestv1.MetricSample` slices grouped by `host_id`. Consumed by `gateway/` and `collectors/`.

## Interface

- **Profile & validation (`profile.go`):**
  - Constants: `DefaultMaxLabels = 16`, `DefaultMaxValueBytes = 128`, `MinValueBytes = 16`, `MaxRulesPerProfile = 128`, `MaxItemsPerPayload = 10_000`, `MaxRequestBodyBytes = 64 * 1024`, `DefaultHostID = "universal-telemetry"`, `MetricKindGauge = "gauge"`, `MetricKindCounter = "counter"`.
  - Types: `AuthConfig`, `PaginationConfig`, `MappingRule`, `LabelBudget`, `Profile`.
  - `(LabelBudget).Normalize() LabelBudget` — clamps label budget to safe bounds.
  - `(Profile).Validate() (Profile, error)` — validates rule count, HTTP method (`GET`/`POST`), body cap/method rule, metric names, expressions, and kinds; returns normalized copy.
- **Compiled rule engine (`engine.go`):**
  - `CompiledProfile` + `CompileProfile(p Profile) (*CompiledProfile, error)` — validates profile and precompiles non-path CEL expressions with `defaultCELCostLimit = 10_000` and `cel.ParserRecursionLimit(32)`.
  - `(*CompiledProfile).Evaluate(rawJSON []byte, defaultHostID string, now time.Time) (map[string][]*ingestv1.MetricSample, []string, error)` — extracts metric samples grouped by `host_id` and collects non-fatal item warnings.
  - Custom CEL function: `parse_iso_duration_ms(string) -> double` (`engine.go:81-99`, regex `^PT(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?$`).
- **Generic JSON flattener (`flatten.go`):**
  - `FlattenGenericJSON(rawJSON []byte, defaultHostID string, now time.Time) (map[string][]*ingestv1.MetricSample, []string, error)` — supports (1) top-level sample array `[...]`, (2) batch object with `samples` and/or nested `metrics` map (booleans mapped to `1`/`0`), and (3) single sample object `{"metric"|"metric_name"|"name", "value", ...}`.

## Invariants

- **Bounded resources:**
  - `LabelBudget.Normalize` caps `max_labels` to `[1, 16]` (default `16`) and `max_value_bytes` to `[16, 128]` (default `128`).
  - `maxLabelKeyBytes = 64` (`engine.go:25`); unit strings are capped at 32 bytes (`engine.go:404`); sanitized metric names are trimmed of `._-` and capped at 128 bytes (`profile.go:156-159`).
  - `MaxRulesPerProfile = 128`; `MaxItemsPerPayload = 10_000` (excess items truncated with warning); `MaxRequestBodyBytes = 64 KiB` (`RequestBody` rejected when `RequestMethod` is `GET`).
  - CEL execution runs with `cel.CostLimit(10_000)` and `cel.ParserRecursionLimit(32)` exposing only `item`, `root`, and `parse_iso_duration_ms` (`engine.go:64,77-100`).
  - `flattenNumericMap` stops recursing past `depth > 6` (`flatten.go:163`).
- **Fast path vs. CEL (`engine.go:57-69,133-135`):** `isSimpleGJSONPath` bypasses CEL compilation/evaluation if `ValueExpr` contains none of ` \t\n\r()+*/%?:=!<>!&|"'[]`; otherwise `rootMap` is unmarshaled once and each item is evaluated in CEL.
- **Data validity:** Rejects invalid JSON, non-finite floats (`NaN`/`Inf`), and non-numeric CEL/gjson results (booleans coerce to `1`/`0` in CEL and `flattenNumericMap`). Counters set `CounterValue = uint64(val)` only when `val >= 0` (`engine.go:398-400`).
- **Deterministic UTF-8 truncation (`engine.go:346-384`):** Label keys are sorted alphabetically before applying `MaxLabels`, and `truncateUTF8` trims trailing incomplete UTF-8 sequences.
- **Timestamp parsing (`engine.go:304-344`):** Accepts RFC3339Nano, RFC3339, numeric strings, and Unix epoch numbers auto-scaled across seconds (`<1e12`), milliseconds (`>=1e12`), microseconds (`>=1e15`), and nanoseconds (`>=1e18`); falls back to `now` when absent or invalid.
- Note: Per `AGENTS.md`, `cel-go` sandbox rules are under the deferred human security-review gate.

## Side Effects

None. Pure in-memory validation, compilation, and JSON-to-protobuf transformation with zero filesystem, network, or database I/O.

## Verification

```powershell
cd mapper; go test ./...
```

(Unit tests: `engine_test.go`, `profile_test.go`. Command not executed by this documentation worker.)
