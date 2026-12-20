package otlp

import (
	"context"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/abhimanyu840/Zenvora/gateway/internal/auth"
	"github.com/abhimanyu840/Zenvora/gateway/internal/budget"
	"github.com/abhimanyu840/Zenvora/gateway/internal/sink"
	ingestv1 "github.com/abhimanyu840/Zenvora/proto/gen/go/zenvora/ingest/v1"
	logsv1 "go.opentelemetry.io/proto/otlp/collector/logs/v1"
	metricsv1 "go.opentelemetry.io/proto/otlp/collector/metrics/v1"
	commonv1 "go.opentelemetry.io/proto/otlp/common/v1"
	otlp_logsv1 "go.opentelemetry.io/proto/otlp/logs/v1"
	otlp_metricsv1 "go.opentelemetry.io/proto/otlp/metrics/v1"
	resourcev1 "go.opentelemetry.io/proto/otlp/resource/v1"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/encoding/protojson"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/timestamppb"
)

// DefaultMaxBodyBytes caps OTLP HTTP request bodies at 16 MiB.
const DefaultMaxBodyBytes int64 = 16 << 20

const defaultHostID = "otlp-unknown"

// Server handles OTLP gRPC and HTTP metrics/logs ingestion with DualAuthenticator.
type Server struct {
	auth         *auth.DualAuthenticator
	sink         sink.Sink
	budget       *budget.Limiter
	onReject     budget.RejectFunc
	onGRPCReject budget.RejectFunc
	maxBodyBytes int64
}

// NewServer creates an OTLP Server backed by DualAuthenticator and sink.Sink.
func NewServer(authenticator *auth.DualAuthenticator, s sink.Sink) *Server {
	return &Server{
		auth:         authenticator,
		sink:         s,
		maxBodyBytes: DefaultMaxBodyBytes,
	}
}

// SetBudgetLimiter attaches an optional per-tenant rate/concurrency limiter
// evaluated post-authentication using Identity.TenantID.
func (s *Server) SetBudgetLimiter(l *budget.Limiter) {
	s.budget = l
}

// SetMaxBodyBytes overrides the maximum allowed OTLP HTTP body size in bytes.
// Non-positive values are ignored.
func (s *Server) SetMaxBodyBytes(n int64) {
	if n > 0 {
		s.maxBodyBytes = n
	}
}

// SetRejectCallback attaches an optional callback notified on HTTP (and gRPC,
// unless SetGRPCRejectCallback is set) budget and body-size rejections.
func (s *Server) SetRejectCallback(fn budget.RejectFunc) {
	s.onReject = fn
}

// SetGRPCRejectCallback attaches an optional callback notified on gRPC budget
// rejections only, allowing callers to track gRPC rejections separately from
// HTTP handlers wrapped by middleware.
func (s *Server) SetGRPCRejectCallback(fn budget.RejectFunc) {
	s.onGRPCReject = fn
}

func (s *Server) recordReject(reason budget.RejectReason, tenantID string) {
	if s.onReject != nil {
		s.onReject("otlp", reason, tenantID)
	}
}

func (s *Server) recordGRPCReject(reason budget.RejectReason, tenantID string) {
	if s.onGRPCReject != nil {
		s.onGRPCReject("otlp", reason, tenantID)
		return
	}
	if s.onReject != nil {
		s.onReject("otlp", reason, tenantID)
	}
}

// MetricsService returns a gRPC MetricsServiceServer bound to this Server.
func (s *Server) MetricsService() metricsv1.MetricsServiceServer {
	return &metricsGRPCServer{srv: s}
}

// LogsService returns a gRPC LogsServiceServer bound to this Server.
func (s *Server) LogsService() logsv1.LogsServiceServer {
	return &logsGRPCServer{srv: s}
}

// RegisterHTTP mounts OTLP HTTP endpoints (/v1/metrics, /v1/logs, /v1/traces) on mux.
func (s *Server) RegisterHTTP(mux *http.ServeMux) {
	mux.HandleFunc("/v1/metrics", s.HandleMetricsHTTP)
	mux.HandleFunc("/v1/logs", s.HandleLogsHTTP)
	mux.HandleFunc("/v1/traces", s.HandleTracesHTTP)
}

type metricsGRPCServer struct {
	metricsv1.UnimplementedMetricsServiceServer
	srv *Server
}

