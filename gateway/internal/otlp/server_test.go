package otlp

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/abhimanyu840/Zenvora/gateway/internal/auth"
	"github.com/abhimanyu840/Zenvora/gateway/internal/budget"
	"github.com/abhimanyu840/Zenvora/storage/writer"
	ingestv1 "github.com/abhimanyu840/Zenvora/proto/gen/go/zenvora/ingest/v1"
	"github.com/google/uuid"
	logsv1 "go.opentelemetry.io/proto/otlp/collector/logs/v1"
	metricsv1 "go.opentelemetry.io/proto/otlp/collector/metrics/v1"
	tracev1 "go.opentelemetry.io/proto/otlp/collector/trace/v1"
	commonv1 "go.opentelemetry.io/proto/otlp/common/v1"
	otlp_logsv1 "go.opentelemetry.io/proto/otlp/logs/v1"
	otlp_metricsv1 "go.opentelemetry.io/proto/otlp/metrics/v1"
	resourcev1 "go.opentelemetry.io/proto/otlp/resource/v1"
	otlp_tracev1 "go.opentelemetry.io/proto/otlp/trace/v1"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/encoding/protojson"
	"google.golang.org/protobuf/proto"
)

type stubVerifier struct {
	tokens map[string]string
}

func (s *stubVerifier) VerifyToken(_ context.Context, tokenHash string) (string, time.Time, bool, error) {
	tenantID, ok := s.tokens[tokenHash]
	if !ok {
		return "", time.Time{}, false, nil
	}
	return tenantID, time.Now().Add(time.Hour), true, nil
}

type recordingSink struct {
	mu        sync.Mutex
	envelopes []*ingestv1.Envelope
}

func (r *recordingSink) Publish(_ context.Context, env *ingestv1.Envelope) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.envelopes = append(r.envelopes, env)
	return nil
}

func (r *recordingSink) Close() error { return nil }

func sha256Hex(raw string) string {
	sum := sha256.Sum256([]byte(raw))
	return hex.EncodeToString(sum[:])
}

func newTestOTLPServer(t *testing.T, tenantID, token string) (*Server, *recordingSink) {
	t.Helper()
	verifier := &stubVerifier{
		tokens: map[string]string{
			sha256Hex(token): tenantID,
		},
	}
	authenticator := auth.NewDualAuthenticator(verifier)
	rec := &recordingSink{}
	return NewServer(authenticator, rec), rec
}

func sampleMetricsRequest(spoofedTenant string) *metricsv1.ExportMetricsServiceRequest {
	return &metricsv1.ExportMetricsServiceRequest{
		ResourceMetrics: []*otlp_metricsv1.ResourceMetrics{
			{
				Resource: &resourcev1.Resource{
					Attributes: []*commonv1.KeyValue{
						{Key: "host.name", Value: &commonv1.AnyValue{Value: &commonv1.AnyValue_StringValue{StringValue: "app-node-01"}}},
						{Key: "tenant.id", Value: &commonv1.AnyValue{Value: &commonv1.AnyValue_StringValue{StringValue: spoofedTenant}}},
					},
				},
				ScopeMetrics: []*otlp_metricsv1.ScopeMetrics{
					{
						Metrics: []*otlp_metricsv1.Metric{
							{
								Name: "system.cpu.utilization",
								Unit: "1",
								Data: &otlp_metricsv1.Metric_Gauge{
									Gauge: &otlp_metricsv1.Gauge{
										DataPoints: []*otlp_metricsv1.NumberDataPoint{
											{
												TimeUnixNano: uint64(time.Now().UnixNano()),
												Value:        &otlp_metricsv1.NumberDataPoint_AsDouble{AsDouble: 0.72},
												Attributes: []*commonv1.KeyValue{
													{Key: "cpu", Value: &commonv1.AnyValue{Value: &commonv1.AnyValue_StringValue{StringValue: "cpu0"}}},
												},
											},
										},
									},
								},
							},
						},
					},
				},
			},
		},
	}
}

