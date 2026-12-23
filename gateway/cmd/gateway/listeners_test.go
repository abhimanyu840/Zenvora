package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/abhimanyu840/Zenvora/gateway/internal/auth"
	"github.com/abhimanyu840/Zenvora/gateway/internal/budget"
	"github.com/abhimanyu840/Zenvora/gateway/internal/ingest"
	"github.com/abhimanyu840/Zenvora/gateway/internal/jsoningest"
	"github.com/abhimanyu840/Zenvora/gateway/internal/live"
	"github.com/abhimanyu840/Zenvora/gateway/internal/otlp"
	"github.com/abhimanyu840/Zenvora/gateway/internal/promwrite"
)

func TestParseGatewayProfile(t *testing.T) {
	cases := []struct {
		name           string
		input          string
		want           GatewayProfile
		wantDeprecated bool
		wantErr        bool
	}{
		{name: "empty defaults to all", input: "", want: ProfileAll},
		{name: "whitespace defaults to all", input: "   ", want: ProfileAll},
		{name: "all lowercase", input: "all", want: ProfileAll},
		{name: "agent mixed case", input: "Agent", want: ProfileAgent},
		{name: "otlp lowercase", input: "otlp", want: ProfileOTLP},
		{name: "promwrite mixed case", input: "PromWrite", want: ProfilePromWrite},
		{name: "json uppercase", input: "JSON", want: ProfileJSON},
		{name: "ingest uppercase deprecated alias", input: "INGEST", want: ProfileIngest, wantDeprecated: true},
		{name: "live with spaces", input: "  Live  ", want: ProfileLive},
		{name: "unknown rejected", input: "influx", wantErr: true},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got, err := parseGatewayProfile(tc.input)
			if tc.wantErr {
				if err == nil {
					t.Fatalf("parseGatewayProfile(%q) expected error, got %q", tc.input, got)
				}
				for _, valid := range []string{"all", "agent", "otlp", "promwrite", "json", "live", "ingest"} {
					if !strings.Contains(err.Error(), valid) {
						t.Fatalf("parseGatewayProfile(%q) error %q missing %q", tc.input, err.Error(), valid)
					}
				}
				return
			}
			if err != nil {
				t.Fatalf("parseGatewayProfile(%q) unexpected error: %v", tc.input, err)
			}
			if got != tc.want {
				t.Fatalf("parseGatewayProfile(%q) = %q, want %q", tc.input, got, tc.want)
			}
			if isDeprecatedAlias(got) != tc.wantDeprecated {
				t.Fatalf("isDeprecatedAlias(%q) = %t, want %t", got, isDeprecatedAlias(got), tc.wantDeprecated)
			}
		})
	}
}

