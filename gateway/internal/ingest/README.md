# gateway/internal/ingest

## Overview

Native agent ingestion package (`package ingest`) implementing `zenvora.ingest.v1.IngestServiceServer` (unary and client-streaming), N-2 canonical envelope normalization/validation, NetFlow/IPFIX/sFlow batch ingestion (`POST /v1/flows` and direct `HandleFlowBatch`), and a bounded, secret-redacting on-disk DLQ / quarantine store with dry-run-first replay.

Source files: [server.go](./server.go), [envelope_adapter.go](./envelope_adapter.go), [flows_handler.go](./flows_handler.go), [dlq.go](./dlq.go).

## Interface

- **Native Agent gRPC (`server.go`)**
  - `[server.go:MaxSamplesPerBatch]` (`10_000`).
  - `[server.go:Server]`, `[server.go:NewServer]`, `[server.go:Server.SetBudgetLimiter]`, `[server.go:Server.SetRejectCallback]` (profile `"agent"`).
  - `[server.go:Server.IngestBatch]`, `[server.go:Server.IngestStream]`.
- **Canonical Envelope Adapter (`envelope_adapter.go`)**
  - `[envelope_adapter.go:EnvelopeCompatFallbackTotal]` (`atomic.Uint64`), `[envelope_adapter.go:CompatFallbackCount]`, `[envelope_adapter.go:ResetCompatFallbackCount]`.
  - `[envelope_adapter.go:CanonicalMeta]`, `[envelope_adapter.go:StrictModeFromEnv]` (reads `ENVELOPE_STRICT_MODE`, default `false`).
  - `[envelope_adapter.go:DeterministicIdempotencyKey]` (`"idemp-" + <32 hex>`), `[envelope_adapter.go:NormalizeAndValidateEnvelope]`.
- **Flow Batch Ingest (`flows_handler.go`)**
  - `[flows_handler.go:FlowsTopic]` (`"zenvora.flows.v1"`), `[flows_handler.go:MaxFlowRecordsPerBatch]` (`10000`), `[flows_handler.go:DefaultMaxFlowsBodyBytes]` (`16 << 20`, 16 MiB), `[flows_handler.go:FlowsHTTPPath]` (`"/v1/flows"`).
  - `[flows_handler.go:FlowRecord]`, `[flows_handler.go:FlowBatch]`, `[flows_handler.go:FlowProducer]`, `[flows_handler.go:FlowWriter]`.
  - `[flows_handler.go:FlowsHandler]`, `[flows_handler.go:NewFlowsHandler]`, `[flows_handler.go:NewLiteFlowsHandler]`, `[flows_handler.go:FlowsHandler.SetAuthenticator]`, `[flows_handler.go:FlowsHandler.SetMaxBodyBytes]`, `[flows_handler.go:FlowsHandler.RegisterHTTP]`, `[flows_handler.go:FlowsHandler.ServeHTTP]`, `[flows_handler.go:FlowsHandler.HandleFlowBatch]`, `[flows_handler.go:MapFlowBatchToWriterRecords]`.
- **Quarantine / DLQ (`dlq.go`)**
  - Defaults: `DefaultQuarantineMaxBytes` (`16 << 20`, 16 MiB), `DefaultQuarantineMaxRecords` (`10_000`), `DefaultQuarantineMaxPayloadBytes` (`64 << 10`, 64 KiB).
  - Sentinel errors: `ErrQuarantineInvalidDir`, `ErrQuarantineClosed`, `ErrQuarantineRecordTooLarge`, `ErrQuarantineInvalidID`, `ErrQuarantineTenantRequired`, `ErrQuarantineActorRequired`, `ErrQuarantineNilStore`, `ErrQuarantineNilReplayFunc`.
  - `[dlq.go:IngestCounters]`, `[dlq.go:IngestCountersSnapshot]`, `[dlq.go:QuarantineConfig]`, `[dlq.go:QuarantineRecord]`, `[dlq.go:QuarantineStats]`, `[dlq.go:QuarantineStore]`.
  - `[dlq.go:OpenQuarantineStore]`, `[dlq.go:QuarantineStore.Put]`, `[dlq.go:QuarantineStore.List]`, `[dlq.go:QuarantineStore.Delete]`, `[dlq.go:QuarantineStore.Stats]`, `[dlq.go:QuarantineStore.Close]`.
  - `[dlq.go:ReplayOptions]` (`Execute` defaults `false`), `[dlq.go:DefaultReplayOptions]`, `[dlq.go:ReplayAuditEvent]`, `[dlq.go:ReplayReport]`, `[dlq.go:ReplayFunc]`, `[dlq.go:ReplayQuarantine]`, `[dlq.go:RedactPayload]`.