func sampleLogsRequest(spoofedTenant string) *logsv1.ExportLogsServiceRequest {
	return &logsv1.ExportLogsServiceRequest{
		ResourceLogs: []*otlp_logsv1.ResourceLogs{
			{
				Resource: &resourcev1.Resource{
					Attributes: []*commonv1.KeyValue{
						{Key: "service.name", Value: &commonv1.AnyValue{Value: &commonv1.AnyValue_StringValue{StringValue: "checkout-api"}}},
						{Key: "tenant.id", Value: &commonv1.AnyValue{Value: &commonv1.AnyValue_StringValue{StringValue: spoofedTenant}}},
					},
				},
				ScopeLogs: []*otlp_logsv1.ScopeLogs{
					{
						LogRecords: []*otlp_logsv1.LogRecord{
							{
								TimeUnixNano:   uint64(time.Now().UnixNano()),
								SeverityNumber: otlp_logsv1.SeverityNumber_SEVERITY_NUMBER_ERROR,
								Body:           &commonv1.AnyValue{Value: &commonv1.AnyValue_StringValue{StringValue: "database connection timeout"}},
							},
						},
					},
				},
			},
		},
	}
}

func TestOTLPHTTPMetricsAndLogs(t *testing.T) {
	realTenant := uuid.New().String()
	spoofedTenant := uuid.New().String()
	token := "otlp_secret_token"

	srv, rec := newTestOTLPServer(t, realTenant, token)
	mux := http.NewServeMux()
	srv.RegisterHTTP(mux)

	t.Run("POST /v1/metrics protobuf binds tenant_id from auth and ignores tenant.id attr", func(t *testing.T) {
		payload, err := proto.Marshal(sampleMetricsRequest(spoofedTenant))
		if err != nil {
			t.Fatalf("marshal otlp metrics: %v", err)
		}
		req := httptest.NewRequest(http.MethodPost, "/v1/metrics", bytes.NewReader(payload))
		req.Header.Set("Content-Type", "application/x-protobuf")
		req.Header.Set("Authorization", "Bearer "+token)
		req.Header.Set("X-Tenant-ID", spoofedTenant)

		w := httptest.NewRecorder()
		mux.ServeHTTP(w, req)

		if w.Code != http.StatusOK {
			t.Fatalf("expected 200 OK, got %d: %s", w.Code, w.Body.String())
		}
		if len(rec.envelopes) != 1 {
			t.Fatalf("expected 1 envelope, got %d", len(rec.envelopes))
		}
		env := rec.envelopes[0]
		if env.GetTenantId() != realTenant {
			t.Fatalf("expected tenant_id %s, got %s", realTenant, env.GetTenantId())
		}
		if env.GetHostId() != "app-node-01" {
			t.Fatalf("expected host_id app-node-01, got %s", env.GetHostId())
		}
		samples := env.GetMetrics().GetSamples()
		if len(samples) != 1 || samples[0].GetMetricName() != "system.cpu.utilization" || samples[0].GetValue() != 0.72 {
			t.Fatalf("unexpected metric samples: %+v", samples)
		}
	})

	t.Run("POST /v1/logs JSON decodes and publishes Envelope_Logs", func(t *testing.T) {
		rec.envelopes = nil
		payload, err := protojson.Marshal(sampleLogsRequest(spoofedTenant))
		if err != nil {
			t.Fatalf("marshal otlp logs json: %v", err)
		}
		req := httptest.NewRequest(http.MethodPost, "/v1/logs", bytes.NewReader(payload))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Authorization", "Bearer "+token)

		w := httptest.NewRecorder()
		mux.ServeHTTP(w, req)

		if w.Code != http.StatusOK {
			t.Fatalf("expected 200 OK, got %d: %s", w.Code, w.Body.String())
		}
		if len(rec.envelopes) != 1 {
			t.Fatalf("expected 1 envelope, got %d", len(rec.envelopes))
		}
		env := rec.envelopes[0]
		if env.GetTenantId() != realTenant || env.GetHostId() != "checkout-api" {
			t.Fatalf("unexpected envelope identity: tenant=%s host=%s", env.GetTenantId(), env.GetHostId())
		}
		records := env.GetLogs().GetRecords()
		if len(records) != 1 || records[0].GetBody() != "database connection timeout" || records[0].GetSeverity() != ingestv1.LogSeverity_LOG_SEVERITY_ERROR {
			t.Fatalf("unexpected log records: %+v", records)
		}
	})

	t.Run("rejects unauthenticated request with 401", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodPost, "/v1/metrics", strings.NewReader("{}"))
		req.Header.Set("X-Tenant-ID", spoofedTenant)
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, req)
		if w.Code != http.StatusUnauthorized {
			t.Fatalf("expected 401, got %d", w.Code)
		}
	})

	t.Run("enforces 64 MiB MaxBytesReader limit with 413", func(t *testing.T) {
		srv.maxBodyBytes = 128
		defer func() { srv.maxBodyBytes = DefaultMaxBodyBytes }()

		oversized := bytes.Repeat([]byte("a"), 256)
		req := httptest.NewRequest(http.MethodPost, "/v1/metrics", bytes.NewReader(oversized))
		req.Header.Set("Content-Type", "application/x-protobuf")
		req.Header.Set("Authorization", "Bearer "+token)

		w := httptest.NewRecorder()
		mux.ServeHTTP(w, req)
		if w.Code != http.StatusRequestEntityTooLarge {
			t.Fatalf("expected 413, got %d", w.Code)
		}
	})
}