func (m *metricsGRPCServer) Export(ctx context.Context, req *metricsv1.ExportMetricsServiceRequest) (*metricsv1.ExportMetricsServiceResponse, error) {
	id, err := m.srv.auth.AuthenticateGRPC(ctx)
	if err != nil {
		return nil, err
	}
	if m.srv.budget != nil {
		release, ok, _, reason := m.srv.budget.AcquireWithReason(id.TenantID)
		if !ok {
			m.srv.recordGRPCReject(reason, id.TenantID)
			return nil, status.Error(codes.ResourceExhausted, "tenant request budget exceeded")
		}
		defer release()
	}
	if err := m.srv.ingestMetrics(ctx, id, req); err != nil {
		return nil, status.Errorf(codes.Internal, "ingest otlp metrics: %v", err)
	}
	return &metricsv1.ExportMetricsServiceResponse{}, nil
}

type logsGRPCServer struct {
	logsv1.UnimplementedLogsServiceServer
	srv *Server
}

func (l *logsGRPCServer) Export(ctx context.Context, req *logsv1.ExportLogsServiceRequest) (*logsv1.ExportLogsServiceResponse, error) {
	id, err := l.srv.auth.AuthenticateGRPC(ctx)
	if err != nil {
		return nil, err
	}
	if l.srv.budget != nil {
		release, ok, _, reason := l.srv.budget.AcquireWithReason(id.TenantID)
		if !ok {
			l.srv.recordGRPCReject(reason, id.TenantID)
			return nil, status.Error(codes.ResourceExhausted, "tenant request budget exceeded")
		}
		defer release()
	}
	if err := l.srv.ingestLogs(ctx, id, req); err != nil {
		return nil, status.Errorf(codes.Internal, "ingest otlp logs: %v", err)
	}
	return &logsv1.ExportLogsServiceResponse{}, nil
}

// HandleMetricsHTTP handles POST /v1/metrics for protobuf and JSON OTLP payloads.
func (s *Server) HandleMetricsHTTP(w http.ResponseWriter, r *http.Request) {
	id, body, isJSON, release, ok := s.authenticateAndReadHTTP(w, r)
	if !ok {
		return
	}
	if release != nil {
		defer release()
	}
	req := &metricsv1.ExportMetricsServiceRequest{}
	if err := unmarshalOTLP(body, isJSON, req); err != nil {
		http.Error(w, "invalid OTLP metrics payload: "+err.Error(), http.StatusBadRequest)
		return
	}
	if err := s.ingestMetrics(r.Context(), id, req); err != nil {
		http.Error(w, "failed to publish metrics: "+err.Error(), http.StatusInternalServerError)
		return
	}
	writeOTLPResponse(w, isJSON, &metricsv1.ExportMetricsServiceResponse{})
}

// HandleLogsHTTP handles POST /v1/logs for protobuf and JSON OTLP payloads.
func (s *Server) HandleLogsHTTP(w http.ResponseWriter, r *http.Request) {
	id, body, isJSON, release, ok := s.authenticateAndReadHTTP(w, r)
	if !ok {
		return
	}
	if release != nil {
		defer release()
	}
	req := &logsv1.ExportLogsServiceRequest{}
	if err := unmarshalOTLP(body, isJSON, req); err != nil {
		http.Error(w, "invalid OTLP logs payload: "+err.Error(), http.StatusBadRequest)
		return
	}
	if err := s.ingestLogs(r.Context(), id, req); err != nil {
		http.Error(w, "failed to publish logs: "+err.Error(), http.StatusInternalServerError)
		return
	}
	writeOTLPResponse(w, isJSON, &logsv1.ExportLogsServiceResponse{})
}

