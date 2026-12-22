package jsoningest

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
	"github.com/abhimanyu840/Zenvora/mapper"
	ingestv1 "github.com/abhimanyu840/Zenvora/proto/gen/go/zenvora/ingest/v1"
	"github.com/google/uuid"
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

type stubResolver struct {
	profiles map[string]*mapper.CompiledProfile
}

func (s *stubResolver) ResolveProfile(_ context.Context, tenantID, key string) (*mapper.CompiledProfile, error) {
	cp, ok := s.profiles[tenantID+":"+key]
	if !ok {
		return nil, ErrProfileNotFound
	}
	return cp, nil
}

func sha256Hex(raw string) string {
	sum := sha256.Sum256([]byte(raw))
	return hex.EncodeToString(sum[:])
}

func setupMux(tenantID, rawToken string, resolver ProfileResolver) (*http.ServeMux, *recordingSink) {
	verifier := &stubVerifier{
		tokens: map[string]string{sha256Hex(rawToken): tenantID},
	}
	dual := auth.NewDualAuthenticator(verifier)
	rec := &recordingSink{}
	h := NewHandler(dual, rec, resolver)
	mux := http.NewServeMux()
	h.RegisterHTTP(mux)
	return mux, rec
}

func TestJSONIngestGenericFlattenAndAuth(t *testing.T) {
	tenantID := uuid.NewString()
	rawToken := "hb_live_json_test"
	mux, rec := setupMux(tenantID, rawToken, nil)

	// 1. Missing auth -> 401
	reqUnauth := httptest.NewRequest(http.MethodPost, "/api/v1/ingest/json", bytes.NewBufferString(`{}`))
	rrUnauth := httptest.NewRecorder()
	mux.ServeHTTP(rrUnauth, reqUnauth)
	if rrUnauth.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401, got %d", rrUnauth.Code)
	}

	// 2. Wrong method -> 405
	reqGet := httptest.NewRequest(http.MethodGet, "/api/v1/ingest/json", nil)
	reqGet.Header.Set("Authorization", "Bearer "+rawToken)
	rrGet := httptest.NewRecorder()
	mux.ServeHTTP(rrGet, reqGet)
	if rrGet.Code != http.StatusMethodNotAllowed {
		t.Fatalf("expected 405, got %d", rrGet.Code)
	}

	// 3. Auto-flattened Hitachi Ops Center-style JSON push -> 202
	payload := `{
		"source": "Hitachi-OpsCenter",
		"host_id": "vsp-360-01",
		"timestamp": "2026-12-06T12:00:00Z",
		"metrics": {"iops": 4500.5, "response_time_ms": 1.2},
		"labels": {"storageSerial": "300123"}
	}`
	reqOK := httptest.NewRequest(http.MethodPost, "/api/v1/ingest/json", bytes.NewBufferString(payload))
	reqOK.Header.Set("Authorization", "Bearer "+rawToken)
	rrOK := httptest.NewRecorder()
	mux.ServeHTTP(rrOK, reqOK)
	if rrOK.Code != http.StatusAccepted {
		t.Fatalf("expected 202, got %d: %s", rrOK.Code, rrOK.Body.String())
	}

	var resp map[string]any
	if err := json.Unmarshal(rrOK.Body.Bytes(), &resp); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if int(resp["accepted"].(float64)) != 2 {
		t.Fatalf("expected accepted=2, got %v", resp)
	}
	if len(rec.envelopes) != 1 || rec.envelopes[0].TenantId != tenantID || rec.envelopes[0].HostId != "vsp-360-01" {
		t.Fatalf("unexpected envelope: %+v", rec.envelopes)
	}
}

