# ingestv1 (Generated Go Protobuf & gRPC Stubs)

## Overview

Generated Go package `ingestv1` (module import path `github.com/abhimanyu840/Zenvora/proto/gen/go/zenvora/ingest/v1`, derived from `proto/gen/go/go.mod:1` and `proto/buf.gen.yaml:5-6`). Generated from `proto/zenvora/ingest/v1/*.proto` using remote Buf plugins `protoc-gen-go v1.36.11` and `protoc-gen-go-grpc v1.5.1` (`proto/buf.gen.yaml:7-13`).

Non-test generated files in this directory:
- `ingest.pb.go` (597 lines) — messages and `oneof` wrappers for `ingest.proto`
- `ingest_grpc.pb.go` (255 lines) — gRPC client/server interfaces and descriptors for `IngestService` and `ConfigService`
- `metrics.pb.go` (292 lines) — `MetricKind` enum, `MetricSample`, `MetricBatch`
- `logs.pb.go` (290 lines) — `LogSeverity` enum, `LogRecord`, `LogBatch`
- `events.pb.go` (317 lines) — `EventRecord`, `EventBatch`, `Heartbeat`
- `flows.pb.go` (359 lines) — `FlowRecord`, `FlowBatch`

## Interface

### gRPC Services (`ingest_grpc.pb.go`)

- **Full method constants:**
  - `IngestService_IngestBatch_FullMethodName` = `"/zenvora.ingest.v1.IngestService/IngestBatch"` (`ingest_grpc.pb.go:22`)
  - `IngestService_IngestStream_FullMethodName` = `"/zenvora.ingest.v1.IngestService/IngestStream"` (`ingest_grpc.pb.go:23`)
  - `ConfigService_PullConfig_FullMethodName` = `"/zenvora.ingest.v1.ConfigService/PullConfig"` (`ingest_grpc.pb.go:156`)
- **`IngestService`:**
  - `type IngestServiceClient interface` (`IngestBatch`, `IngestStream`) (`ingest_grpc.pb.go:29-32`)
  - `func NewIngestServiceClient(cc grpc.ClientConnInterface) IngestServiceClient` (`ingest_grpc.pb.go:38`)
  - `type IngestService_IngestStreamClient = grpc.ClientStreamingClient[IngestBatchRequest, IngestBatchResponse]` (`ingest_grpc.pb.go:63`)
  - `type IngestServiceServer interface` (`IngestBatch`, `IngestStream`, `mustEmbedUnimplementedIngestServiceServer()`) (`ingest_grpc.pb.go:68-72`)
  - `type UnimplementedIngestServiceServer struct{}` (`ingest_grpc.pb.go:79-88`)
  - `type UnsafeIngestServiceServer interface` (`ingest_grpc.pb.go:93-95`)
  - `func RegisterIngestServiceServer(s grpc.ServiceRegistrar, srv IngestServiceServer)` (`ingest_grpc.pb.go:97`)
  - `type IngestService_IngestStreamServer = grpc.ClientStreamingServer[IngestBatchRequest, IngestBatchResponse]` (`ingest_grpc.pb.go:131`)
  - `var IngestService_ServiceDesc grpc.ServiceDesc` (`ingest_grpc.pb.go:136-153`)
- **`ConfigService`:**
  - `type ConfigServiceClient interface` (`PullConfig`) (`ingest_grpc.pb.go:162-164`)
  - `func NewConfigServiceClient(cc grpc.ClientConnInterface) ConfigServiceClient` (`ingest_grpc.pb.go:170`)
  - `type ConfigServiceServer interface` (`PullConfig`, `mustEmbedUnimplementedConfigServiceServer()`) (`ingest_grpc.pb.go:187-190`)
  - `type UnimplementedConfigServiceServer struct{}` (`ingest_grpc.pb.go:197-203`)
  - `type UnsafeConfigServiceServer interface` (`ingest_grpc.pb.go:208-210`)
  - `func RegisterConfigServiceServer(s grpc.ServiceRegistrar, srv ConfigServiceServer)` (`ingest_grpc.pb.go:212`)
  - `var ConfigService_ServiceDesc grpc.ServiceDesc` (`ingest_grpc.pb.go:244-255`)

### Protobuf Messages & Enums

- **`ingest.pb.go`:**
  - Types: `Envelope`, `IngestBatchRequest`, `IngestBatchResponse`, `PullConfigRequest`, `PullConfigResponse` (`ingest.pb.go:25,230,282,342,410`).
  - `Envelope.Payload` `oneof` wrapper types: `Envelope_Metrics`, `Envelope_Logs`, `Envelope_Events`, `Envelope_Heartbeat` (implementing unexported `isEnvelope_Payload`) (`ingest.pb.go:202-228`).
  - File descriptor: `var File_zenvora_ingest_v1_ingest_proto protoreflect.FileDescriptor` (`ingest.pb.go:470`).