func (s *Server) authenticateAndReadHTTP(w http.ResponseWriter, r *http.Request) (auth.Identity, []byte, bool, func(), bool) {
	id, err := s.auth.AuthenticateHTTP(r)
	if err != nil {
		if errors.Is(err, auth.ErrUnauthenticated) {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return auth.Identity{}, nil, false, nil, false
		}
		http.Error(w, "authentication error", http.StatusInternalServerError)
		return auth.Identity{}, nil, false, nil, false
	}
	var release func()
	if s.budget != nil {
		var ok bool
		var retryAfter int
		var reason budget.RejectReason
		release, ok, retryAfter, reason = s.budget.AcquireWithReason(id.TenantID)
		if !ok {
			s.recordReject(reason, id.TenantID)
			budget.WriteHTTPTooManyRequests(w, retryAfter)
			return auth.Identity{}, nil, false, nil, false
		}
	}
	if r.Method != http.MethodPost {
		if release != nil {
			release()
		}
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return auth.Identity{}, nil, false, nil, false
	}

	isJSON, err := isJSONContentType(r.Header.Get("Content-Type"))
	if err != nil {
		if release != nil {
			release()
		}
		http.Error(w, err.Error(), http.StatusUnsupportedMediaType)
		return auth.Identity{}, nil, false, nil, false
	}

	limit := s.maxBodyBytes
	if limit <= 0 {
		limit = DefaultMaxBodyBytes
	}
	r.Body = http.MaxBytesReader(w, r.Body, limit)
	body, err := io.ReadAll(r.Body)
	if err != nil {
		if release != nil {
			release()
		}
		var maxErr *http.MaxBytesError
		if errors.As(err, &maxErr) {
			s.recordReject(budget.ReasonBodySize, id.TenantID)
			http.Error(w, "request body too large", http.StatusRequestEntityTooLarge)
			return auth.Identity{}, nil, false, nil, false
		}
		http.Error(w, "read request body", http.StatusBadRequest)
		return auth.Identity{}, nil, false, nil, false
	}
	return id, body, isJSON, release, true
}

func isJSONContentType(raw string) (bool, error) {
	if strings.TrimSpace(raw) == "" {
		return false, nil
	}
	mediaType, _, err := mime.ParseMediaType(raw)
	if err != nil {
		return false, fmt.Errorf("invalid Content-Type")
	}
	switch mediaType {
	case "application/x-protobuf", "application/protobuf":
		return false, nil
	case "application/json":
		return true, nil
	default:
		return false, fmt.Errorf("unsupported Content-Type %q", mediaType)
	}
}

func unmarshalOTLP(body []byte, isJSON bool, msg proto.Message) error {
	if isJSON {
		return protojson.UnmarshalOptions{DiscardUnknown: true}.Unmarshal(body, msg)
	}
	return proto.Unmarshal(body, msg)
}

func writeOTLPResponse(w http.ResponseWriter, isJSON bool, msg proto.Message) {
	var (
		out []byte
		err error
	)
	if isJSON {
		w.Header().Set("Content-Type", "application/json")
		out, err = protojson.Marshal(msg)
	} else {
		w.Header().Set("Content-Type", "application/x-protobuf")
		out, err = proto.Marshal(msg)
	}
	if err != nil {
		http.Error(w, "marshal response", http.StatusInternalServerError)
		return
	}
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(out)
}

