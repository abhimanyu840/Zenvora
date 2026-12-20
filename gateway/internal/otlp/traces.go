package otlp

import (
	"context"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/abhimanyu840/Zenvora/gateway/internal/auth"
	"github.com/abhimanyu840/Zenvora/gateway/internal/sink"
	"github.com/abhimanyu840/Zenvora/storage/writer"
	tracev1 "go.opentelemetry.io/proto/otlp/collector/trace/v1"
	otlp_tracev1 "go.opentelemetry.io/proto/otlp/trace/v1"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

// TracesService returns a gRPC TraceServiceServer bound to this Server.
func (s *Server) TracesService() tracev1.TraceServiceServer {
	return &tracesGRPCServer{srv: s}
}

type tracesGRPCServer struct {
	tracev1.UnimplementedTraceServiceServer
	srv *Server
}

func (t *tracesGRPCServer) Export(ctx context.Context, req *tracev1.ExportTraceServiceRequest) (*tracev1.ExportTraceServiceResponse, error) {
	id, err := t.srv.auth.AuthenticateGRPC(ctx)
	if err != nil {
		return nil, err
	}
	if t.srv.budget != nil {
		release, ok, _, reason := t.srv.budget.AcquireWithReason(id.TenantID)
		if !ok {
			t.srv.recordGRPCReject(reason, id.TenantID)
			return nil, status.Error(codes.ResourceExhausted, "tenant request budget exceeded")
		}
		defer release()
	}
	if err := t.srv.ingestTraces(ctx, id, req); err != nil {
		return nil, status.Errorf(codes.Internal, "ingest otlp traces: %v", err)
	}
	return &tracev1.ExportTraceServiceResponse{}, nil
}

// HandleTracesHTTP handles POST /v1/traces for protobuf and JSON OTLP payloads.
// Reuses authenticateAndReadHTTP so the 16 MiB body cap (413) and per-tenant
// budget.Limiter (429) apply consistently across all OTLP HTTP endpoints.
func (s *Server) HandleTracesHTTP(w http.ResponseWriter, r *http.Request) {
	id, body, isJSON, release, ok := s.authenticateAndReadHTTP(w, r)
	if !ok {
		return
	}
	if release != nil {
		defer release()
	}
	req := &tracev1.ExportTraceServiceRequest{}
	if err := unmarshalOTLP(body, isJSON, req); err != nil {
		http.Error(w, "invalid OTLP traces payload: "+err.Error(), http.StatusBadRequest)
		return
	}
	if err := s.ingestTraces(r.Context(), id, req); err != nil {
		http.Error(w, "failed to publish traces: "+err.Error(), http.StatusInternalServerError)
		return
	}
	writeOTLPResponse(w, isJSON, &tracev1.ExportTraceServiceResponse{})
}

type traceEventJSON struct {
	TimeUnixNano uint64            `json:"time_unix_nano,omitempty"`
	Name         string            `json:"name"`
	Attributes   map[string]string `json:"attributes,omitempty"`
}

func (s *Server) ingestTraces(ctx context.Context, id auth.Identity, req *tracev1.ExportTraceServiceRequest) error {
	if req == nil || len(req.GetResourceSpans()) == 0 {
		return nil
	}
	tenantID := strings.TrimSpace(id.TenantID)
	if tenantID == "" {
		return fmt.Errorf("missing authenticated tenant_id")
	}

	var spans []writer.SpanRecord
	for _, rs := range req.GetResourceSpans() {
		resAttrs := attributesToMap(rs.GetResource().GetAttributes())
		serviceName := strings.TrimSpace(resAttrs["service.name"])
		if serviceName == "" {
			serviceName = "unknown"
		}
		for _, ss := range rs.GetScopeSpans() {
			for _, sp := range ss.GetSpans() {
				if sp == nil || len(sp.GetTraceId()) == 0 || len(sp.GetSpanId()) == 0 {
					continue
				}
				traceID := hex.EncodeToString(sp.GetTraceId())
				spanID := hex.EncodeToString(sp.GetSpanId())
				parentSpanID := ""
				if len(sp.GetParentSpanId()) > 0 {
					parentSpanID = hex.EncodeToString(sp.GetParentSpanId())
				}

				startNS := sp.GetStartTimeUnixNano()
				endNS := sp.GetEndTimeUnixNano()
				var startTime time.Time
				if startNS > 0 {
					startTime = time.Unix(0, int64(startNS)).UTC()
				} else {
					startTime = time.Now().UTC()
				}
				endTime := startTime
				var durationNS uint64
				if endNS > 0 {
					endTime = time.Unix(0, int64(endNS)).UTC()
				}
				if endNS >= startNS {
					durationNS = endNS - startNS
				}
				if endTime.Before(startTime) {
					endTime = startTime
					durationNS = 0
				}

				statusCode := "UNSET"
				statusMessage := ""
				if st := sp.GetStatus(); st != nil {
					statusCode = mapSpanStatusCode(st.GetCode())
					statusMessage = st.GetMessage()
				}

				rec := writer.SpanRecord{
					TenantID:      tenantID,
					TraceID:       traceID,
					SpanID:        spanID,
					ParentSpanID:  parentSpanID,
					ServiceName:   serviceName,
					SpanName:      sp.GetName(),
					SpanKind:      mapSpanKind(sp.GetKind()),
					StartTime:     startTime,
					EndTime:       endTime,
					DurationNS:    durationNS,
					StatusCode:    statusCode,
					StatusMessage: statusMessage,
					ResourceAttrs: cloneStringMap(resAttrs),
					SpanAttrs:     attributesToMap(sp.GetAttributes()),
					EventsJSON:    encodeSpanEvents(sp.GetEvents()),
				}
				writer.CapSpanPayload(&rec, writer.MaxSpanPayloadBytes)
				spans = append(spans, rec)
			}
		}
	}

	if len(spans) == 0 {
		return nil
	}
	ts, ok := s.sink.(sink.TracesSink)
	if !ok {
		return fmt.Errorf("sink %T does not support traces", s.sink)
	}
	return ts.PublishSpans(ctx, spans)
}

func cloneStringMap(src map[string]string) map[string]string {
	out := make(map[string]string, len(src))
	for k, v := range src {
		out[k] = v
	}
	return out
}

func encodeSpanEvents(events []*otlp_tracev1.Span_Event) string {
	if len(events) == 0 {
		return "[]"
	}
	out := make([]traceEventJSON, 0, len(events))
	for _, ev := range events {
		if ev == nil {
			continue
		}
		out = append(out, traceEventJSON{
			TimeUnixNano: ev.GetTimeUnixNano(),
			Name:         ev.GetName(),
			Attributes:   attributesToMap(ev.GetAttributes()),
		})
	}
	if len(out) == 0 {
		return "[]"
	}
	raw, err := json.Marshal(out)
	if err != nil {
		return "[]"
	}
	return string(raw)
}

func mapSpanKind(k otlp_tracev1.Span_SpanKind) string {
	switch k {
	case otlp_tracev1.Span_SPAN_KIND_INTERNAL:
		return "INTERNAL"
	case otlp_tracev1.Span_SPAN_KIND_SERVER:
		return "SERVER"
	case otlp_tracev1.Span_SPAN_KIND_CLIENT:
		return "CLIENT"
	case otlp_tracev1.Span_SPAN_KIND_PRODUCER:
		return "PRODUCER"
	case otlp_tracev1.Span_SPAN_KIND_CONSUMER:
		return "CONSUMER"
	default:
		return "UNSPECIFIED"
	}
}

func mapSpanStatusCode(c otlp_tracev1.Status_StatusCode) string {
	switch c {
	case otlp_tracev1.Status_STATUS_CODE_OK:
		return "OK"
	case otlp_tracev1.Status_STATUS_CODE_ERROR:
		return "ERROR"
	default:
		return "UNSET"
	}
}