func TestListenerConfigModes(t *testing.T) {
	allDefault := listenerConfig{profile: ProfileAll, otlpHTTPAddr: ":4318"}
	if !allDefault.enableAgent() || !allDefault.enableOTLP() || !allDefault.enablePromWrite() || !allDefault.enableJSON() || !allDefault.enableLive() || !allDefault.enableAnySink() || !allDefault.enableAnyPostgres() || !allDefault.useCombinedHTTP() {
		t.Fatalf("default all mode flags unexpected: %+v", allDefault)
	}

	allSplit := listenerConfig{profile: ProfileAll, otlpHTTPAddr: ":4318", liveHTTPAddr: ":4319", promwriteHTTPAddr: ":4320", jsonHTTPAddr: ":4321"}
	if !allSplit.enableAgent() || !allSplit.enableOTLP() || !allSplit.enablePromWrite() || !allSplit.enableJSON() || !allSplit.enableLive() || allSplit.useCombinedHTTP() {
		t.Fatalf("split all mode flags unexpected: %+v", allSplit)
	}
	if got := allSplit.resolvedLiveHTTPAddr(); got != ":4319" {
		t.Fatalf("resolvedLiveHTTPAddr() = %q, want :4319", got)
	}
	if got := allSplit.resolvedPromWriteHTTPAddr(); got != ":4320" {
		t.Fatalf("resolvedPromWriteHTTPAddr() = %q, want :4320", got)
	}
	if got := allSplit.resolvedJSONHTTPAddr(); got != ":4321" {
		t.Fatalf("resolvedJSONHTTPAddr() = %q, want :4321", got)
	}

	agentOnly := listenerConfig{profile: ProfileAgent}
	if !agentOnly.enableAgent() || agentOnly.enableOTLP() || agentOnly.enablePromWrite() || agentOnly.enableJSON() || agentOnly.enableLive() || !agentOnly.enableAnySink() || agentOnly.enableAnyPostgres() {
		t.Fatalf("agent mode flags unexpected: %+v", agentOnly)
	}

	otlpOnly := listenerConfig{profile: ProfileOTLP, otlpHTTPAddr: ":4318"}
	if otlpOnly.enableAgent() || !otlpOnly.enableOTLP() || otlpOnly.enablePromWrite() || otlpOnly.enableJSON() || otlpOnly.enableLive() || !otlpOnly.enableAnySink() || !otlpOnly.enableAnyPostgres() {
		t.Fatalf("otlp mode flags unexpected: %+v", otlpOnly)
	}

	promOnly := listenerConfig{profile: ProfilePromWrite, otlpHTTPAddr: ":4318"}
	if promOnly.enableAgent() || promOnly.enableOTLP() || !promOnly.enablePromWrite() || promOnly.enableJSON() || promOnly.enableLive() || !promOnly.enableAnySink() || !promOnly.enableAnyPostgres() {
		t.Fatalf("promwrite mode flags unexpected: %+v", promOnly)
	}
	if got := promOnly.resolvedPromWriteHTTPAddr(); got != ":4318" {
		t.Fatalf("promwrite fallback addr = %q, want :4318", got)
	}

	jsonOnly := listenerConfig{profile: ProfileJSON, otlpHTTPAddr: ":4318"}
	if jsonOnly.enableAgent() || jsonOnly.enableOTLP() || jsonOnly.enablePromWrite() || !jsonOnly.enableJSON() || jsonOnly.enableLive() || !jsonOnly.enableAnySink() || !jsonOnly.enableAnyPostgres() {
		t.Fatalf("json mode flags unexpected: %+v", jsonOnly)
	}
	if got := jsonOnly.resolvedJSONHTTPAddr(); got != ":4318" {
		t.Fatalf("json fallback addr = %q, want :4318", got)
	}

	ingestAlias := listenerConfig{profile: ProfileIngest}
	if ingestAlias.enableAgent() || !ingestAlias.enableOTLP() || !ingestAlias.enablePromWrite() || !ingestAlias.enableJSON() || ingestAlias.enableLive() || !ingestAlias.enableAnySink() || !ingestAlias.enableAnyPostgres() {
		t.Fatalf("ingest alias flags unexpected: %+v", ingestAlias)
	}

	liveOnly := listenerConfig{profile: ProfileLive, otlpHTTPAddr: ":4318"}
	if liveOnly.enableAgent() || liveOnly.enableOTLP() || liveOnly.enablePromWrite() || liveOnly.enableJSON() || !liveOnly.enableLive() || liveOnly.enableAnySink() || !liveOnly.enableAnyPostgres() {
		t.Fatalf("live mode flags unexpected: %+v", liveOnly)
	}
	if got := liveOnly.resolvedLiveHTTPAddr(); got != ":4318" {
		t.Fatalf("live fallback addr = %q, want :4318", got)
	}
}

func newTestHandlers() (*otlp.Server, *promwrite.Handler, *jsoningest.Handler, *live.Hub, *auth.DualAuthenticator) {
	dualAuth := auth.NewDualAuthenticator(nil)
	return otlp.NewServer(dualAuth, nil),
		promwrite.NewHandler(dualAuth, nil),
		jsoningest.NewHandler(dualAuth, nil, nil),
		live.NewHubWithInternalKey(""),
		dualAuth
}

func TestBuildOTLPHTTPMuxIsolation(t *testing.T) {
	otlpSrv, _, _, _, _ := newTestHandlers()
	mux := buildOTLPHTTPMuxWithObs(otlpSrv, nil, nil)

	assertStatus(t, mux, http.MethodGet, "/healthz", http.StatusOK)
	assertStatus(t, mux, http.MethodGet, "/readyz", http.StatusOK)
	assertStatus(t, mux, http.MethodGet, "/metrics", http.StatusOK)
	assertStatusNot(t, mux, http.MethodPost, "/v1/metrics", http.StatusNotFound)
	assertStatus(t, mux, http.MethodPost, "/api/v1/write", http.StatusNotFound)
	assertStatus(t, mux, http.MethodPost, "/api/v1/ingest/json", http.StatusNotFound)
	assertStatus(t, mux, http.MethodGet, "/v1/live/stream", http.StatusNotFound)
}

func TestBuildPromWriteHTTPMuxIsolation(t *testing.T) {
	_, promHandler, _, _, _ := newTestHandlers()
	mux := buildPromWriteHTTPMuxWithObs(promHandler, nil, nil)

	assertStatus(t, mux, http.MethodGet, "/healthz", http.StatusOK)
	assertStatus(t, mux, http.MethodGet, "/readyz", http.StatusOK)
	assertStatus(t, mux, http.MethodGet, "/metrics", http.StatusOK)
	assertStatusNot(t, mux, http.MethodPost, "/api/v1/write", http.StatusNotFound)
	assertStatus(t, mux, http.MethodPost, "/v1/metrics", http.StatusNotFound)
	assertStatus(t, mux, http.MethodPost, "/api/v1/ingest/json", http.StatusNotFound)
	assertStatus(t, mux, http.MethodGet, "/v1/live/stream", http.StatusNotFound)
}

