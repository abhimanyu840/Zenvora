package main

import (
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"sync"
	"sync/atomic"
	"time"

	"github.com/abhimanyu840/Zenvora/gateway/internal/budget"
	"github.com/abhimanyu840/Zenvora/gateway/internal/live"
)

var (
	budgetProfiles = [6]string{"agent", "otlp", "promwrite", "json", "live", "all"}
	budgetReasons  = [4]budget.RejectReason{
		budget.ReasonRPS,
		budget.ReasonInFlight,
		budget.ReasonCPUBudget,
		budget.ReasonBodySize,
	}
)

const defaultRejectLogInterval = 5 * time.Second

// gatewayMetrics holds bounded-cardinality, lock-free pipeline self-monitoring
// counters and gauges for the ingestion gateway.
// Forbidden labels (never emit): host_id, entity_id, external_id, target_ip,
// endpoint_url, request_id, series_id, error_message, secret_ref, tenant_id.
type gatewayMetrics struct {
	up               atomic.Int64
	ingestRequestsOK atomic.Uint64
	ingestRequestsEr atomic.Uint64
	rateLimited      atomic.Uint64
	inflightRequests atomic.Int64
	authReject       atomic.Uint64
	sinkErrors       atomic.Uint64
	budgetRejections [6][4]atomic.Uint64
	liveStatsFn      func() live.Stats
}

// SetLiveStatsProvider wires live.Hub stats into /metrics with zero tenant_id labels.
func (m *gatewayMetrics) SetLiveStatsProvider(fn func() live.Stats) {
	m.liveStatsFn = fn
}

func newGatewayMetrics() *gatewayMetrics {
	m := &gatewayMetrics{}
	m.up.Store(1)
	return m
}

func (m *gatewayMetrics) SetUp(up bool) {
	if up {
		m.up.Store(1)
	} else {
		m.up.Store(0)
	}
}

func (m *gatewayMetrics) IncIngestRequest(ok bool) {
	if ok {
		m.ingestRequestsOK.Add(1)
	} else {
		m.ingestRequestsEr.Add(1)
	}
}

func (m *gatewayMetrics) IncRateLimited() {
	m.rateLimited.Add(1)
}

func (m *gatewayMetrics) IncInflight() {
	m.inflightRequests.Add(1)
}

func (m *gatewayMetrics) DecInflight() {
	m.inflightRequests.Add(-1)
}

func (m *gatewayMetrics) IncAuthReject() {
	m.authReject.Add(1)
}

func (m *gatewayMetrics) IncSinkError() {
	m.sinkErrors.Add(1)
}

func budgetProfileIndex(profile string) int {
	for i, p := range budgetProfiles {
		if p == profile {
			return i
		}
	}
	return len(budgetProfiles) - 1 // "all"
}

func budgetReasonIndex(reason budget.RejectReason) (int, bool) {
	for i, r := range budgetReasons {
		if r == reason {
			return i, true
		}
	}
	return 0, false
}

// IncBudgetRejection increments the bounded (profile, reason) counter matrix.
// Unknown profiles fold into "all" and unknown reasons are ignored so series
// cardinality stays strictly capped at 6 x 4 = 24.
func (m *gatewayMetrics) IncBudgetRejection(profile string, reason budget.RejectReason) {
	ri, ok := budgetReasonIndex(reason)
	if !ok {
		return
	}
	pi := budgetProfileIndex(profile)
	m.budgetRejections[pi][ri].Add(1)
}

// throttledRejectLogger emits at most one warning log line per interval
// containing tenant_id (never exported as a Prometheus label) plus the count of
// suppressed rejections since the previous emitted line.
type throttledRejectLogger struct {
	mu         sync.Mutex
	interval   time.Duration
	lastLog    time.Time
	suppressed uint64
	nowFn      func() time.Time
	logFn      func(format string, args ...any)
}

func newThrottledRejectLogger(interval time.Duration) *throttledRejectLogger {
	if interval <= 0 {
		interval = defaultRejectLogInterval
	}
	return &throttledRejectLogger{
		interval: interval,
		nowFn:    time.Now,
		logFn:    log.Printf,
	}
}

func (l *throttledRejectLogger) Log(profile string, reason budget.RejectReason, tenantID string) {
	if l == nil {
		return
	}
	now := l.nowFn()
	l.mu.Lock()
	if !l.lastLog.IsZero() && now.Sub(l.lastLog) < l.interval {
		l.suppressed++
		l.mu.Unlock()
		return
	}
	suppressed := l.suppressed
	l.suppressed = 0
	l.lastLog = now
	l.mu.Unlock()

	l.logFn("budget reject profile=%s reason=%s tenant_id=%s suppressed=%d", profile, reason, tenantID, suppressed)
}