func TestOTLPGRPCExport(t *testing.T) {
	realTenant := uuid.New().String()
	spoofedTenant := uuid.New().String()
	token := "otlp_grpc_token"

	srv, rec := newTestOTLPServer(t, realTenant, token)

	t.Run("gRPC MetricsService Export publishes normalized Envelope", func(t *testing.T) {
		ctx := metadata.NewIncomingContext(context.Background(), metadata.Pairs("authorization", "Bearer "+token))
		_, err := srv.MetricsService().Export(ctx, sampleMetricsRequest(spoofedTenant))
		if err != nil {
			t.Fatalf("expected nil error, got %v", err)
		}
		if len(rec.envelopes) != 1 || rec.envelopes[0].GetTenantId() != realTenant {
			t.Fatalf("unexpected envelopes: %+v", rec.envelopes)
		}
	})

	t.Run("gRPC LogsService Export rejects unauthenticated context", func(t *testing.T) {
		_, err := srv.LogsService().Export(context.Background(), sampleLogsRequest(spoofedTenant))
		if status.Code(err) != codes.Unauthenticated {
			t.Fatalf("expected Unauthenticated, got %v", err)
		}
	})
}

func TestOTLPDefaultsAndRejectCallbacks(t *testing.T) {
	if DefaultMaxBodyBytes != 16<<20 {
		t.Fatalf("DefaultMaxBodyBytes = %d, want %d (16 MiB)", DefaultMaxBodyBytes, 16<<20)
	}

	realTenant := uuid.New().String()
	token := "otlp_cb_token"
	srv, _ := newTestOTLPServer(t, realTenant, token)
	srv.SetMaxBodyBytes(64)
	srv.SetMaxBodyBytes(0) // ignored

	type rejectEvent struct {
		profile  string
		reason   budget.RejectReason
		tenantID string
	}
	var events []rejectEvent
	srv.SetRejectCallback(func(profile string, reason budget.RejectReason, tenantID string) {
		events = append(events, rejectEvent{profile: profile, reason: reason, tenantID: tenantID})
	})

	mux := http.NewServeMux()
	srv.RegisterHTTP(mux)

	// 1. Body size > 64 bytes -> 413 + ReasonBodySize.
	req413 := httptest.NewRequest(http.MethodPost, "/v1/metrics", bytes.NewReader(bytes.Repeat([]byte("a"), 128)))
	req413.Header.Set("Content-Type", "application/x-protobuf")
	req413.Header.Set("Authorization", "Bearer "+token)
	w413 := httptest.NewRecorder()
	mux.ServeHTTP(w413, req413)
	if w413.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("expected 413, got %d", w413.Code)
	}
	if len(events) != 1 || events[0].profile != "otlp" || events[0].reason != budget.ReasonBodySize || events[0].tenantID != realTenant {
		t.Fatalf("unexpected body_size reject event: %+v", events)
	}

	// 2. HTTP budget exhaustion -> 429 + ReasonRPS.
	srv.SetBudgetLimiter(budget.NewLimiter(budget.Config{
		RequestsPerSecond: 1,
		Burst:             1,
		MaxInFlight:       4,
		RetryAfterSeconds: 1,
	}))
	payload, err := proto.Marshal(sampleMetricsRequest(""))
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	srv.SetMaxBodyBytes(16 << 20)

	rOK := httptest.NewRequest(http.MethodPost, "/v1/metrics", bytes.NewReader(payload))
	rOK.Header.Set("Content-Type", "application/x-protobuf")
	rOK.Header.Set("Authorization", "Bearer "+token)
	wOK := httptest.NewRecorder()
	mux.ServeHTTP(wOK, rOK)
	if wOK.Code != http.StatusOK {
		t.Fatalf("first budget request expected 200, got %d", wOK.Code)
	}

	r429 := httptest.NewRequest(http.MethodPost, "/v1/metrics", bytes.NewReader(payload))
	r429.Header.Set("Content-Type", "application/x-protobuf")
	r429.Header.Set("Authorization", "Bearer "+token)
	w429 := httptest.NewRecorder()
	mux.ServeHTTP(w429, r429)
	if w429.Code != http.StatusTooManyRequests {
		t.Fatalf("second budget request expected 429, got %d", w429.Code)
	}
	if len(events) != 2 || events[1].profile != "otlp" || events[1].reason != budget.ReasonRPS {
		t.Fatalf("unexpected rps reject events: %+v", events)
	}

	// 3. gRPC budget exhaustion -> ResourceExhausted + ReasonRPS.
	ctx := metadata.NewIncomingContext(context.Background(), metadata.Pairs("authorization", "Bearer "+token))
	_, err = srv.MetricsService().Export(ctx, sampleMetricsRequest(""))
	if status.Code(err) != codes.ResourceExhausted {
		t.Fatalf("gRPC metrics expected ResourceExhausted, got %v", status.Code(err))
	}
	_, err = srv.LogsService().Export(ctx, sampleLogsRequest(""))
	if status.Code(err) != codes.ResourceExhausted {
		t.Fatalf("gRPC logs expected ResourceExhausted, got %v", status.Code(err))
	}
	if len(events) != 4 || events[2].profile != "otlp" || events[2].reason != budget.ReasonRPS || events[3].profile != "otlp" || events[3].reason != budget.ReasonRPS {
		t.Fatalf("unexpected gRPC reject events: %+v", events)
	}

	// 4. Separate gRPC reject callback overrides fallback for gRPC without firing HTTP callback.
	var grpcOnly []rejectEvent
	srv.SetGRPCRejectCallback(func(profile string, reason budget.RejectReason, tenantID string) {
		grpcOnly = append(grpcOnly, rejectEvent{profile: profile, reason: reason, tenantID: tenantID})
	})
	_, err = srv.MetricsService().Export(ctx, sampleMetricsRequest(""))
	if status.Code(err) != codes.ResourceExhausted {
		t.Fatalf("gRPC metrics with separate callback expected ResourceExhausted, got %v", status.Code(err))
	}
	if len(grpcOnly) != 1 || grpcOnly[0].profile != "otlp" || grpcOnly[0].reason != budget.ReasonRPS {
		t.Fatalf("unexpected grpcOnly events: %+v", grpcOnly)
	}
	if len(events) != 4 {
		t.Fatalf("HTTP reject callback should not have fired when gRPC callback is set; got len=%d", len(events))
	}
}