## Invariants

- `[server.go:Server.processRequest]`: authorizes every envelope via `auth.AuthorizeEnvelope` before acquiring tenant budget (`"agent"`) and normalizing via `NormalizeAndValidateEnvelope`; rejects metric batches exceeding `MaxSamplesPerBatch` (`10,000`) with `codes.ResourceExhausted`.
- `[envelope_adapter.go:NormalizeAndValidateEnvelope]`: rejects empty `authTenantID` (`Unauthenticated`), nil envelopes (`InvalidArgument`), and mismatched `env.GetTenantId()` (`PermissionDenied` with `TENANT_MISMATCH`) regardless of strict mode; when `strict == true`, requires non-empty `source_id`, `collection_method`, and `idempotency_key`; when `strict == false`, fills defaults (`authHostID`/`host_id`, `"agent"`, deterministic SHA-256 key) and increments `EnvelopeCompatFallbackTotal`.
- `[flows_handler.go:FlowsHandler.ServeHTTP]`: fails closed with `401` if `h.auth == nil`; enforces `MaxBytesReader` (`413`), `MaxFlowRecordsPerBatch` (`10,000`, `413`), and tenant match (`403`); returns `202 Accepted` with `{"accepted": <n>}`.
- `[flows_handler.go:MapFlowBatchToWriterRecords]`: clamps `SrcPort`, `DstPort`, and `TOS` (mapped to `TCPFlags`) to `uint16` and `Protocol` to `uint8`; defaults `FlowSource` to `"netflow"` and `SamplingRate` to `1`.
- `[flows_handler.go:validateAndNormalizeBatchTenant]`: rejects any per-record `tenant_id` that differs from `batch.TenantID` with `codes.PermissionDenied`.
- `[dlq.go:QuarantineStore]`: every operation (`Put`, `List`, `Delete`, `ReplayQuarantine`) fails closed on blank `tenantID`; on-disk reads re-verify persisted `rec.TenantID == tenantID` (and `rec.ID == entry.id` during replay); FIFO eviction enforces `MaxRecords` and `MaxBytes`; records larger than `MaxBytes` return `ErrQuarantineRecordTooLarge`.
- `[dlq.go:RedactPayload]`: scrubs keys containing `authorization`, `token`, `password`, or `secret` and inline `Bearer`/`Basic`/key-value secrets before persisting; truncates safely on UTF-8 rune boundaries at `maxPayloadBytes`.
- `[dlq.go:ReplayQuarantine]`: dry-run is the default (`Execute: false`); live replay requires non-empty `Actor` and non-nil `replayFn`, deletes records only after `replayFn` succeeds, and always emits a `ReplayAuditEvent`.

## Side Effects

- `[server.go:Server.processRequest]`: reads `ENVELOPE_STRICT_MODE` per request via `StrictModeFromEnv()`, increments `EnvelopeCompatFallbackTotal` on fallback, invokes `onReject`, and publishes envelopes to `sink.Sink`.
- `[flows_handler.go:FlowsHandler.dispatchFlowBatch]`: writes normalized flow records to `FlowWriter` (lite/none mode) or produces JSON `FlowBatch` payloads to Kafka topic `zenvora.flows.v1` via `FlowProducer`.
- `[dlq.go:OpenQuarantineStore]`: creates quarantine directory (`0o750`) and removes stale `.tmp-*` files on startup recovery.
- `[dlq.go:QuarantineStore.Put]` / `[dlq.go:QuarantineStore.Delete]`: writes `.dlq.json` files atomically (temp file `0o600`, `fsync`, `close`, `rename`), removes evicted/deleted files, updates `IngestCounters`, and invokes `onAudit` on replay.

## Verification

- Windows (PowerShell): `cd gateway; go test ./...`
- Linux / CI: `cd gateway && go test ./...`