func TestJSONIngestProfileMappedAndErrors(t *testing.T) {
	tenantID := uuid.NewString()
	rawToken := "hb_live_profile_test"
	compiled, err := mapper.CompileProfile(mapper.Profile{
		Name:         "hitachi-ops-center-analyzer",
		VendorFamily: "hitachi_ops_center",
		MappingRules: []mapper.MappingRule{
			{
				ArrayPath:  "data",
				MetricName: "storage.hitachi.iops",
				Unit:       "iops",
				Kind:       "gauge",
				ValueExpr:  "iops",
				HostIDPath: "storageSerial",
				Labels:     map[string]string{"resource_id": "resourceId"},
			},
		},
	})
	if err != nil {
		t.Fatalf("CompileProfile: %v", err)
	}

	resolver := &stubResolver{
		profiles: map[string]*mapper.CompiledProfile{
			tenantID + ":hitachi-ops-push": compiled,
		},
	}
	mux, rec := setupMux(tenantID, rawToken, resolver)

	// Unknown slug -> 404
	req404 := httptest.NewRequest(http.MethodPost, "/api/v1/ingest/json/unknown-slug", bytes.NewBufferString(`{"data":[]}`))
	req404.Header.Set("Authorization", "Bearer "+rawToken)
	rr404 := httptest.NewRecorder()
	mux.ServeHTTP(rr404, req404)
	if rr404.Code != http.StatusNotFound {
		t.Fatalf("expected 404, got %d", rr404.Code)
	}

	// Mapped slug -> 202
	body := `{"data":[{"storageSerial":"300123","resourceId":"vol-001","iops":9120}]}`
	reqOK := httptest.NewRequest(http.MethodPost, "/api/v1/ingest/json/hitachi-ops-push", bytes.NewBufferString(body))
	reqOK.Header.Set("Authorization", "Bearer "+rawToken)
	rrOK := httptest.NewRecorder()
	mux.ServeHTTP(rrOK, reqOK)
	if rrOK.Code != http.StatusAccepted {
		t.Fatalf("expected 202, got %d: %s", rrOK.Code, rrOK.Body.String())
	}
	if len(rec.envelopes) != 1 || rec.envelopes[0].HostId != "300123" {
		t.Fatalf("expected HostId 300123, got %+v", rec.envelopes)
	}
	samples := rec.envelopes[0].GetMetrics().GetSamples()
	if len(samples) != 1 || samples[0].MetricName != "storage.hitachi.iops" || samples[0].Value != 9120 {
		t.Fatalf("unexpected mapped sample: %+v", samples)
	}
}