func TestBuildJSONHTTPMuxIsolation(t *testing.T) {
	_, _, jsonHandler, _, _ := newTestHandlers()
	mux := buildJSONHTTPMuxWithObs(jsonHandler, nil, nil)

	assertStatus(t, mux, http.MethodGet, "/healthz", http.StatusOK)
	assertStatus(t, mux, http.MethodGet, "/readyz", http.StatusOK)
	assertStatus(t, mux, http.MethodGet, "/metrics", http.StatusOK)
	assertStatusNot(t, mux, http.MethodPost, "/api/v1/ingest/json", http.StatusNotFound)
	assertStatus(t, mux, http.MethodPost, "/v1/metrics", http.StatusNotFound)
	assertStatus(t, mux, http.MethodPost, "/api/v1/write", http.StatusNotFound)
	assertStatus(t, mux, http.MethodGet, "/v1/live/stream", http.StatusNotFound)
}

func TestBuildHTTPListenerSpecsNoCollisions(t *testing.T) {
	otlpSrv, promHandler, jsonHandler, liveHub, dualAuth := newTestHandlers()

	agentSpecs := buildHTTPListenerSpecs(listenerConfig{profile: ProfileAgent, otlpHTTPAddr: ":4318"}, otlpSrv, promHandler, jsonHandler, liveHub, dualAuth, nil, nil)
	if len(agentSpecs) != 0 {
		t.Fatalf("expected 0 HTTP specs for agent profile, got %d", len(agentSpecs))
	}

	partialSplit := listenerConfig{profile: ProfileAll, otlpHTTPAddr: ":4318", liveHTTPAddr: ":4319"}
	specs := buildHTTPListenerSpecs(partialSplit, otlpSrv, promHandler, jsonHandler, liveHub, dualAuth, nil, nil)
	if len(specs) != 2 {
		t.Fatalf("expected 2 HTTP specs for all with liveHTTPAddr override, got %d", len(specs))
	}
	if specs[0].addr != ":4318" || specs[1].addr != ":4319" {
		t.Fatalf("unexpected spec addrs: %q, %q", specs[0].addr, specs[1].addr)
	}
	assertStatusNot(t, specs[0].mux, http.MethodPost, "/v1/metrics", http.StatusNotFound)
	assertStatusNot(t, specs[0].mux, http.MethodPost, "/api/v1/write", http.StatusNotFound)
	assertStatusNot(t, specs[0].mux, http.MethodPost, "/api/v1/ingest/json", http.StatusNotFound)
	assertStatus(t, specs[0].mux, http.MethodGet, "/v1/live/stream", http.StatusNotFound)
	assertStatusNot(t, specs[1].mux, http.MethodGet, "/v1/live/stream", http.StatusNotFound)
	assertStatus(t, specs[1].mux, http.MethodPost, "/v1/metrics", http.StatusNotFound)

	// Explicit override equal to otlpHTTPAddr must not duplicate listeners.
	sameAddr := listenerConfig{profile: ProfileIngest, otlpHTTPAddr: ":4318", promwriteHTTPAddr: ":4318", jsonHTTPAddr: ":4321"}
	ingestSpecs := buildHTTPListenerSpecs(sameAddr, otlpSrv, promHandler, jsonHandler, liveHub, dualAuth, nil, nil)
	if len(ingestSpecs) != 2 {
		t.Fatalf("expected 2 HTTP specs for ingest with same-addr promwrite and split json, got %d", len(ingestSpecs))
	}
	if ingestSpecs[0].addr != ":4318" || ingestSpecs[1].addr != ":4321" {
		t.Fatalf("unexpected ingest spec addrs: %q, %q", ingestSpecs[0].addr, ingestSpecs[1].addr)
	}
	assertStatusNot(t, ingestSpecs[0].mux, http.MethodPost, "/v1/metrics", http.StatusNotFound)
	assertStatusNot(t, ingestSpecs[0].mux, http.MethodPost, "/api/v1/write", http.StatusNotFound)
	assertStatus(t, ingestSpecs[0].mux, http.MethodPost, "/api/v1/ingest/json", http.StatusNotFound)
	assertStatusNot(t, ingestSpecs[1].mux, http.MethodPost, "/api/v1/ingest/json", http.StatusNotFound)
}

