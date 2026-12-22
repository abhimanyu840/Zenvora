package ingest

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"math"
	"net/http"
	"time"

	"github.com/abhimanyu840/Zenvora/gateway/internal/auth"
	ingestv1 "github.com/abhimanyu840/Zenvora/proto/gen/go/zenvora/ingest/v1"
	"github.com/abhimanyu840/Zenvora/storage/writer"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/credentials"
	"google.golang.org/grpc/peer"
	"google.golang.org/grpc/status"
)

const (
	// FlowsTopic is the Kafka topic for aggregated NetFlow/IPFIX/sFlow batches.
	FlowsTopic = "zenvora.flows.v1"

	// MaxFlowRecordsPerBatch bounds a single FlowBatch to prevent memory exhaustion.
	MaxFlowRecordsPerBatch = 10000

	// DefaultMaxFlowsBodyBytes caps incoming HTTP /v1/flows JSON payloads at 16 MiB.
	DefaultMaxFlowsBodyBytes int64 = 16 << 20

	// FlowsHTTPPath is the gateway HTTP/JSON ingest route for flow batches.
	FlowsHTTPPath = "/v1/flows"

	defaultFlowSource   = "netflow"
	defaultSamplingRate = uint32(1)
)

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

// FlowWriter persists normalized FlowRecord rows directly.
// Retained as an unmounted library helper contract pending future WAL-backed Lite
// flow support; satisfied by *writer.FlowsWriter.
type FlowWriter interface {
	WriteFlows(ctx context.Context, rows []writer.FlowRecord) error
}

// FlowsHandler validates tenant identity and persists FlowBatch records via Kafka
// FlowProducer at runtime (runtime /v1/flows mounts only on Kafka-backed gateways
// with OTLP HTTP enabled). FlowWriter is retained for the unmounted NewLiteFlowsHandler helper.
type FlowsHandler struct {
	producer     FlowProducer
	flowWriter   FlowWriter
	topic        string
	auth         *auth.DualAuthenticator
	maxBodyBytes int64
}

// NewFlowsHandler constructs a FlowsHandler publishing to Kafka topic zenvora.flows.v1.
func NewFlowsHandler(producer FlowProducer) *FlowsHandler {
	return &FlowsHandler{
		producer:     producer,
		topic:        FlowsTopic,
		maxBodyBytes: DefaultMaxFlowsBodyBytes,
	}
}

// NewLiteFlowsHandler constructs a FlowsHandler persisting directly via FlowWriter without Kafka.
// Retained as an unmounted library helper pending future WAL-backed Lite flow support;
// runtime /v1/flows mounts only on Kafka-backed gateways with OTLP HTTP enabled.
func NewLiteFlowsHandler(fw FlowWriter) *FlowsHandler {
	return &FlowsHandler{
		flowWriter:   fw,
		topic:        FlowsTopic,
		maxBodyBytes: DefaultMaxFlowsBodyBytes,
	}
}

// SetAuthenticator configures dual mTLS/Bearer authentication for the HTTP /v1/flows route.
func (h *FlowsHandler) SetAuthenticator(a *auth.DualAuthenticator) {
	h.auth = a
}

// SetMaxBodyBytes overrides the maximum allowed HTTP JSON request body size in bytes.
// Non-positive values are ignored.
func (h *FlowsHandler) SetMaxBodyBytes(n int64) {
	if n > 0 {
		h.maxBodyBytes = n
	}
}

// RegisterHTTP mounts POST /v1/flows on mux.
func (h *FlowsHandler) RegisterHTTP(mux *http.ServeMux) {
	mux.Handle(FlowsHTTPPath, h)
}

// ServeHTTP handles POST /v1/flows JSON FlowBatch ingestion using DualAuthenticator
// and bounded body reading.
func (h *FlowsHandler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if h.auth == nil {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}
	id, err := h.auth.AuthenticateHTTP(r)
	if err != nil {
		if errors.Is(err, auth.ErrUnauthenticated) {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		http.Error(w, "authentication error", http.StatusInternalServerError)
		return
	}
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}

	maxBytes := h.maxBodyBytes
	if maxBytes <= 0 {
		maxBytes = DefaultMaxFlowsBodyBytes
	}
	r.Body = http.MaxBytesReader(w, r.Body, maxBytes)
	rawBody, err := io.ReadAll(r.Body)
	if err != nil {
		var maxErr *http.MaxBytesError
		if errors.As(err, &maxErr) {
			http.Error(w, "flow payload exceeds limit", http.StatusRequestEntityTooLarge)
			return
		}
		http.Error(w, "read request body", http.StatusBadRequest)
		return
	}

	var batch FlowBatch
	if err := json.Unmarshal(rawBody, &batch); err != nil {
		http.Error(w, "invalid flow batch JSON", http.StatusBadRequest)
		return
	}
	if len(batch.Records) > MaxFlowRecordsPerBatch {
		http.Error(w, "flow batch record count exceeds limit", http.StatusRequestEntityTooLarge)
		return
	}
	if batch.TenantID == "" {
		batch.TenantID = id.TenantID
	} else if batch.TenantID != id.TenantID {
		http.Error(w, "tenant mismatch", http.StatusForbidden)
		return
	}

	var accepted int
	if id.Method == "mtls" && r.TLS != nil {
		ctx := peer.NewContext(r.Context(), &peer.Peer{
			AuthInfo: credentials.TLSInfo{State: *r.TLS},
		})
		accepted, err = h.HandleFlowBatch(ctx, &batch)
	} else {
		if err = validateAndNormalizeBatchTenant(&batch); err == nil {
			accepted, err = h.dispatchFlowBatch(r.Context(), &batch)
		}
	}
	if err != nil {
		switch status.Code(err) {
		case codes.InvalidArgument:
			http.Error(w, status.Convert(err).Message(), http.StatusBadRequest)
		case codes.Unauthenticated:
			http.Error(w, status.Convert(err).Message(), http.StatusUnauthorized)
		case codes.PermissionDenied:
			http.Error(w, status.Convert(err).Message(), http.StatusForbidden)
		case codes.ResourceExhausted:
			http.Error(w, status.Convert(err).Message(), http.StatusRequestEntityTooLarge)
		default:
			http.Error(w, "failed to persist flow batch", http.StatusInternalServerError)
		}
		return
	}

	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusAccepted)
	_ = json.NewEncoder(w).Encode(map[string]int{"accepted": accepted})
}