// makeBudgetRejectCallback builds a rejection callback. Pass isGRPC=true for
// gRPC surfaces (which bypass instrumentHTTPHandler) so legacy
// zenvora_pipeline_gateway_rate_limited_total tracks gRPC rejections without
// double-counting HTTP 429s.
func makeBudgetRejectCallback(metrics *gatewayMetrics, logger *throttledRejectLogger, isGRPC bool) budget.RejectFunc {
	return func(profile string, reason budget.RejectReason, tenantID string) {
		if metrics != nil {
			metrics.IncBudgetRejection(profile, reason)
			if isGRPC {
				metrics.IncRateLimited()
			}
		}
		if logger != nil {
			logger.Log(profile, reason, tenantID)
		}
	}
}

// ServeMetrics writes Prometheus text exposition format 0.0.4.
func (m *gatewayMetrics) ServeMetrics(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	w.Header().Set("Content-Type", "text/plain; version=0.0.4; charset=utf-8")
	w.WriteHeader(http.StatusOK)

	_, _ = fmt.Fprintf(w,
		"# HELP zenvora_pipeline_gateway_up Whether the Zenvora gateway process is up (1 = up, 0 = down).\n"+
			"# TYPE zenvora_pipeline_gateway_up gauge\n"+
			"zenvora_pipeline_gateway_up %d\n"+
			"# HELP zenvora_pipeline_gateway_ingest_requests_total Total HTTP ingest requests processed by result.\n"+
			"# TYPE zenvora_pipeline_gateway_ingest_requests_total counter\n"+
			"zenvora_pipeline_gateway_ingest_requests_total{result=\"ok\"} %d\n"+
			"zenvora_pipeline_gateway_ingest_requests_total{result=\"error\"} %d\n"+
			"# HELP zenvora_pipeline_gateway_rate_limited_total Total requests rejected due to rate or budget limits.\n"+
			"# TYPE zenvora_pipeline_gateway_rate_limited_total counter\n"+
			"zenvora_pipeline_gateway_rate_limited_total %d\n"+
			"# HELP zenvora_pipeline_gateway_inflight_requests Current number of in-flight HTTP requests.\n"+
			"# TYPE zenvora_pipeline_gateway_inflight_requests gauge\n"+
			"zenvora_pipeline_gateway_inflight_requests %d\n"+
			"# HELP zenvora_pipeline_gateway_auth_reject_total Total requests rejected due to authentication or authorization failure.\n"+
			"# TYPE zenvora_pipeline_gateway_auth_reject_total counter\n"+
			"zenvora_pipeline_gateway_auth_reject_total %d\n"+
			"# HELP zenvora_pipeline_gateway_sink_errors_total Total downstream sink write errors encountered by the gateway.\n"+
			"# TYPE zenvora_pipeline_gateway_sink_errors_total counter\n"+
			"zenvora_pipeline_gateway_sink_errors_total %d\n",
		m.up.Load(),
		m.ingestRequestsOK.Load(),
		m.ingestRequestsEr.Load(),
		m.rateLimited.Load(),
		m.inflightRequests.Load(),
		m.authReject.Load(),
		m.sinkErrors.Load(),
	)
	_, _ = fmt.Fprint(w,
		"# HELP zenvora_pipeline_gateway_budget_rejections_total Total requests rejected by per-tenant budget or body-size limits.\n"+
			"# TYPE zenvora_pipeline_gateway_budget_rejections_total counter\n",
	)
	for pi, p := range budgetProfiles {
		for ri, r := range budgetReasons {
			_, _ = fmt.Fprintf(w,
				"zenvora_pipeline_gateway_budget_rejections_total{profile=%q,reason=%q} %d\n",
				p, string(r), m.budgetRejections[pi][ri].Load(),
			)
		}
	}
	var ls live.Stats
	if m.liveStatsFn != nil {
		ls = m.liveStatsFn()
	}
	_, _ = fmt.Fprintf(w,
		"# HELP zenvora_pipeline_live_connections Current number of active live SSE subscriber connections.\n"+
			"# TYPE zenvora_pipeline_live_connections gauge\n"+
			"zenvora_pipeline_live_connections %d\n"+
			"# HELP zenvora_pipeline_live_cap_rejects_total Total live SSE connection attempts rejected due to caps.\n"+
			"# TYPE zenvora_pipeline_live_cap_rejects_total counter\n"+
			"zenvora_pipeline_live_cap_rejects_total{scope=\"tenant\"} %d\n"+
			"zenvora_pipeline_live_cap_rejects_total{scope=\"global\"} %d\n"+
			"# HELP zenvora_pipeline_live_dropped_samples_total Total live SSE samples dropped due to slow subscriber backpressure.\n"+
			"# TYPE zenvora_pipeline_live_dropped_samples_total counter\n"+
			"zenvora_pipeline_live_dropped_samples_total %d\n"+
			"# HELP zenvora_pipeline_live_overflow_disconnects_total Total live SSE connections disconnected after sustained drop overflow.\n"+
			"# TYPE zenvora_pipeline_live_overflow_disconnects_total counter\n"+
			"zenvora_pipeline_live_overflow_disconnects_total %d\n"+
			"# HELP zenvora_pipeline_live_auth_disconnects_total Total live SSE connections disconnected due to periodic auth re-check failure.\n"+
			"# TYPE zenvora_pipeline_live_auth_disconnects_total counter\n"+
			"zenvora_pipeline_live_auth_disconnects_total %d\n",
		ls.Connections,
		ls.TenantCapRejects,
		ls.GlobalCapRejects,
		ls.DroppedSamples,
		ls.OverflowDisconnects,
		ls.AuthDisconnects,
	)
}