func TestBuildIngestHTTPMuxIsolation(t *testing.T) {
	otlpSrv, promHandler, jsonHandler, _, _ := newTestHandlers()
	mux := buildIngestHTTPMux(otlpSrv, promHandler, jsonHandler)

	assertStatus(t, mux, http.MethodGet, "/healthz", http.StatusOK)
	assertStatus(t, mux, http.MethodGet, "/readyz", http.StatusOK)
	assertStatus(t, mux, http.MethodGet, "/metrics", http.StatusOK)
	assertStatus(t, mux, http.MethodGet, "/v1/live/stream", http.StatusNotFound)
	// Ingest routes are mounted (fail auth with 401, not 404).
	assertStatusNot(t, mux, http.MethodPost, "/v1/metrics", http.StatusNotFound)
	assertStatusNot(t, mux, http.MethodPost, "/api/v1/write", http.StatusNotFound)
	assertStatusNot(t, mux, http.MethodPost, "/api/v1/ingest/json", http.StatusNotFound)
}

func TestBuildLiveHTTPMuxIsolation(t *testing.T) {
	_, _, _, liveHub, dualAuth := newTestHandlers()
	mux := buildLiveHTTPMux(liveHub, dualAuth)

	assertStatus(t, mux, http.MethodGet, "/healthz", http.StatusOK)
	assertStatus(t, mux, http.MethodGet, "/readyz", http.StatusOK)
	assertStatus(t, mux, http.MethodGet, "/metrics", http.StatusOK)
	assertStatus(t, mux, http.MethodPost, "/api/v1/write", http.StatusNotFound)
	assertStatus(t, mux, http.MethodPost, "/api/v1/ingest/json", http.StatusNotFound)
	assertStatus(t, mux, http.MethodPost, "/v1/metrics", http.StatusNotFound)
	// Live route is mounted (fails auth with 401, not 404).
	assertStatusNot(t, mux, http.MethodGet, "/v1/live/stream", http.StatusNotFound)
}

func TestBuildCombinedHTTPMuxMountsBoth(t *testing.T) {
	otlpSrv, promHandler, jsonHandler, liveHub, dualAuth := newTestHandlers()
	mux := buildCombinedHTTPMux(otlpSrv, promHandler, jsonHandler, liveHub, dualAuth)

	assertStatus(t, mux, http.MethodGet, "/healthz", http.StatusOK)
	assertStatus(t, mux, http.MethodGet, "/readyz", http.StatusOK)
	assertStatus(t, mux, http.MethodGet, "/metrics", http.StatusOK)
	assertStatusNot(t, mux, http.MethodGet, "/v1/live/stream", http.StatusNotFound)
	assertStatusNot(t, mux, http.MethodPost, "/v1/metrics", http.StatusNotFound)
	assertStatusNot(t, mux, http.MethodPost, "/api/v1/write", http.StatusNotFound)
	assertStatusNot(t, mux, http.MethodPost, "/api/v1/ingest/json", http.StatusNotFound)
}

func assertStatus(t *testing.T, h http.Handler, method, target string, want int) {
	t.Helper()
	req := httptest.NewRequest(method, target, nil)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != want {
		t.Fatalf("%s %s status = %d, want %d (body=%q)", method, target, rec.Code, want, rec.Body.String())
	}
}

func assertStatusNot(t *testing.T, h http.Handler, method, target string, forbidden int) {
	t.Helper()
	req := httptest.NewRequest(method, target, nil)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code == forbidden {
		t.Fatalf("%s %s status = %d, expected route to be mounted", method, target, rec.Code)
	}
}