type traceRecordingSink struct {
	recordingSink
	spans []writer.SpanRecord
}

func (r *traceRecordingSink) PublishSpans(_ context.Context, spans []writer.SpanRecord) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.spans = append(r.spans, spans...)
	return nil
}

func newTestOTLPTracesServer(t *testing.T, tenantID, token string) (*Server, *traceRecordingSink) {
	t.Helper()
	verifier := &stubVerifier{
		tokens: map[string]string{
			sha256Hex(token): tenantID,
		},
	}
	authenticator := auth.NewDualAuthenticator(verifier)
	rec := &traceRecordingSink{}
	return NewServer(authenticator, rec), rec
}

func sampleTracesRequest(spoofedTenant string) *tracev1.ExportTraceServiceRequest {
	traceID := []byte{0x01, 0x23, 0x45, 0x67, 0x89, 0xab, 0xcd, 0xef, 0x01, 0x23, 0x45, 0x67, 0x89, 0xab, 0xcd, 0xef}
	spanID := []byte{0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0x88}
	parentID := []byte{0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff, 0x00, 0x11}
	startNS := uint64(1_700_000_000_000_000_000)
	endNS := startNS + 42_000_000
	return &tracev1.ExportTraceServiceRequest{
		ResourceSpans: []*otlp_tracev1.ResourceSpans{
			{
				Resource: &resourcev1.Resource{
					Attributes: []*commonv1.KeyValue{
						{Key: "service.name", Value: &commonv1.AnyValue{Value: &commonv1.AnyValue_StringValue{StringValue: "payments-api"}}},
						{Key: "tenant.id", Value: &commonv1.AnyValue{Value: &commonv1.AnyValue_StringValue{StringValue: spoofedTenant}}},
					},
				},
				ScopeSpans: []*otlp_tracev1.ScopeSpans{
					{
						Spans: []*otlp_tracev1.Span{
							{
								TraceId:           traceID,
								SpanId:            spanID,
								ParentSpanId:      parentID,
								Name:              "POST /charge",
								Kind:              otlp_tracev1.Span_SPAN_KIND_SERVER,
								StartTimeUnixNano: startNS,
								EndTimeUnixNano:   endNS,
								Attributes: []*commonv1.KeyValue{
									{Key: "http.method", Value: &commonv1.AnyValue{Value: &commonv1.AnyValue_StringValue{StringValue: "POST"}}},
									{Key: "tenant.id", Value: &commonv1.AnyValue{Value: &commonv1.AnyValue_StringValue{StringValue: spoofedTenant}}},
								},
								Events: []*otlp_tracev1.Span_Event{
									{
										TimeUnixNano: startNS + 5_000_000,
										Name:         "card.authorized",
										Attributes: []*commonv1.KeyValue{
											{Key: "provider", Value: &commonv1.AnyValue{Value: &commonv1.AnyValue_StringValue{StringValue: "stripe"}}},
											{Key: "tenant.id", Value: &commonv1.AnyValue{Value: &commonv1.AnyValue_StringValue{StringValue: spoofedTenant}}},
										},
									},
								},
								Status: &otlp_tracev1.Status{
									Code:    otlp_tracev1.Status_STATUS_CODE_OK,
									Message: "charged",
								},
							},
						},
					},
				},
			},
		},
	}
}