func (s *Server) ingestMetrics(ctx context.Context, id auth.Identity, req *metricsv1.ExportMetricsServiceRequest) error {
	if req == nil || len(req.GetResourceMetrics()) == 0 {
		return nil
	}
	now := timestamppb.Now()
	for _, rm := range req.GetResourceMetrics() {
		resAttrs := attributesToMap(rm.GetResource().GetAttributes())
		hostID := deriveHostID(rm.GetResource(), id.HostID)
		var samples []*ingestv1.MetricSample

		for _, sm := range rm.GetScopeMetrics() {
			for _, m := range sm.GetMetrics() {
				name := m.GetName()
				unit := m.GetUnit()
				switch data := m.GetData().(type) {
				case *otlp_metricsv1.Metric_Gauge:
					for _, dp := range data.Gauge.GetDataPoints() {
						samples = append(samples, &ingestv1.MetricSample{
							MetricName: name,
							Unit:       unit,
							Kind:       ingestv1.MetricKind_METRIC_KIND_GAUGE,
							Labels:     mergeLabels(resAttrs, dp.GetAttributes()),
							Timestamp:  nanoToTimestamp(dp.GetTimeUnixNano()),
							Value:      numberPointFloat(dp),
						})
					}
				case *otlp_metricsv1.Metric_Sum:
					kind := ingestv1.MetricKind_METRIC_KIND_GAUGE
					if data.Sum.GetIsMonotonic() {
						kind = ingestv1.MetricKind_METRIC_KIND_COUNTER
					}
					for _, dp := range data.Sum.GetDataPoints() {
						val := numberPointFloat(dp)
						sample := &ingestv1.MetricSample{
							MetricName: name,
							Unit:       unit,
							Kind:       kind,
							Labels:     mergeLabels(resAttrs, dp.GetAttributes()),
							Timestamp:  nanoToTimestamp(dp.GetTimeUnixNano()),
							Value:      val,
						}
						if kind == ingestv1.MetricKind_METRIC_KIND_COUNTER && val >= 0 {
							sample.CounterValue = uint64(val)
						}
						samples = append(samples, sample)
					}
				case *otlp_metricsv1.Metric_Histogram:
					for _, dp := range data.Histogram.GetDataPoints() {
						lbls := mergeLabels(resAttrs, dp.GetAttributes())
						ts := nanoToTimestamp(dp.GetTimeUnixNano())
						samples = append(samples, &ingestv1.MetricSample{
							MetricName:   name + "_count",
							Unit:         unit,
							Kind:         ingestv1.MetricKind_METRIC_KIND_COUNTER,
							Labels:       lbls,
							Timestamp:    ts,
							Value:        float64(dp.GetCount()),
							CounterValue: dp.GetCount(),
						})
						if dp.Sum != nil {
							samples = append(samples, &ingestv1.MetricSample{
								MetricName: name + "_sum",
								Unit:       unit,
								Kind:       ingestv1.MetricKind_METRIC_KIND_GAUGE,
								Labels:     lbls,
								Timestamp:  ts,
								Value:      dp.GetSum(),
							})
						}
					}
				case *otlp_metricsv1.Metric_Summary:
					for _, dp := range data.Summary.GetDataPoints() {
						lbls := mergeLabels(resAttrs, dp.GetAttributes())
						ts := nanoToTimestamp(dp.GetTimeUnixNano())
						samples = append(samples,
							&ingestv1.MetricSample{
								MetricName:   name + "_count",
								Unit:         unit,
								Kind:         ingestv1.MetricKind_METRIC_KIND_COUNTER,
								Labels:       lbls,
								Timestamp:    ts,
								Value:        float64(dp.GetCount()),
								CounterValue: dp.GetCount(),
							},
							&ingestv1.MetricSample{
								MetricName: name + "_sum",
								Unit:       unit,
								Kind:       ingestv1.MetricKind_METRIC_KIND_GAUGE,
								Labels:     lbls,
								Timestamp:  ts,
								Value:      dp.GetSum(),
							},
						)
					}
				}
			}
		}

		if len(samples) == 0 {
			continue
		}
		env := &ingestv1.Envelope{
			TenantId:      id.TenantID,
			HostId:        hostID,
			SchemaVersion: 1,
			SentAt:        now,
			Payload: &ingestv1.Envelope_Metrics{
				Metrics: &ingestv1.MetricBatch{Samples: samples},
			},
		}
		if err := s.sink.Publish(ctx, env); err != nil {
			return err
		}
	}
	return nil
}

func (s *Server) ingestLogs(ctx context.Context, id auth.Identity, req *logsv1.ExportLogsServiceRequest) error {
	if req == nil || len(req.GetResourceLogs()) == 0 {
		return nil
	}
	now := timestamppb.Now()
	for _, rl := range req.GetResourceLogs() {
		resAttrs := attributesToMap(rl.GetResource().GetAttributes())
		hostID := deriveHostID(rl.GetResource(), id.HostID)
		var records []*ingestv1.LogRecord

		for _, sl := range rl.GetScopeLogs() {
			source := sl.GetScope().GetName()
			if source == "" {
				source = "otlp"
			}
			for _, lr := range sl.GetLogRecords() {
				tsNano := lr.GetTimeUnixNano()
				if tsNano == 0 {
					tsNano = lr.GetObservedTimeUnixNano()
				}
				records = append(records, &ingestv1.LogRecord{
					Timestamp:  nanoToTimestamp(tsNano),
					Severity:   mapLogSeverity(lr.GetSeverityNumber()),
					Source:     source,
					Body:       anyValueToString(lr.GetBody()),
					Attributes: mergeLabels(resAttrs, lr.GetAttributes()),
				})
			}
		}

		if len(records) == 0 {
			continue
		}
		env := &ingestv1.Envelope{
			TenantId:      id.TenantID,
			HostId:        hostID,
			SchemaVersion: 1,
			SentAt:        now,
			Payload: &ingestv1.Envelope_Logs{
				Logs: &ingestv1.LogBatch{Records: records},
			},
		}
		if err := s.sink.Publish(ctx, env); err != nil {
			return err
		}
	}
	return nil
}