// readyStatus represents the bounded, secret-free /readyz payload.
type readyStatus struct {
	Status       string `json:"status"`
	QueueBackend string `json:"queue_backend,omitempty"`
}

// ReadyFunc reports whether the gateway is ready to serve traffic and its queue backend name.
type ReadyFunc func() (ready bool, queueBackend string)

func registerReadyz(mux *http.ServeMux, readyFn ReadyFunc) {
	mux.HandleFunc("/readyz", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		ready := true
		backend := ""
		if readyFn != nil {
			ready, backend = readyFn()
		}
		w.Header().Set("Content-Type", "application/json")
		if !ready {
			w.WriteHeader(http.StatusServiceUnavailable)
			_ = json.NewEncoder(w).Encode(readyStatus{
				Status:       "not_ready",
				QueueBackend: backend,
			})
			return
		}
		w.WriteHeader(http.StatusOK)
		_ = json.NewEncoder(w).Encode(readyStatus{
			Status:       "ready",
			QueueBackend: backend,
		})
	})
}

func registerObservability(mux *http.ServeMux, readyFn ReadyFunc, metrics *gatewayMetrics) {
	registerHealthz(mux)
	registerReadyz(mux, readyFn)
	if metrics == nil {
		metrics = newGatewayMetrics()
	}
	mux.HandleFunc("/metrics", metrics.ServeMetrics)
}

func buildHealthMux(readyFn ReadyFunc, metrics *gatewayMetrics) *http.ServeMux {
	mux := http.NewServeMux()
	registerObservability(mux, readyFn, metrics)
	return mux
}

// statusRecorder captures HTTP response status codes for request metrics.
type statusRecorder struct {
	http.ResponseWriter
	status int
}

func (sr *statusRecorder) WriteHeader(code int) {
	sr.status = code
	sr.ResponseWriter.WriteHeader(code)
}

func (sr *statusRecorder) Flush() {
	if f, ok := sr.ResponseWriter.(http.Flusher); ok {
		f.Flush()
	}
}

// instrumentHTTPHandler records bounded-cardinality request, 429, and 401/403 metrics
// for non-observability routes.
func instrumentHTTPHandler(metrics *gatewayMetrics, next http.Handler) http.Handler {
	if metrics == nil {
		return next
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/healthz", "/readyz", "/metrics":
			next.ServeHTTP(w, r)
			return
		}
		metrics.IncInflight()
		defer metrics.DecInflight()

		rec := &statusRecorder{ResponseWriter: w, status: http.StatusOK}
		next.ServeHTTP(rec, r)

		switch {
		case rec.status == http.StatusTooManyRequests:
			metrics.IncRateLimited()
			metrics.IncIngestRequest(false)
		case rec.status == http.StatusUnauthorized || rec.status == http.StatusForbidden:
			metrics.IncAuthReject()
			metrics.IncIngestRequest(false)
		case rec.status >= 500:
			metrics.IncSinkError()
			metrics.IncIngestRequest(false)
		case rec.status >= 400:
			metrics.IncIngestRequest(false)
		default:
			metrics.IncIngestRequest(true)
		}
	})
}