func TestOTLPTraces_HTTPAndGRPCRoundTrip(t *testing.T) {
	realTenant := uuid.New().String()
	token := "otlp_trace_token"
	srv, rec := newTestOTLPTracesServer(t, realTenant, token)
	mux := http.NewServeMux()
	srv.RegisterHTTP(mux)

	assertSpan := func(t *testing.T, sp writer.SpanRecord) {
		t.Helper()
		if sp.TenantID != realTenant {
			t.Fatalf("tenant_id = %q, want %q", sp.TenantID, realTenant)
		}
		if len(sp.TraceID) != 32 || sp.TraceID != "0123456789abcdef0123456789abcdef" {
			t.Fatalf("trace_id = %q", sp.TraceID)
		}
		if len(sp.SpanID) != 16 || sp.SpanID != "1122334455667788" {
			t.Fatalf("span_id = %q", sp.SpanID)
		}
		if len(sp.ParentSpanID) != 16 || sp.ParentSpanID != "aabbccddeeff0011" {
			t.Fatalf("parent_span_id = %q", sp.ParentSpanID)
		}
		if sp.ServiceName != "payments-api" || sp.SpanName != "POST /charge" {
			t.Fatalf("unexpected service/span: %s / %s", sp.ServiceName, sp.SpanName)
		}
		if sp.SpanKind != "SERVER" || sp.DurationNS != 42_000_000 || sp.StatusCode != "OK" {
			t.Fatalf("unexpected kind/duration/status: %s / %d / %s", sp.SpanKind, sp.DurationNS, sp.StatusCode)
		}
		if !strings.Contains(sp.EventsJSON, "card.authorized") {
			t.Fatalf("expected events_json to contain card.authorized, got %s", sp.EventsJSON)
		}
	}

	t.Run("HTTP protobuf", func(t *testing.T) {
		rec.spans = nil
		body, err := proto.Marshal(sampleTracesRequest(""))
		if err != nil {
			t.Fatalf("marshal traces proto: %v", err)
		}
		req := httptest.NewRequest(http.MethodPost, "/v1/traces", bytes.NewReader(body))
		req.Header.Set("Content-Type", "application/x-protobuf")
		req.Header.Set("Authorization", "Bearer "+token)
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, req)
		if w.Code != http.StatusOK {
			t.Fatalf("expected 200 OK, got %d: %s", w.Code, w.Body.String())
		}
		if len(rec.spans) != 1 {
			t.Fatalf("expected 1 span, got %d", len(rec.spans))
		}
		assertSpan(t, rec.spans[0])
	})

	t.Run("HTTP JSON", func(t *testing.T) {
		rec.spans = nil
		body, err := protojson.Marshal(sampleTracesRequest(""))
		if err != nil {
			t.Fatalf("marshal traces json: %v", err)
		}
		req := httptest.NewRequest(http.MethodPost, "/v1/traces", bytes.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Authorization", "Bearer "+token)
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, req)
		if w.Code != http.StatusOK {
			t.Fatalf("expected 200 OK, got %d: %s", w.Code, w.Body.String())
		}
		if len(rec.spans) != 1 {
			t.Fatalf("expected 1 span, got %d", len(rec.spans))
		}
		assertSpan(t, rec.spans[0])
	})

	t.Run("gRPC Export", func(t *testing.T) {
		rec.spans = nil
		ctx := metadata.NewIncomingContext(context.Background(), metadata.Pairs("authorization", "Bearer "+token))
		if _, err := srv.TracesService().Export(ctx, sampleTracesRequest("")); err != nil {
			t.Fatalf("gRPC TraceService.Export failed: %v", err)
		}
		if len(rec.spans) != 1 {
			t.Fatalf("expected 1 span, got %d", len(rec.spans))
		}
		assertSpan(t, rec.spans[0])
	})
}