func TestGatewayHealthReadyzAndMetrics(t *testing.T) {
	metrics := newGatewayMetrics()
	ready := true
	mux := buildHealthMux(func() (bool, string) {
		return ready, "kafka"
	}, metrics)

	assertStatus(t, mux, http.MethodGet, "/healthz", http.StatusOK)
	assertStatus(t, mux, http.MethodPost, "/healthz", http.StatusMethodNotAllowed)
	assertStatus(t, mux, http.MethodPost, "/readyz", http.StatusMethodNotAllowed)
	assertStatus(t, mux, http.MethodPost, "/metrics", http.StatusMethodNotAllowed)

	// Ready state
	req := httptest.NewRequest(http.MethodGet, "/readyz", nil)
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /readyz ready status = %d, want 200", rec.Code)
	}
	if !strings.Contains(rec.Body.String(), `"status":"ready"`) || !strings.Contains(rec.Body.String(), `"queue_backend":"kafka"`) {
		t.Fatalf("unexpected /readyz ready body: %s", rec.Body.String())
	}

	// Not ready state
	ready = false
	rec = httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/readyz", nil))
	if rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("GET /readyz not_ready status = %d, want 503", rec.Code)
	}
	if !strings.Contains(rec.Body.String(), `"status":"not_ready"`) {
		t.Fatalf("unexpected /readyz not_ready body: %s", rec.Body.String())
	}

	// Instrument sample HTTP responses
	h := instrumentHTTPHandler(metrics, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/ok":
			w.WriteHeader(http.StatusAccepted)
		case "/unauth":
			w.WriteHeader(http.StatusUnauthorized)
		case "/limit":
			w.WriteHeader(http.StatusTooManyRequests)
		case "/err":
			w.WriteHeader(http.StatusInternalServerError)
		}
	}))
	for _, p := range []string{"/ok", "/unauth", "/limit", "/err"} {
		h.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodPost, p, nil))
	}

	mRec := httptest.NewRecorder()
	mux.ServeHTTP(mRec, httptest.NewRequest(http.MethodGet, "/metrics", nil))
	if mRec.Code != http.StatusOK {
		t.Fatalf("GET /metrics status = %d, want 200", mRec.Code)
	}
	if ct := mRec.Header().Get("Content-Type"); ct != "text/plain; version=0.0.4; charset=utf-8" {
		t.Fatalf("GET /metrics Content-Type = %q", ct)
	}
	body := mRec.Body.String()
	for _, want := range []string{
		"zenvora_pipeline_gateway_up 1",
		`zenvora_pipeline_gateway_ingest_requests_total{result="ok"} 1`,
		`zenvora_pipeline_gateway_ingest_requests_total{result="error"} 3`,
		"zenvora_pipeline_gateway_rate_limited_total 1",
		"zenvora_pipeline_gateway_auth_reject_total 1",
		"zenvora_pipeline_gateway_sink_errors_total 1",
		"zenvora_pipeline_gateway_inflight_requests 0",
	} {
		if !strings.Contains(body, want) {
			t.Fatalf("/metrics missing %q in:\n%s", want, body)
		}
	}

	forbidden := []string{
		"host_id", "entity_id", "external_id", "target_ip",
		"endpoint_url", "request_id", "series_id", "error_message", "secret_ref", "tenant_id",
	}
	for _, label := range forbidden {
		if strings.Contains(body, label) {
			t.Fatalf("/metrics emitted forbidden label %q", label)
		}
		if strings.Contains(rec.Body.String(), label) {
			t.Fatalf("/readyz emitted forbidden label %q", label)
		}
	}
}

func TestBudgetRejectionsMatrixAndRateLimitedAccounting(t *testing.T) {
	metrics := newGatewayMetrics()
	mux := buildHealthMux(func() (bool, string) { return true, "kafka" }, metrics)

	grpcCB := makeBudgetRejectCallback(metrics, nil, true)
	httpCB := makeBudgetRejectCallback(metrics, nil, false)

	// gRPC rejections bypass instrumentHTTPHandler so each increments rate_limited_total once.
	grpcCB("agent", budget.ReasonRPS, "tenant-secret-123")
	grpcCB("otlp", budget.ReasonInFlight, "tenant-secret-456")

	// HTTP 429 rejection goes through instrumentHTTPHandler + httpCB: rate_limited_total increments once (no double count).
	httpHandler := instrumentHTTPHandler(metrics, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/metrics":
			httpCB("otlp", budget.ReasonRPS, "tenant-secret-789")
			budget.WriteHTTPTooManyRequests(w, 1)
		case "/api/v1/ingest/json/p":
			httpCB("json", budget.ReasonCPUBudget, "tenant-secret-789")
			budget.WriteHTTPTooManyRequests(w, 1)
		case "/api/v1/write":
			httpCB("promwrite", budget.ReasonBodySize, "tenant-secret-789")
			http.Error(w, "too large", http.StatusRequestEntityTooLarge)
		}
	}))
	for _, p := range []string{"/v1/metrics", "/api/v1/ingest/json/p", "/api/v1/write"} {
		httpHandler.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodPost, p, nil))
	}

	// Unknown profile folds into "all"; unknown/empty reason is ignored.
	metrics.IncBudgetRejection("custom-unknown", budget.ReasonRPS)
	metrics.IncBudgetRejection("agent", budget.ReasonNone)
	metrics.IncBudgetRejection("agent", budget.RejectReason("bogus"))

	mRec := httptest.NewRecorder()
	mux.ServeHTTP(mRec, httptest.NewRequest(http.MethodGet, "/metrics", nil))
	if mRec.Code != http.StatusOK {
		t.Fatalf("GET /metrics status = %d, want 200", mRec.Code)
	}
	body := mRec.Body.String()

	// Exactly 24 series for zenvora_pipeline_gateway_budget_rejections_total.
	seriesCount := 0
	for _, line := range strings.Split(body, "\n") {
		if strings.HasPrefix(line, "zenvora_pipeline_gateway_budget_rejections_total{") {
			seriesCount++
		}
	}
	if seriesCount != 24 {
		t.Fatalf("expected exactly 24 budget_rejections_total series, got %d:\n%s", seriesCount, body)
	}

	// Zero tenant_id label or tenant value leakage.
	for _, banned := range []string{"tenant_id", "tenant-secret-123", "tenant-secret-456", "tenant-secret-789", "custom-unknown", "bogus"} {
		if strings.Contains(body, banned) {
			t.Fatalf("/metrics leaked %q in:\n%s", banned, body)
		}
	}

	// Expect rate_limited_total == 4 (agent gRPC + otlp gRPC + otlp HTTP 429 + json HTTP 429; NOT promwrite 413, NOT double-counted).
	for _, want := range []string{
		"zenvora_pipeline_gateway_rate_limited_total 4",
		`zenvora_pipeline_gateway_budget_rejections_total{profile="agent",reason="rps"} 1`,
		`zenvora_pipeline_gateway_budget_rejections_total{profile="otlp",reason="inflight"} 1`,
		`zenvora_pipeline_gateway_budget_rejections_total{profile="otlp",reason="rps"} 1`,
		`zenvora_pipeline_gateway_budget_rejections_total{profile="json",reason="cpu_budget"} 1`,
		`zenvora_pipeline_gateway_budget_rejections_total{profile="promwrite",reason="body_size"} 1`,
		`zenvora_pipeline_gateway_budget_rejections_total{profile="all",reason="rps"} 1`,
	} {
		if !strings.Contains(body, want) {
			t.Fatalf("/metrics missing %q in:\n%s", want, body)
		}
	}
}