- **`metrics.pb.go`:**
  - Enum: `MetricKind` with `MetricKind_METRIC_KIND_UNSPECIFIED` (0), `MetricKind_METRIC_KIND_GAUGE` (1), `MetricKind_METRIC_KIND_COUNTER` (2), plus `MetricKind_name` / `MetricKind_value` maps (`metrics.pb.go:25-45`).
  - Types: `MetricSample`, `MetricBatch` (`metrics.pb.go:74,166`).
  - File descriptor: `var File_zenvora_ingest_v1_metrics_proto protoreflect.FileDescriptor` (`metrics.pb.go:210`).
- **`logs.pb.go`:**
  - Enum: `LogSeverity` with `LogSeverity_LOG_SEVERITY_UNSPECIFIED` (0), `LogSeverity_LOG_SEVERITY_TRACE` (1), `LogSeverity_LOG_SEVERITY_DEBUG` (2), `LogSeverity_LOG_SEVERITY_INFO` (3), `LogSeverity_LOG_SEVERITY_WARN` (4), `LogSeverity_LOG_SEVERITY_ERROR` (5), `LogSeverity_LOG_SEVERITY_FATAL` (6), plus `LogSeverity_name` / `LogSeverity_value` maps (`logs.pb.go:25-57`).
  - Types: `LogRecord`, `LogBatch` (`logs.pb.go:86,162`).
  - File descriptor: `var File_zenvora_ingest_v1_logs_proto protoreflect.FileDescriptor` (`logs.pb.go:206`).
- **`events.pb.go`:**
  - Types: `EventRecord`, `EventBatch`, `Heartbeat` (`events.pb.go:25,117,161`).
  - File descriptor: `var File_zenvora_ingest_v1_events_proto protoreflect.FileDescriptor` (`events.pb.go:229`).
- **`flows.pb.go`:**
  - Types: `FlowRecord`, `FlowBatch` (`flows.pb.go:25,206`).
  - File descriptor: `var File_zenvora_ingest_v1_flows_proto protoreflect.FileDescriptor` (`flows.pb.go:274`).

Each message type exports standard protobuf methods (`Reset`, `String`, `ProtoMessage`, `ProtoReflect`, deprecated `Descriptor`, and nil-safe field `Get*` accessors); each enum exports `Enum`, `String`, `Descriptor`, `Type`, `Number`, and deprecated `EnumDescriptor`.

## Invariants

- **Generated code — do not hand-edit:** All six `*.pb.go` files carry `DO NOT EDIT` headers; CI enforces exact sync with `proto/zenvora/ingest/v1/*.proto` via `buf generate` and `git diff --exit-code proto/gen/go/` (`.github/workflows/ci.yml:36-41`).
- **Compile-time runtime version checks:** Every `.pb.go` file asserts `protoimpl.EnforceVersion(20 - protoimpl.MinVersion)` and `protoimpl.EnforceVersion(protoimpl.MaxVersion - 20)` (`ingest.pb.go:18-23`, `metrics.pb.go:18-23`, `logs.pb.go:18-23`, `events.pb.go:18-23`, `flows.pb.go:17-22`). `ingest_grpc.pb.go:19` asserts `const _ = grpc.SupportPackageIsVersion9` (gRPC-Go `v1.64.0` or later).
- **Forward-compatible server embedding:** `IngestServiceServer` and `ConfigServiceServer` require embedding `UnimplementedIngestServiceServer` / `UnimplementedConfigServiceServer` by value (or `Unsafe*Server` to opt out). `RegisterIngestServiceServer` (`ingest_grpc.pb.go:97-106`) and `RegisterConfigServiceServer` (`ingest_grpc.pb.go:212-221`) invoke `testEmbeddedByValue()` at registration time to catch nil pointer embeds early.
- **Generator vs. module version note:** Stubs are generated by `protoc-gen-go v1.36.11` (`proto/buf.gen.yaml:8`), while `proto/gen/go/go.mod:6-7` requires `google.golang.org/protobuf v1.36.12` and `google.golang.org/grpc v1.85.0`.

## Side Effects

- Package initialization (`ingest.pb.go:566-597`) invokes `file_zenvora_ingest_v1_ingest_proto_init()`, initializes sibling descriptors (`events`, `logs`, `metrics`), registers `File_zenvora_ingest_v1_ingest_proto` via `protoimpl.TypeBuilder.Build()`, and clears temporary descriptor index slices.
- `IngestServiceClient` and `ConfigServiceClient` invoke network RPCs over the caller-supplied `grpc.ClientConnInterface` (`ingest_grpc.pb.go:42-60,174-182`).
- `RegisterIngestServiceServer` and `RegisterConfigServiceServer` mutate the supplied `grpc.ServiceRegistrar` by registering `IngestService_ServiceDesc` / `ConfigService_ServiceDesc` (`ingest_grpc.pb.go:105,220`).

## Verification

From `scripts/test-all.ps1:19-25`, `Makefile:8`, and `.github/workflows/ci.yml:62-66`:

```powershell
cd proto/gen/go; go test ./...
cd proto/gen/go; go vet ./...
```

In Linux CI (`.github/workflows/ci.yml:66` and `scripts/test-all.sh:11`), tests run with race detection: `go test -race -v ./...`.