func TestOTLPTraces_StripsSpoofedTenantID(t *testing.T) {
	realTenant := uuid.New().String()
	spoofedTenant := uuid.New().String()
	token := "otlp_trace_spoof_token"
	srv, rec := newTestOTLPTracesServer(t, realTenant, token)
	mux := http.NewServeMux()
	srv.RegisterHTTP(mux)

	body, err := proto.Marshal(sampleTracesRequest(spoofedTenant))
	if err != nil {
		t.Fatalf("marshal traces proto: %v", err)
	}
	req := httptest.NewRequest(http.MethodPost, "/v1/traces", bytes.NewReader(body))
	req.Header.Set("Content-Type", "application/x-protobuf")
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("X-Tenant-ID", spoofedTenant)

	w := httptest.NewRecorder()
	mux.ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("expected 200 OK, got %d: %s", w.Code, w.Body.String())
	}
	if len(rec.spans) != 1 {
		t.Fatalf("expected 1 span, got %d", len(rec.spans))
	}
	sp := rec.spans[0]
	if sp.TenantID != realTenant {
		t.Fatalf("TenantID = %q, want authenticated %q", sp.TenantID, realTenant)
	}
	if _, found := sp.ResourceAttrs["tenant.id"]; found {
		t.Fatalf("tenant.id must be stripped from resource_attrs")
	}
	if _, found := sp.SpanAttrs["tenant.id"]; found {
		t.Fatalf("tenant.id must be stripped from span_attrs")
	}
	if strings.Contains(sp.EventsJSON, "tenant.id") || strings.Contains(sp.EventsJSON, spoofedTenant) {
		t.Fatalf("tenant.id must be stripped from events_json, got %s", sp.EventsJSON)
	}
}