func TestThrottledRejectLogger(t *testing.T) {
	now := time.Date(2026, 12, 20, 12, 0, 0, 0, time.UTC)
	var lines []string
	l := newThrottledRejectLogger(5 * time.Second)
	l.nowFn = func() time.Time { return now }
	l.logFn = func(format string, args ...any) {
		lines = append(lines, fmt.Sprintf(format, args...))
	}

	l.Log("json", budget.ReasonCPUBudget, "tenant-a")
	now = now.Add(1 * time.Second)
	l.Log("json", budget.ReasonCPUBudget, "tenant-a")
	now = now.Add(2 * time.Second)
	l.Log("otlp", budget.ReasonRPS, "tenant-b")

	if len(lines) != 1 {
		t.Fatalf("expected 1 log line within 5s window, got %d: %v", len(lines), lines)
	}
	if !strings.Contains(lines[0], "tenant_id=tenant-a") || !strings.Contains(lines[0], "suppressed=0") {
		t.Fatalf("unexpected first log line: %q", lines[0])
	}

	now = now.Add(2 * time.Second) // exactly 5s after first log
	l.Log("agent", budget.ReasonInFlight, "tenant-c")
	if len(lines) != 2 {
		t.Fatalf("expected 2nd log line after 5s window, got %d: %v", len(lines), lines)
	}
	if !strings.Contains(lines[1], "tenant_id=tenant-c") || !strings.Contains(lines[1], "suppressed=2") {
		t.Fatalf("unexpected second log line: %q", lines[1])
	}
}

func TestLiveMetricsExportedWithoutTenantID(t *testing.T) {
	metrics := newGatewayMetrics()
	metrics.SetLiveStatsProvider(func() live.Stats {
		return live.Stats{
			Connections:         12,
			TenantCapRejects:    3,
			GlobalCapRejects:    4,
			DroppedSamples:      25,
			OverflowDisconnects: 2,
			AuthDisconnects:     1,
		}
	})
	mux := buildHealthMux(func() (bool, string) { return true, "valkey" }, metrics)

	mRec := httptest.NewRecorder()
	mux.ServeHTTP(mRec, httptest.NewRequest(http.MethodGet, "/metrics", nil))
	if mRec.Code != http.StatusOK {
		t.Fatalf("GET /metrics status = %d, want 200", mRec.Code)
	}
	body := mRec.Body.String()
	for _, want := range []string{
		"zenvora_pipeline_live_connections 12",
		`zenvora_pipeline_live_cap_rejects_total{scope="tenant"} 3`,
		`zenvora_pipeline_live_cap_rejects_total{scope="global"} 4`,
		"zenvora_pipeline_live_dropped_samples_total 25",
		"zenvora_pipeline_live_overflow_disconnects_total 2",
		"zenvora_pipeline_live_auth_disconnects_total 1",
	} {
		if !strings.Contains(body, want) {
			t.Fatalf("/metrics missing %q in:\n%s", want, body)
		}
	}
	if strings.Contains(body, "tenant_id") {
		t.Fatalf("/metrics must never contain tenant_id label:\n%s", body)
	}
}