func TestJSONIngestBodyCapAndCPUBudget(t *testing.T) {
	if DefaultMaxJSONBytes != 16<<20 {
		t.Fatalf("DefaultMaxJSONBytes = %d, want %d (16 MiB)", DefaultMaxJSONBytes, 16<<20)
	}

	tenantID := uuid.NewString()
	rawToken := "hb_live_budget_test"
	compiled, err := mapper.CompileProfile(mapper.Profile{
		Name:         "cpu-budget-test",
		VendorFamily: "generic",
		MappingRules: []mapper.MappingRule{
			{
				ArrayPath:  "data",
				MetricName: "test.metric",
				Unit:       "1",
				Kind:       "gauge",
				ValueExpr:  "v",
				HostIDPath: "h",
			},
		},
	})
	if err != nil {
		t.Fatalf("CompileProfile: %v", err)
	}

	verifier := &stubVerifier{
		tokens: map[string]string{sha256Hex(rawToken): tenantID},
	}
	dual := auth.NewDualAuthenticator(verifier)
	rec := &recordingSink{}
	resolver := &stubResolver{
		profiles: map[string]*mapper.CompiledProfile{
			tenantID + ":cpu-prof": compiled,
		},
	}
	h := NewHandler(dual, rec, resolver)
	lim := budget.NewLimiter(budget.Config{
		RequestsPerSecond: 1000,
		Burst:             1000,
		MaxInFlight:       16,
		CPUMsPerSecond:    100,
		CPUMsBurst:        100,
		RetryAfterSeconds: 2,
	})
	h.SetBudgetLimiter(lim)
	h.SetMaxBodyBytes(64)
	h.SetMaxBodyBytes(0) // ignored

	type rejectEvent struct {
		profile  string
		reason   budget.RejectReason
		tenantID string
	}
	var events []rejectEvent
	h.SetRejectCallback(func(profile string, reason budget.RejectReason, tid string) {
		events = append(events, rejectEvent{profile: profile, reason: reason, tenantID: tid})
	})

	mux := http.NewServeMux()
	h.RegisterHTTP(mux)

	// 1. Body size > 64 -> 413 + ReasonBodySize.
	req413 := httptest.NewRequest(http.MethodPost, "/api/v1/ingest/json/cpu-prof", bytes.NewReader(bytes.Repeat([]byte("a"), 128)))
	req413.Header.Set("Authorization", "Bearer "+rawToken)
	w413 := httptest.NewRecorder()
	mux.ServeHTTP(w413, req413)
	if w413.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("expected 413, got %d", w413.Code)
	}
	if len(events) != 1 || events[0].profile != "json" || events[0].reason != budget.ReasonBodySize || events[0].tenantID != tenantID {
		t.Fatalf("unexpected body_size reject events: %+v", events)
	}

	// 2. Restore body limit; valid request succeeds and charges CPU time.
	h.SetMaxBodyBytes(16 << 20)
	body := `{"data":[{"h":"node-1","v":42}]}`
	reqOK := httptest.NewRequest(http.MethodPost, "/api/v1/ingest/json/cpu-prof", bytes.NewBufferString(body))
	reqOK.Header.Set("Authorization", "Bearer "+rawToken)
	wOK := httptest.NewRecorder()
	mux.ServeHTTP(wOK, reqOK)
	if wOK.Code != http.StatusAccepted {
		t.Fatalf("expected 202, got %d: %s", wOK.Code, wOK.Body.String())
	}

	// 3. Exhaust tenant CPU budget -> 429 + Retry-After + ReasonCPUBudget.
	lim.ConsumeCPU(tenantID, 500*time.Millisecond)
	reqCPU := httptest.NewRequest(http.MethodPost, "/api/v1/ingest/json/cpu-prof", bytes.NewBufferString(body))
	reqCPU.Header.Set("Authorization", "Bearer "+rawToken)
	wCPU := httptest.NewRecorder()
	mux.ServeHTTP(wCPU, reqCPU)
	if wCPU.Code != http.StatusTooManyRequests {
		t.Fatalf("expected 429 on exhausted CPU budget, got %d", wCPU.Code)
	}
	if wCPU.Header().Get("Retry-After") == "" {
		t.Fatalf("expected Retry-After header on 429")
	}
	if len(events) != 2 || events[1].profile != "json" || events[1].reason != budget.ReasonCPUBudget || events[1].tenantID != tenantID {
		t.Fatalf("unexpected cpu_budget reject events: %+v", events)
	}
}