func TestOTLPTraces_Enforces16MiBBodyCapAndBudget(t *testing.T) {
	realTenant := uuid.New().String()
	token := "otlp_trace_budget_token"
	srv, _ := newTestOTLPTracesServer(t, realTenant, token)
	srv.SetMaxBodyBytes(128)
	var reasons []budget.RejectReason
	srv.SetRejectCallback(func(_ string, reason budget.RejectReason, _ string) {
		reasons = append(reasons, reason)
	})
	var grpcReasons []budget.RejectReason
	srv.SetGRPCRejectCallback(func(_ string, reason budget.RejectReason, _ string) {
		grpcReasons = append(grpcReasons, reason)
	})
	mux := http.NewServeMux()
	srv.RegisterHTTP(mux)

	req413 := httptest.NewRequest(http.MethodPost, "/v1/traces", bytes.NewReader(bytes.Repeat([]byte("z"), 256)))
	req413.Header.Set("Content-Type", "application/x-protobuf")
	req413.Header.Set("Authorization", "Bearer "+token)
	w413 := httptest.NewRecorder()
	mux.ServeHTTP(w413, req413)
	if w413.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("expected 413 on oversized body, got %d", w413.Code)
	}
	if len(reasons) != 1 || reasons[0] != budget.ReasonBodySize {
		t.Fatalf("expected ReasonBodySize callback, got %+v", reasons)
	}

	srv.SetMaxBodyBytes(DefaultMaxBodyBytes)
	srv.SetBudgetLimiter(budget.NewLimiter(budget.Config{
		RequestsPerSecond: 1,
		Burst:             1,
		MaxInFlight:       4,
		RetryAfterSeconds: 1,
	}))
	payload, _ := proto.Marshal(sampleTracesRequest(""))
	rOK := httptest.NewRequest(http.MethodPost, "/v1/traces", bytes.NewReader(payload))
	rOK.Header.Set("Content-Type", "application/x-protobuf")
	rOK.Header.Set("Authorization", "Bearer "+token)
	wOK := httptest.NewRecorder()
	mux.ServeHTTP(wOK, rOK)
	if wOK.Code != http.StatusOK {
		t.Fatalf("first trace request expected 200, got %d", wOK.Code)
	}

	r429 := httptest.NewRequest(http.MethodPost, "/v1/traces", bytes.NewReader(payload))
	r429.Header.Set("Content-Type", "application/x-protobuf")
	r429.Header.Set("Authorization", "Bearer "+token)
	w429 := httptest.NewRecorder()
	mux.ServeHTTP(w429, r429)
	if w429.Code != http.StatusTooManyRequests {
		t.Fatalf("second trace request expected 429, got %d", w429.Code)
	}
	if len(reasons) != 2 || reasons[1] != budget.ReasonRPS {
		t.Fatalf("expected ReasonRPS callback, got %+v", reasons)
	}

	ctx := metadata.NewIncomingContext(context.Background(), metadata.Pairs("authorization", "Bearer "+token))
	_, err := srv.TracesService().Export(ctx, sampleTracesRequest(""))
	if status.Code(err) != codes.ResourceExhausted {
		t.Fatalf("gRPC traces expected ResourceExhausted, got %v", status.Code(err))
	}
	if len(grpcReasons) != 1 || grpcReasons[0] != budget.ReasonRPS {
		t.Fatalf("expected gRPC ReasonRPS callback, got %+v", grpcReasons)
	}
}