func TestMountFlowsHandlerProfiles(t *testing.T) {
	otlpSrv, promHandler, jsonHandler, liveHub, dualAuth := newTestHandlers()

	cases := []struct {
		name      string
		lcfg      listenerConfig
		wantSpecs int
		wantMount bool
	}{
		{
			name:      "ProfileAll combined",
			lcfg:      listenerConfig{profile: ProfileAll, otlpHTTPAddr: ":4318"},
			wantSpecs: 1,
			wantMount: true,
		},
		{
			name: "ProfileAll split overrides",
			lcfg: listenerConfig{
				profile:           ProfileAll,
				otlpHTTPAddr:      ":4318",
				promwriteHTTPAddr: ":4320",
				jsonHTTPAddr:      ":4321",
				liveHTTPAddr:      ":4319",
			},
			wantSpecs: 4,
			wantMount: true,
		},
		{
			name:      "ProfileIngest combined",
			lcfg:      listenerConfig{profile: ProfileIngest, otlpHTTPAddr: ":4318"},
			wantSpecs: 1,
			wantMount: true,
		},
		{
			name: "ProfileIngest split overrides",
			lcfg: listenerConfig{
				profile:           ProfileIngest,
				otlpHTTPAddr:      ":4318",
				promwriteHTTPAddr: ":4320",
				jsonHTTPAddr:      ":4321",
			},
			wantSpecs: 3,
			wantMount: true,
		},
		{
			name:      "ProfilePromWrite default addr",
			lcfg:      listenerConfig{profile: ProfilePromWrite, otlpHTTPAddr: ":4318"},
			wantSpecs: 1,
			wantMount: false,
		},
		{
			name:      "ProfilePromWrite override addr",
			lcfg:      listenerConfig{profile: ProfilePromWrite, otlpHTTPAddr: ":4318", promwriteHTTPAddr: ":4320"},
			wantSpecs: 1,
			wantMount: false,
		},
		{
			name:      "ProfileJSON default addr",
			lcfg:      listenerConfig{profile: ProfileJSON, otlpHTTPAddr: ":4318"},
			wantSpecs: 1,
			wantMount: false,
		},
		{
			name:      "ProfileJSON override addr",
			lcfg:      listenerConfig{profile: ProfileJSON, otlpHTTPAddr: ":4318", jsonHTTPAddr: ":4321"},
			wantSpecs: 1,
			wantMount: false,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name+"/nil_handler", func(t *testing.T) {
			specs := buildHTTPListenerSpecs(tc.lcfg, otlpSrv, promHandler, jsonHandler, liveHub, dualAuth, nil, nil)
			if len(specs) != tc.wantSpecs {
				t.Fatalf("got %d specs, want %d", len(specs), tc.wantSpecs)
			}
			mountFlowsHandler(tc.lcfg, specs, nil)
			for _, spec := range specs {
				assertStatus(t, spec.mux, http.MethodPost, ingest.FlowsHTTPPath, http.StatusNotFound)
			}
		})

		t.Run(tc.name+"/kafka_handler", func(t *testing.T) {
			specs := buildHTTPListenerSpecs(tc.lcfg, otlpSrv, promHandler, jsonHandler, liveHub, dualAuth, nil, nil)
			if len(specs) != tc.wantSpecs {
				t.Fatalf("got %d specs, want %d", len(specs), tc.wantSpecs)
			}
			fh := ingest.NewFlowsHandler(nil)
			fh.SetAuthenticator(dualAuth)
			mountFlowsHandler(tc.lcfg, specs, fh)

			mountedCount := 0
			for _, spec := range specs {
				if tc.wantMount && spec.addr == tc.lcfg.otlpHTTPAddr {
					assertStatus(t, spec.mux, http.MethodPost, ingest.FlowsHTTPPath, http.StatusUnauthorized)
					mountedCount++
				} else {
					assertStatus(t, spec.mux, http.MethodPost, ingest.FlowsHTTPPath, http.StatusNotFound)
				}
			}
			if tc.wantMount && mountedCount != 1 {
				t.Fatalf("expected exactly 1 listener mounted for %s on %s, got %d", tc.name, tc.lcfg.otlpHTTPAddr, mountedCount)
			}
			if !tc.wantMount && mountedCount != 0 {
				t.Fatalf("expected 0 listeners mounted for %s, got %d", tc.name, mountedCount)
			}
		})
	}
}