func deriveHostID(res *resourcev1.Resource, fallbackHostID string) string {
	attrs := attributesToMap(res.GetAttributes())
	for _, key := range []string{"host.name", "host.id", "service.name"} {
		if v := strings.TrimSpace(attrs[key]); v != "" {
			return v
		}
	}
	if strings.TrimSpace(fallbackHostID) != "" {
		return fallbackHostID
	}
	return defaultHostID
}

func attributesToMap(kvs []*commonv1.KeyValue) map[string]string {
	if len(kvs) == 0 {
		return map[string]string{}
	}
	out := make(map[string]string, len(kvs))
	for _, kv := range kvs {
		if kv == nil || kv.GetKey() == "" || kv.GetKey() == "tenant.id" {
			continue
		}
		out[kv.GetKey()] = anyValueToString(kv.GetValue())
	}
	return out
}

func mergeLabels(base map[string]string, extra []*commonv1.KeyValue) map[string]string {
	out := make(map[string]string, len(base)+len(extra))
	for k, v := range base {
		out[k] = v
	}
	for _, kv := range extra {
		if kv == nil || kv.GetKey() == "" || kv.GetKey() == "tenant.id" {
			continue
		}
		out[kv.GetKey()] = anyValueToString(kv.GetValue())
	}
	return out
}

func anyValueToString(av *commonv1.AnyValue) string {
	if av == nil {
		return ""
	}
	switch v := av.GetValue().(type) {
	case *commonv1.AnyValue_StringValue:
		return v.StringValue
	case *commonv1.AnyValue_BoolValue:
		return strconv.FormatBool(v.BoolValue)
	case *commonv1.AnyValue_IntValue:
		return strconv.FormatInt(v.IntValue, 10)
	case *commonv1.AnyValue_DoubleValue:
		return strconv.FormatFloat(v.DoubleValue, 'f', -1, 64)
	case *commonv1.AnyValue_BytesValue:
		return string(v.BytesValue)
	default:
		return av.String()
	}
}

func numberPointFloat(dp *otlp_metricsv1.NumberDataPoint) float64 {
	if dp == nil {
		return 0
	}
	switch v := dp.GetValue().(type) {
	case *otlp_metricsv1.NumberDataPoint_AsDouble:
		return v.AsDouble
	case *otlp_metricsv1.NumberDataPoint_AsInt:
		return float64(v.AsInt)
	default:
		return 0
	}
}

func nanoToTimestamp(ns uint64) *timestamppb.Timestamp {
	if ns == 0 {
		return timestamppb.Now()
	}
	return timestamppb.New(time.Unix(0, int64(ns)).UTC())
}

func mapLogSeverity(sev otlp_logsv1.SeverityNumber) ingestv1.LogSeverity {
	switch {
	case sev >= otlp_logsv1.SeverityNumber_SEVERITY_NUMBER_FATAL:
		return ingestv1.LogSeverity_LOG_SEVERITY_FATAL
	case sev >= otlp_logsv1.SeverityNumber_SEVERITY_NUMBER_ERROR:
		return ingestv1.LogSeverity_LOG_SEVERITY_ERROR
	case sev >= otlp_logsv1.SeverityNumber_SEVERITY_NUMBER_WARN:
		return ingestv1.LogSeverity_LOG_SEVERITY_WARN
	case sev >= otlp_logsv1.SeverityNumber_SEVERITY_NUMBER_INFO:
		return ingestv1.LogSeverity_LOG_SEVERITY_INFO
	case sev >= otlp_logsv1.SeverityNumber_SEVERITY_NUMBER_DEBUG:
		return ingestv1.LogSeverity_LOG_SEVERITY_DEBUG
	case sev >= otlp_logsv1.SeverityNumber_SEVERITY_NUMBER_TRACE:
		return ingestv1.LogSeverity_LOG_SEVERITY_TRACE
	default:
		return ingestv1.LogSeverity_LOG_SEVERITY_UNSPECIFIED
	}
}