func TestJSONIngestIdempotencyKeyPropagationAndValidation(t *testing.T) {
	tenantID := uuid.NewString()
	otherTenantID := uuid.NewString()
	rawToken := "hb_live_idemp_a"
	otherToken := "hb_live_idemp_b"

	verifier := &stubVerifier{
		tokens: map[string]string{
			sha256Hex(rawToken):   tenantID,
			sha256Hex(otherToken): otherTenantID,
		},
	}
	dual := auth.NewDualAuthenticator(verifier)
	rec := &recordingSink{}
	h := NewHandler(dual, rec, nil)
	mux := http.NewServeMux()
	h.RegisterHTTP(mux)

	payload := `{"host_id":"host-idemp-1","metrics":{"cpu":0.5}}`

	// 1. Absent header -> empty key accepted.
	reqAbsent := httptest.NewRequest(http.MethodPost, "/api/v1/ingest/json", bytes.NewBufferString(payload))
	reqAbsent.Header.Set("Authorization", "Bearer "+rawToken)
	wAbsent := httptest.NewRecorder()
	mux.ServeHTTP(wAbsent, reqAbsent)
	if wAbsent.Code != http.StatusAccepted {
		t.Fatalf("absent key status = %d, want 202", wAbsent.Code)
	}
	if got := rec.envelopes[0].GetIdempotencyKey(); got != "" {
		t.Fatalf("absent key propagated as %q, want empty", got)
	}

	// 2. Valid key -> trimmed and propagated; repeated key preserves exact value.
	for i := 0; i < 2; i++ {
		req := httptest.NewRequest(http.MethodPost, "/api/v1/ingest/json", bytes.NewBufferString(payload))
		req.Header.Set("Authorization", "Bearer "+rawToken)
		req.Header.Set("Idempotency-Key", "  req:2026-12/abc_1.0  ")
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, req)
		if w.Code != http.StatusAccepted {
			t.Fatalf("valid key attempt %d status = %d, want 202", i, w.Code)
		}
	}
	if rec.envelopes[1].GetIdempotencyKey() != "req:2026-12/abc_1.0" || rec.envelopes[2].GetIdempotencyKey() != "req:2026-12/abc_1.0" {
		t.Fatalf("unexpected propagated keys: %q, %q", rec.envelopes[1].GetIdempotencyKey(), rec.envelopes[2].GetIdempotencyKey())
	}

	// 3. Same key under another tenant carries distinct TenantId on envelope.
	reqOther := httptest.NewRequest(http.MethodPost, "/api/v1/ingest/json", bytes.NewBufferString(payload))
	reqOther.Header.Set("Authorization", "Bearer "+otherToken)
	reqOther.Header.Set("Idempotency-Key", "req:2026-12/abc_1.0")
	wOther := httptest.NewRecorder()
	mux.ServeHTTP(wOther, reqOther)
	if wOther.Code != http.StatusAccepted {
		t.Fatalf("other tenant status = %d, want 202", wOther.Code)
	}
	if rec.envelopes[3].GetTenantId() != otherTenantID || rec.envelopes[3].GetIdempotencyKey() != "req:2026-12/abc_1.0" {
		t.Fatalf("unexpected other-tenant envelope: tenant=%q key=%q", rec.envelopes[3].GetTenantId(), rec.envelopes[3].GetIdempotencyKey())
	}

	// 4. Invalid keys rejected with 400 (empty, whitespace, bad chars, overlength, duplicate header).
	invalidKeys := []string{"", "   ", "has space", "bad\nline", "bad;char", strings.Repeat("a", MaxIdempotencyKeyLen+1)}
	before := len(rec.envelopes)
	for _, k := range invalidKeys {
		req := httptest.NewRequest(http.MethodPost, "/api/v1/ingest/json", bytes.NewBufferString(payload))
		req.Header.Set("Authorization", "Bearer "+rawToken)
		req.Header["Idempotency-Key"] = []string{k}
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, req)
		if w.Code != http.StatusBadRequest {
			t.Fatalf("invalid key %q status = %d, want 400", k, w.Code)
		}
	}
	reqMulti := httptest.NewRequest(http.MethodPost, "/api/v1/ingest/json", bytes.NewBufferString(payload))
	reqMulti.Header.Set("Authorization", "Bearer "+rawToken)
	reqMulti.Header["Idempotency-Key"] = []string{"key-1", "key-2"}
	wMulti := httptest.NewRecorder()
	mux.ServeHTTP(wMulti, reqMulti)
	if wMulti.Code != http.StatusBadRequest {
		t.Fatalf("multiple Idempotency-Key headers status = %d, want 400", wMulti.Code)
	}
	if len(rec.envelopes) != before {
		t.Fatalf("invalid Idempotency-Key published %d unexpected envelopes", len(rec.envelopes)-before)
	}
}