func TestRegisterReadyzCheckerStatesAndHealthzNonRecursive(t *testing.T) {
	cases := []struct {
		name        string
		checker     ReadinessChecker
		wantCode    int
		wantStatus  string
		wantFailing []string
	}{
		{
			name:       "nil checker defaults to ready",
			checker:    nil,
			wantCode:   http.StatusOK,
			wantStatus: "ready",
		},
		{
			name: "ready state",
			checker: func(ctx context.Context) (string, []string) {
				return "ready", nil
			},
			wantCode:   http.StatusOK,
			wantStatus: "ready",
		},
		{
			name: "degraded state returns 200 with failing list",
			checker: func(ctx context.Context) (string, []string) {
				return "degraded", []string{"valkey"}
			},
			wantCode:    http.StatusOK,
			wantStatus:  "degraded",
			wantFailing: []string{"valkey"},
		},
		{
			name: "not_ready state returns 503 with failing list",
			checker: func(ctx context.Context) (string, []string) {
				return "not_ready", []string{"postgres", "clickhouse"}
			},
			wantCode:    http.StatusServiceUnavailable,
			wantStatus:  "not_ready",
			wantFailing: []string{"postgres", "clickhouse"},
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			checkerCalls := 0
			var wrapped ReadinessChecker
			if tc.checker != nil {
				wrapped = func(ctx context.Context) (string, []string) {
					checkerCalls++
					return tc.checker(ctx)
				}
			}

			mux := http.NewServeMux()
			registerHealthz(mux)
			registerReadyz(mux, wrapped)

			// /healthz must succeed without invoking the readiness checker (zero recursion).
			hRec := httptest.NewRecorder()
			mux.ServeHTTP(hRec, httptest.NewRequest(http.MethodGet, "/healthz", nil))
			if hRec.Code != http.StatusOK {
				t.Fatalf("GET /healthz status = %d, want 200", hRec.Code)
			}
			if checkerCalls != 0 {
				t.Fatalf("GET /healthz invoked ReadinessChecker %d times, want 0", checkerCalls)
			}

			// Non-GET rejected on /readyz.
			assertStatus(t, mux, http.MethodPost, "/readyz", http.StatusMethodNotAllowed)

			// GET /readyz reflects checker state.
			rRec := httptest.NewRecorder()
			mux.ServeHTTP(rRec, httptest.NewRequest(http.MethodGet, "/readyz", nil))
			if rRec.Code != tc.wantCode {
				t.Fatalf("GET /readyz status = %d, want %d (body=%q)", rRec.Code, tc.wantCode, rRec.Body.String())
			}
			var payload readyStatus
			if err := json.Unmarshal(rRec.Body.Bytes(), &payload); err != nil {
				t.Fatalf("decode /readyz JSON: %v (body=%q)", err, rRec.Body.String())
			}
			if payload.Status != tc.wantStatus {
				t.Fatalf("/readyz status = %q, want %q", payload.Status, tc.wantStatus)
			}
			if len(payload.Failing) != len(tc.wantFailing) {
				t.Fatalf("/readyz failing = %v, want %v", payload.Failing, tc.wantFailing)
			}
			for i := range tc.wantFailing {
				if payload.Failing[i] != tc.wantFailing[i] {
					t.Fatalf("/readyz failing[%d] = %q, want %q", i, payload.Failing[i], tc.wantFailing[i])
				}
			}
		})
	}
}

func TestPostgresSchemaVersionCompatibility(t *testing.T) {
	if err := checkPostgresSchemaVersion(context.Background(), nil, minPGSchemaVersion, maxPGSchemaVersion); err != nil {
		t.Fatalf("nil pgPool should skip schema check, got: %v", err)
	}
	if !shouldSkipSchemaCheck(func(k string) string {
		if k == "ZENVORA_SKIP_SCHEMA_CHECK" {
			return "true"
		}
		return ""
	}) {
		t.Fatal("expected ZENVORA_SKIP_SCHEMA_CHECK=true to skip")
	}
	if shouldSkipSchemaCheck(func(string) string { return "" }) {
		t.Fatal("expected unset ZENVORA_SKIP_SCHEMA_CHECK not to skip")
	}

	cases := []struct {
		name    string
		current int
		wantErr string
	}{
		{name: "min compatible", current: 25},
		{name: "head compatible", current: 27},
		{name: "max compatible", current: 35},
		{name: "uninitialized", current: 0, wantErr: "missing or uninitialized"},
		{name: "behind minimum", current: 24, wantErr: "behind minimum"},
		{name: "ahead incompatible", current: 36, wantErr: "ahead of maximum"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			err := evaluatePostgresSchemaVersion(tc.current, minPGSchemaVersion, maxPGSchemaVersion)
			if tc.wantErr == "" {
				if err != nil {
					t.Fatalf("evaluatePostgresSchemaVersion(%d) unexpected error: %v", tc.current, err)
				}
				return
			}
			if err == nil || !strings.Contains(err.Error(), tc.wantErr) {
				t.Fatalf("evaluatePostgresSchemaVersion(%d) = %v, want error containing %q", tc.current, err, tc.wantErr)
			}
		})
	}
}
