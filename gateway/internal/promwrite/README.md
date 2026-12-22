# gateway/internal/promwrite

## Overview

HTTP handler (`package promwrite`) for Prometheus remote-write (`POST /api/v1/write`). Authenticates via `auth.DualAuthenticator`, enforces per-tenant budgets and Snappy compressed/decompressed size bounds, manually decodes protobuf wire format `WriteRequest` messages, groups samples by host, and publishes `Envelope_Metrics` batches to `sink.Sink`.

Source file: [handler.go](./handler.go).

## Interface

- **Constants**
  - `[handler.go:DefaultMaxCompressedBytes]` (`16 << 20`, 16 MiB).
  - `[handler.go:DefaultMaxDecompressedBytes]` (`64 << 20`, 64 MiB).
  - `[handler.go:defaultHostID]` (`"prometheus-remote"`).
- **Handler & Methods**
  - `[handler.go:Handler]`, `[handler.go:NewHandler]`.
  - `[handler.go:Handler.SetBudgetLimiter]` — attaches optional `*budget.Limiter`.
  - `[handler.go:Handler.SetMaxCompressedBytes]` — overrides compressed body limit (ignores `<= 0`).
  - `[handler.go:Handler.SetRejectCallback]` — registers `budget.RejectFunc` with profile `"promwrite"`.
  - `[handler.go:Handler.RegisterHTTP]` — mounts `/api/v1/write` on `*http.ServeMux`.
  - `[handler.go:Handler.ServeHTTP]` — returns `204 No Content` on success, `401`/`500` on auth error, `429` on budget rejection, `405` on non-POST, `413` on size cap exceeded, `400` on corrupt Snappy or invalid `WriteRequest`.

## Invariants

- `[handler.go:Handler.ServeHTTP]`: authenticates via `h.auth.AuthenticateHTTP(r)` before acquiring budget or reading body; enforces `budget.AcquireWithReason(id.TenantID)` post-auth.
- `[handler.go:Handler.ServeHTTP]`: caps compressed body at `maxCompressedBytes` (`http.MaxBytesReader`, reporting `budget.ReasonBodySize` on overflow) and validates `snappy.DecodedLen` and decoded length against `maxDecompressedBytes` (`64 MiB`) before returning `413`.
- `[handler.go:decodeWriteRequest]`, `[handler.go:decodeTimeSeries]`, `[handler.go:decodeLabel]`, `[handler.go:decodeSample]`: decodes only `TimeSeries` (field 1), `Label` (field 1), `Sample` (field 2), skipping unknown wire fields safely.
- `[handler.go:Handler.ServeHTTP]`: skips time series with zero samples or empty `__name__`; emits all samples as `METRIC_KIND_GAUGE`; substitutes `timestamppb.Now()` when `timestampMs <= 0`.
- `[handler.go:extractSeriesMetadata]`: derives `hostID` in order `instance`, `host`, `host_name`, `id.HostID`, then `"prometheus-remote"`, while preserving labels other than `__name__` and empty label names.

## Side Effects

- `[handler.go:Handler.ServeHTTP]`: reads HTTP request body, invokes `h.onReject` callback on budget/body-size rejections, publishes one `ingestv1.Envelope` per distinct `hostID` via `h.sink.Publish`, and writes HTTP response status/body.

## Verification

- Windows (PowerShell): `cd gateway; go test ./...`
- Linux / CI: `cd gateway && go test ./...`
