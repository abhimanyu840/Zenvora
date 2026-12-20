package ingest

import (
	"context"
	"encoding/json"

	"github.com/abhimanyu840/Zenvora/gateway/internal/auth"
	ingestv1 "github.com/abhimanyu840/Zenvora/proto/gen/go/zenvora/ingest/v1"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

// FlowsTopic is the Kafka topic for aggregated NetFlow/IPFIX/sFlow batches.
const FlowsTopic = "zenvora.flows.v1"

// MaxFlowRecordsPerBatch bounds a single FlowBatch to prevent memory exhaustion.
const MaxFlowRecordsPerBatch = 10000

// FlowRecord mirrors zenvora.ingest.v1.FlowRecord for mTLS ingestion and Kafka publishing.
type FlowRecord struct {
	TenantID          string `json:"tenant_id"`
	SiteID            string `json:"site_id"`
	ExporterIP        string `json:"exporter_ip"`
	SrcIP             string `json:"src_ip"`
	DstIP             string `json:"dst_ip"`
	SrcPort           uint32 `json:"src_port"`
	DstPort           uint32 `json:"dst_port"`
	Protocol          uint32 `json:"protocol"`
	TOS               uint32 `json:"tos"`
	InputIf           uint32 `json:"input_if"`
	OutputIf          uint32 `json:"output_if"`
	SrcAS             uint32 `json:"src_as"`
	DstAS             uint32 `json:"dst_as"`
	Bytes             uint64 `json:"bytes"`
	Packets           uint64 `json:"packets"`
	FlowsCount        uint64 `json:"flows_count"`
	WindowStartUnixMs int64  `json:"window_start_unix_ms"`
	WindowEndUnixMs   int64  `json:"window_end_unix_ms"`
}

// FlowBatch mirrors zenvora.ingest.v1.FlowBatch.
type FlowBatch struct {
	TenantID   string       `json:"tenant_id"`
	SiteID     string       `json:"site_id"`
	ExporterIP string       `json:"exporter_ip"`
	Records    []FlowRecord `json:"records"`
}

// FlowProducer publishes serialized FlowBatch payloads to Kafka.
type FlowProducer interface {
	PublishFlowBatch(ctx context.Context, topic, tenantID string, payload []byte) error
}

// FlowsHandler validates mTLS tenant identity and publishes FlowBatch records to zenvora.flows.v1.
type FlowsHandler struct {
	producer FlowProducer
	topic    string
}

// NewFlowsHandler constructs a FlowsHandler targeting zenvora.flows.v1.
func NewFlowsHandler(producer FlowProducer) *FlowsHandler {
	return &FlowsHandler{
		producer: producer,
		topic:    FlowsTopic,
	}
}

// HandleFlowBatch validates tenant_id against the mTLS SPIFFE SAN and publishes to Kafka.
func (h *FlowsHandler) HandleFlowBatch(ctx context.Context, batch *FlowBatch) (int, error) {
	if batch == nil {
		return 0, status.Error(codes.InvalidArgument, "flow batch is required")
	}
	if len(batch.Records) == 0 {
		return 0, nil
	}
	if len(batch.Records) > MaxFlowRecordsPerBatch {
		return 0, status.Errorf(codes.ResourceExhausted, "flow batch record count %d exceeds limit %d", len(batch.Records), MaxFlowRecordsPerBatch)
	}

	sanTenantID, _, err := auth.AuthorizeEnvelope(ctx, &ingestv1.Envelope{
		TenantId: batch.TenantID,
	})
	if err != nil {
		return 0, err
	}
	if sanTenantID != "" && batch.TenantID != sanTenantID {
		return 0, status.Errorf(codes.PermissionDenied, "tenant_id %q does not match mTLS identity %q", batch.TenantID, sanTenantID)
	}
	if batch.TenantID == "" {
		return 0, status.Error(codes.InvalidArgument, "tenant_id is required")
	}

	for i := range batch.Records {
		if batch.Records[i].TenantID == "" {
			batch.Records[i].TenantID = batch.TenantID
		} else if batch.Records[i].TenantID != batch.TenantID {
			return 0, status.Errorf(codes.PermissionDenied, "record[%d].tenant_id %q mismatches batch tenant_id %q", i, batch.Records[i].TenantID, batch.TenantID)
		}
	}

	if h.producer == nil {
		return 0, status.Error(codes.Internal, "flow producer not configured")
	}

	payload, err := json.Marshal(batch)
	if err != nil {
		return 0, status.Errorf(codes.Internal, "marshal flow batch: %v", err)
	}

	if err := h.producer.PublishFlowBatch(ctx, h.topic, batch.TenantID, payload); err != nil {
		return 0, status.Errorf(codes.Internal, "publish flow batch: %v", err)
	}
	return len(batch.Records), nil
}