// HandleFlowBatch validates tenant_id against the mTLS SPIFFE SAN and persists
// via Kafka FlowProducer (or FlowWriter when constructed via unmounted NewLiteFlowsHandler).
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

	sanTenantID, err := authorizeFlowBatchMTLS(ctx, batch.TenantID)
	if err != nil {
		return 0, err
	}
	if sanTenantID != "" && batch.TenantID != sanTenantID {
		return 0, status.Errorf(codes.PermissionDenied, "tenant_id %q does not match mTLS identity %q", batch.TenantID, sanTenantID)
	}
	if batch.TenantID == "" {
		return 0, status.Error(codes.InvalidArgument, "tenant_id is required")
	}

	if err := validateAndNormalizeBatchTenant(batch); err != nil {
		return 0, err
	}

	return h.dispatchFlowBatch(ctx, batch)
}

func (h *FlowsHandler) dispatchFlowBatch(ctx context.Context, batch *FlowBatch) (int, error) {
	if len(batch.Records) == 0 {
		return 0, nil
	}

	if h.flowWriter != nil {
		rows := MapFlowBatchToWriterRecords(batch)
		if err := h.flowWriter.WriteFlows(ctx, rows); err != nil {
			return 0, status.Errorf(codes.Internal, "write flow batch: %v", err)
		}
		return len(rows), nil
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

// MapFlowBatchToWriterRecords deterministically maps ingest.FlowBatch records to
// storage/writer.FlowRecord rows with bounds-clamped integer conversions.
func MapFlowBatchToWriterRecords(batch *FlowBatch) []writer.FlowRecord {
	if batch == nil || len(batch.Records) == 0 {
		return nil
	}
	out := make([]writer.FlowRecord, 0, len(batch.Records))
	for _, r := range batch.Records {
		tenantID := r.TenantID
		if tenantID == "" {
			tenantID = batch.TenantID
		}
		siteID := r.SiteID
		if siteID == "" {
			siteID = batch.SiteID
		}
		exporterIP := r.ExporterIP
		if exporterIP == "" {
			exporterIP = batch.ExporterIP
		}

		var ts time.Time
		switch {
		case r.WindowEndUnixMs > 0:
			ts = time.UnixMilli(r.WindowEndUnixMs).UTC()
		case r.WindowStartUnixMs > 0:
			ts = time.UnixMilli(r.WindowStartUnixMs).UTC()
		}

		out = append(out, writer.FlowRecord{
			TenantID:     tenantID,
			SiteID:       siteID,
			ExporterIP:   exporterIP,
			Timestamp:    ts,
			SrcIP:        r.SrcIP,
			DstIP:        r.DstIP,
			SrcPort:      clampUint16(r.SrcPort),
			DstPort:      clampUint16(r.DstPort),
			Protocol:     clampUint8(r.Protocol),
			Bytes:        r.Bytes,
			Packets:      r.Packets,
			FlowsCount:   r.FlowsCount,
			TCPFlags:     clampUint16(r.TOS),
			InputSNMP:    r.InputIf,
			OutputSNMP:   r.OutputIf,
			SrcASN:       r.SrcAS,
			DstASN:       r.DstAS,
			FlowSource:   defaultFlowSource,
			SamplingRate: defaultSamplingRate,
		})
	}
	return out
}

func validateAndNormalizeBatchTenant(batch *FlowBatch) error {
	for i := range batch.Records {
		if batch.Records[i].TenantID == "" {
			batch.Records[i].TenantID = batch.TenantID
		} else if batch.Records[i].TenantID != batch.TenantID {
			return status.Errorf(codes.PermissionDenied, "record[%d].tenant_id %q mismatches batch tenant_id %q", i, batch.Records[i].TenantID, batch.TenantID)
		}
	}
	return nil
}

func authorizeFlowBatchMTLS(ctx context.Context, tenantID string) (string, error) {
	var sanHostID string
	if p, ok := peer.FromContext(ctx); ok && p != nil {
		if tlsInfo, ok := p.AuthInfo.(credentials.TLSInfo); ok &&
			len(tlsInfo.State.VerifiedChains) > 0 && len(tlsInfo.State.VerifiedChains[0]) > 0 {
			if _, h, err := auth.ParseSpiffeSAN(tlsInfo.State.VerifiedChains[0][0]); err == nil {
				sanHostID = h
			}
		}
	}
	sanTenantID, _, err := auth.AuthorizeEnvelope(ctx, &ingestv1.Envelope{
		TenantId: tenantID,
		HostId:   sanHostID,
	})
	return sanTenantID, err
}

func clampUint16(v uint32) uint16 {
	if v > math.MaxUint16 {
		return math.MaxUint16
	}
	return uint16(v)
}

func clampUint8(v uint32) uint8 {
	if v > math.MaxUint8 {
		return math.MaxUint8
	}
	return uint8(v)
}