func TestOTLPTraces_SkipsEmptyIDsAndCaps1MiB(t *testing.T) {
	realTenant := uuid.New().String()
	token := "otlp_trace_cap_token"
	srv, rec := newTestOTLPTracesServer(t, realTenant, token)
	ctx := metadata.NewIncomingContext(context.Background(), metadata.Pairs("authorization", "Bearer "+token))

	validTraceID := []byte{1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16}
	validSpanID := []byte{1, 2, 3, 4, 5, 6, 7, 8}
	req := &tracev1.ExportTraceServiceRequest{
		ResourceSpans: []*otlp_tracev1.ResourceSpans{
			{
				Resource: &resourcev1.Resource{
					Attributes: []*commonv1.KeyValue{
						{Key: "service.name", Value: &commonv1.AnyValue{Value: &commonv1.AnyValue_StringValue{StringValue: "huge-svc"}}},
					},
				},
				ScopeSpans: []*otlp_tracev1.ScopeSpans{
					{
						Spans: []*otlp_tracev1.Span{
							{TraceId: nil, SpanId: validSpanID, Name: "missing-trace-id"},
							{TraceId: validTraceID, SpanId: nil, Name: "missing-span-id"},
							{
								TraceId: validTraceID,
								SpanId:  validSpanID,
								Name:    "oversized-span",
								Attributes: []*commonv1.KeyValue{
									{Key: "big.attr", Value: &commonv1.AnyValue{Value: &commonv1.AnyValue_StringValue{StringValue: strings.Repeat("x", 900<<10)}}},
								},
								Events: []*otlp_tracev1.Span_Event{
									{
										Name: "big.event",
										Attributes: []*commonv1.KeyValue{
											{Key: "blob", Value: &commonv1.AnyValue{Value: &commonv1.AnyValue_StringValue{StringValue: strings.Repeat("y", 700<<10)}}},
										},
									},
								},
							},
						},
					},
				},
			},
		},
	}

	if _, err := srv.TracesService().Export(ctx, req); err != nil {
		t.Fatalf("Export failed: %v", err)
	}
	if len(rec.spans) != 1 || rec.spans[0].SpanName != "oversized-span" {
		t.Fatalf("expected only oversized-span to be ingested (empty IDs skipped), got %+v", rec.spans)
	}
	sp := rec.spans[0]
	resJSON, _ := json.Marshal(sp.ResourceAttrs)
	spanJSON, _ := json.Marshal(sp.SpanAttrs)
	total := len(resJSON) + len(spanJSON) + len(sp.EventsJSON)
	if total > writer.MaxSpanPayloadBytes {
		t.Fatalf("ingested span payload %d exceeds MaxSpanPayloadBytes %d", total, writer.MaxSpanPayloadBytes)
	}
}
