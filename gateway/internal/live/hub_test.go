package live

import (
	"bufio"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/abhimanyu840/Zenvora/gateway/internal/auth"
	ingestv1 "github.com/abhimanyu840/Zenvora/proto/gen/go/zenvora/ingest/v1"
	"google.golang.org/protobuf/types/known/timestamppb"
)

type stubSink struct {
	published int
}

func (s *stubSink) Publish(_ context.Context, _ *ingestv1.Envelope) error {
	s.published++
	return nil
}

func (s *stubSink) Close() error { return nil }

func TestTapSinkStreamsTenantScopedSamplesOverSSE(t *testing.T) {
	hub := NewHubWithInternalKey("internal-secret")
	mux := http.NewServeMux()
	hub.RegisterHTTP(mux, nil)

	srv := httptest.NewServer(mux)
	defer srv.Close()

	// Unauthorized without internal key
	unauthResp, err := http.Get(srv.URL + "/v1/live/stream?tenant_id=t-1")
	if err != nil {
		t.Fatalf("unauth GET: %v", err)
	}
	_ = unauthResp.Body.Close()
	if unauthResp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 without internal key, got %d", unauthResp.StatusCode)
	}

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, srv.URL+"/v1/live/stream?tenant_id=t-1&metric_name=system.cpu.utilization", nil)
	if err != nil {
		t.Fatalf("new request: %v", err)
	}
	req.Header.Set("X-Internal-Live-Key", "internal-secret")

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("stream GET: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 OK, got %d", resp.StatusCode)
	}

	reader := bufio.NewReader(resp.Body)
	line, err := reader.ReadString('\n')
	if err != nil || !strings.HasPrefix(line, ": connected") {
		t.Fatalf("expected connected comment, got %q (err=%v)", line, err)
	}
	_, _ = reader.ReadString('\n')

	inner := &stubSink{}
	tapped := NewTapSink(inner, hub)

	// Other tenant should be filtered out
	_ = tapped.Publish(context.Background(), &ingestv1.Envelope{
		TenantId: "t-other",
		HostId:   "h-1",
		Payload: &ingestv1.Envelope_Metrics{
			Metrics: &ingestv1.MetricBatch{
				Samples: []*ingestv1.MetricSample{{
					MetricName: "system.cpu.utilization",
					Unit:       "percent",
					Value:      99.0,
					Timestamp:  timestamppb.New(time.Unix(1_700_000_000, 0)),
				}},
			},
		},
	})

	// Matching tenant + metric
	_ = tapped.Publish(context.Background(), &ingestv1.Envelope{
		TenantId: "t-1",
		HostId:   "h-1",
		Payload: &ingestv1.Envelope_Metrics{
			Metrics: &ingestv1.MetricBatch{
				Samples: []*ingestv1.MetricSample{{
					MetricName: "system.cpu.utilization",
					Unit:       "percent",
					Value:      42.5,
					Timestamp:  timestamppb.New(time.Unix(1_700_000_005, 0)),
				}},
			},
		},
	})

	var dataLine string
	for i := 0; i < 6; i++ {
		l, readErr := reader.ReadString('\n')
		if readErr != nil {
			t.Fatalf("read SSE line: %v", readErr)
		}
		if strings.HasPrefix(l, "data: ") {
			dataLine = strings.TrimPrefix(l, "data: ")
			break
		}
	}

	var evt SampleEvent
	if err := json.Unmarshal([]byte(dataLine), &evt); err != nil {
		t.Fatalf("unmarshal sample JSON %q: %v", dataLine, err)
	}
	if evt.HostID != "h-1" || evt.MetricName != "system.cpu.utilization" || evt.Value != 42.5 {
		t.Fatalf("unexpected sample event: %+v", evt)
	}
	if inner.published != 2 {
		t.Fatalf("expected inner sink called 2 times, got %d", inner.published)
	}
}

func TestLiveStreamFailsClosedWithoutAuthWhenInternalKeyEmpty(t *testing.T) {
	hub := NewHubWithInternalKey("")
	mux := http.NewServeMux()
	hub.RegisterHTTP(mux, nil)

	srv := httptest.NewServer(mux)
	defer srv.Close()

	resp, err := http.Get(srv.URL + "/v1/live/stream?tenant_id=11111111-1111-1111-1111-111111111111")
	if err != nil {
		t.Fatalf("GET: %v", err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 when internalKey empty and dualAuth nil, got %d", resp.StatusCode)
	}
}

func TestLiveStreamRejectsWrongInternalKey(t *testing.T) {
	hub := NewHubWithInternalKey("correct-secret")
	mux := http.NewServeMux()
	hub.RegisterHTTP(mux, nil)

	srv := httptest.NewServer(mux)
	defer srv.Close()

	req, _ := http.NewRequest(http.MethodGet, srv.URL+"/v1/live/stream?tenant_id=11111111-1111-1111-1111-111111111111", nil)
	req.Header.Set("X-Internal-Live-Key", "wrong-secret")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("Do: %v", err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 for wrong X-Internal-Live-Key, got %d", resp.StatusCode)
	}
}

type testTokenEntry struct {
	tenantID  string
	expiresAt time.Time
}

type threadSafeTokenVerifier struct {
	mu     sync.RWMutex
	tokens map[string]testTokenEntry
	err    error
	calls  atomic.Int64
}

func newThreadSafeTokenVerifier() *threadSafeTokenVerifier {
	return &threadSafeTokenVerifier{
		tokens: make(map[string]testTokenEntry),
	}
}

func (v *threadSafeTokenVerifier) Set(rawToken, tenantID string, expiresAt time.Time) {
	v.mu.Lock()
	v.tokens[hashToken(rawToken)] = testTokenEntry{tenantID: tenantID, expiresAt: expiresAt}
	v.mu.Unlock()
}

func (v *threadSafeTokenVerifier) Revoke(rawToken string) {
	v.mu.Lock()
	delete(v.tokens, hashToken(rawToken))
	v.mu.Unlock()
}

func (v *threadSafeTokenVerifier) SetError(err error) {
	v.mu.Lock()
	v.err = err
	v.mu.Unlock()
}

func (v *threadSafeTokenVerifier) VerifyToken(_ context.Context, tokenHash string) (string, time.Time, bool, error) {
	v.calls.Add(1)
	v.mu.RLock()
	err := v.err
	entry, ok := v.tokens[tokenHash]
	v.mu.RUnlock()
	if err != nil {
		return "", time.Time{}, false, err
	}
	if !ok {
		return "", time.Time{}, false, nil
	}
	return entry.tenantID, entry.expiresAt, true, nil
}

func hashToken(raw string) string {
	sum := sha256.Sum256([]byte(raw))
	return hex.EncodeToString(sum[:])
}

func makeSampleEnvelope(tenantID, hostID, metricName string, value float64, ts time.Time) *ingestv1.Envelope {
	return &ingestv1.Envelope{
		TenantId: tenantID,
		HostId:   hostID,
		Payload: &ingestv1.Envelope_Metrics{
			Metrics: &ingestv1.MetricBatch{
				Samples: []*ingestv1.MetricSample{{
					MetricName: metricName,
					Unit:       "percent",
					Value:      value,
					Timestamp:  timestamppb.New(ts),
				}},
			},
		},
	}
}

func readConnectedHeader(t *testing.T, reader *bufio.Reader) {
	t.Helper()
	line, err := reader.ReadString('\n')
	if err != nil || !strings.HasPrefix(line, ": connected") {
		t.Fatalf("expected : connected header, got %q (err=%v)", line, err)
	}
	if _, err := reader.ReadString('\n'); err != nil {
		t.Fatalf("expected blank line after connected comment, got err=%v", err)
	}
}

func readNextSSEEvent(reader *bufio.Reader) (eventName string, data string, err error) {
	eventName = "message"
	for {
		line, readErr := reader.ReadString('\n')
		if readErr != nil {
			return "", "", readErr
		}
		line = strings.TrimRight(line, "\r\n")
		if strings.HasPrefix(line, ":") {
			continue
		}
		if line == "" {
			if data != "" {
				return eventName, data, nil
			}
			eventName = "message"
			continue
		}
		if strings.HasPrefix(line, "event: ") {
			eventName = strings.TrimPrefix(line, "event: ")
		} else if strings.HasPrefix(line, "data: ") {
			data = strings.TrimPrefix(line, "data: ")
		}
	}
}

func waitForCondition(timeout time.Duration, fn func() bool) bool {
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		if fn() {
			return true
		}
		time.Sleep(5 * time.Millisecond)
	}
	return fn()
}

func TestConfigFromEnvDefaults(t *testing.T) {
	for _, key := range []string{
		"ZENVORA_LIVE_SUB_BUFFER",
		"ZENVORA_LIVE_MAX_CONSEC_DROPS",
		"ZENVORA_LIVE_MAX_CONNS_PER_TENANT",
		"ZENVORA_LIVE_MAX_CONNS_TOTAL",
		"ZENVORA_LIVE_AUTH_RECHECK_INTERVAL",
		"ZENVORA_LIVE_MAX_STREAM_DURATION",
		"ZENVORA_LIVE_INTERNAL_KEY",
	} {
		t.Setenv(key, "")
	}
	cfg := ConfigFromEnv()
	if cfg.SubBuffer != 64 {
		t.Fatalf("SubBuffer=%d, want 64", cfg.SubBuffer)
	}
	if cfg.MaxConsecDrops != 100 {
		t.Fatalf("MaxConsecDrops=%d, want 100", cfg.MaxConsecDrops)
	}
	if cfg.MaxConnsPerTenant != 100 {
		t.Fatalf("MaxConnsPerTenant=%d, want 100", cfg.MaxConnsPerTenant)
	}
	if cfg.MaxConnsTotal != 2000 {
		t.Fatalf("MaxConnsTotal=%d, want 2000", cfg.MaxConnsTotal)
	}
	if cfg.AuthRecheckInterval != 5*time.Minute {
		t.Fatalf("AuthRecheckInterval=%v, want 5m", cfg.AuthRecheckInterval)
	}
	if cfg.MaxStreamDuration != 30*time.Minute {
		t.Fatalf("MaxStreamDuration=%v, want 30m", cfg.MaxStreamDuration)
	}
}

func TestHubTenantIsolationAndNoWildcard(t *testing.T) {
	hub := NewHubWithConfig(Config{InternalKey: "internal-secret"})

	// Empty tenant must never subscribe or receive published events.
	if sub, scope := hub.trySubscribe("", "", ""); sub != nil || scope != rejectEmptyTenant {
		t.Fatalf("expected empty tenant subscribe rejected, got sub=%v scope=%v", sub, scope)
	}
	if hub.ConnectionCount() != 0 {
		t.Fatalf("expected 0 connections, got %d", hub.ConnectionCount())
	}

	subA, scope := hub.trySubscribe("tenant-a", "", "")
	if subA == nil || scope != rejectNone {
		t.Fatalf("subscribe tenant-a failed: sub=%v scope=%v", subA, scope)
	}
	defer hub.unsubscribe(subA)

	subB, scope := hub.trySubscribe("tenant-b", "", "")
	if subB == nil || scope != rejectNone {
		t.Fatalf("subscribe tenant-b failed: sub=%v scope=%v", subB, scope)
	}
	defer hub.unsubscribe(subB)

	// Publishing with empty tenant or another tenant must not reach tenant-a.
	now := time.Now().UTC()
	hub.PublishEnvelope(makeSampleEnvelope("", "h-1", "cpu", 1, now))
	hub.PublishEnvelope(makeSampleEnvelope("tenant-b", "h-1", "cpu", 2, now))

	select {
	case evt := <-subA.ch:
		t.Fatalf("tenant-a leaked cross-tenant/empty event: %+v", evt)
	default:
	}

	select {
	case evt := <-subB.ch:
		if evt.Value != 2 || evt.TenantID != "tenant-b" {
			t.Fatalf("unexpected tenant-b event: %+v", evt)
		}
	default:
		t.Fatal("expected tenant-b to receive its sample")
	}

	// Verify byTenant index removes empty tenant maps on unsubscribe.
	hub.unsubscribe(subB)
	hub.mu.RLock()
	_, exists := hub.byTenant["tenant-b"]
	hub.mu.RUnlock()
	if exists {
		t.Fatal("expected byTenant['tenant-b'] removed after last subscriber unsubscribed")
	}
}

func TestHubConnectionCaps(t *testing.T) {
	hub := NewHubWithConfig(Config{
		InternalKey:       "cap-secret",
		MaxConnsPerTenant: 2,
		MaxConnsTotal:     3,
	})
	mux := http.NewServeMux()
	hub.RegisterHTTP(mux, nil)
	srv := httptest.NewServer(mux)
	defer srv.Close()

	transport := &http.Transport{DisableKeepAlives: true}
	client := &http.Client{Transport: transport}
	defer transport.CloseIdleConnections()

	open := func(tenant string) (*http.Response, context.CancelFunc) {
		ctx, cancel := context.WithCancel(context.Background())
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, srv.URL+"/v1/live/stream?tenant_id="+tenant, nil)
		if err != nil {
			cancel()
			t.Fatalf("new request: %v", err)
		}
		req.Header.Set("X-Internal-Live-Key", "cap-secret")
		resp, err := client.Do(req)
		if err != nil {
			cancel()
			t.Fatalf("GET %s: %v", tenant, err)
		}
		return resp, cancel
	}

	r1, c1 := open("tenant-a")
	defer func() { c1(); _ = r1.Body.Close() }()
	readConnectedHeader(t, bufio.NewReader(r1.Body))

	r2, c2 := open("tenant-a")
	defer func() { c2(); _ = r2.Body.Close() }()
	readConnectedHeader(t, bufio.NewReader(r2.Body))

	// 3rd connection for tenant-a hits per-tenant cap (2) -> 429 + Retry-After.
	rTenantCap, cTC := open("tenant-a")
	_ = rTenantCap.Body.Close()
	cTC()
	if rTenantCap.StatusCode != http.StatusTooManyRequests {
		t.Fatalf("expected 429 on tenant cap, got %d", rTenantCap.StatusCode)
	}
	if rTenantCap.Header.Get("Retry-After") == "" {
		t.Fatal("expected Retry-After header on 429 tenant cap")
	}

	// tenant-b gets the 3rd global slot.
	r3, c3 := open("tenant-b")
	defer func() { c3(); _ = r3.Body.Close() }()
	readConnectedHeader(t, bufio.NewReader(r3.Body))

	// tenant-c hits global cap (3) -> 429 + Retry-After.
	rGlobalCap, cGC := open("tenant-c")
	_ = rGlobalCap.Body.Close()
	cGC()
	if rGlobalCap.StatusCode != http.StatusTooManyRequests {
		t.Fatalf("expected 429 on global cap, got %d", rGlobalCap.StatusCode)
	}
	if rGlobalCap.Header.Get("Retry-After") == "" {
		t.Fatal("expected Retry-After header on 429 global cap")
	}

	stats := hub.Stats()
	if stats.Connections != 3 || stats.TenantCapRejects != 1 || stats.GlobalCapRejects != 1 {
		t.Fatalf("unexpected stats: %+v", stats)
	}
}

func TestHubBackpressureGapAndOverflowDisconnect(t *testing.T) {
	// Part 1: event: gap emitted on next flush after non-fatal drops.
	hub := NewHubWithConfig(Config{
		SubBuffer:      4,
		MaxConsecDrops: 5,
		InternalKey:    "bp-secret",
	})
	sub, scope := hub.trySubscribe("t-bp", "", "")
	if sub == nil || scope != rejectNone {
		t.Fatalf("trySubscribe failed: %v", scope)
	}
	defer hub.unsubscribe(sub)

	now := time.Now().UTC()
	// Fill buffer (4) and drop 3 samples (< MaxConsecDrops=5).
	for i := 0; i < 7; i++ {
		hub.PublishEnvelope(makeSampleEnvelope("t-bp", "h-1", "cpu", float64(i), now))
	}
	if got := sub.pendingDrops.Load(); got != 3 {
		t.Fatalf("expected 3 pendingDrops, got %d", got)
	}
	select {
	case <-sub.overflowCh:
		t.Fatal("overflowCh should not be closed before MaxConsecDrops")
	default:
	}

	// Drain 1 sample, then send 1 more -> consecDrops must reset to 0.
	<-sub.ch
	hub.PublishEnvelope(makeSampleEnvelope("t-bp", "h-1", "cpu", 100, now))
	if got := sub.consecDrops.Load(); got != 0 {
		t.Fatalf("expected consecDrops reset to 0 after successful send, got %d", got)
	}

	// Verify HTTP handler emits event: gap when pendingDrops > 0 before next sample.
	mux := http.NewServeMux()
	hub.RegisterHTTP(mux, nil)
	srv := httptest.NewServer(mux)
	defer srv.Close()

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, srv.URL+"/v1/live/stream?tenant_id=t-gap-http", nil)
	req.Header.Set("X-Internal-Live-Key", "bp-secret")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("GET gap stream: %v", err)
	}
	defer resp.Body.Close()
	reader := bufio.NewReader(resp.Body)
	readConnectedHeader(t, reader)

	hub.mu.RLock()
	var httpSub *subscriber
	for s := range hub.byTenant["t-gap-http"] {
		httpSub = s
	}
	hub.mu.RUnlock()
	if httpSub == nil {
		t.Fatal("expected registered subscriber for t-gap-http")
	}
	httpSub.pendingDrops.Add(7)
	hub.PublishEnvelope(makeSampleEnvelope("t-gap-http", "h-1", "cpu", 55, now))

	evtName, data, err := readNextSSEEvent(reader)
	if err != nil {
		t.Fatalf("read gap event: %v", err)
	}
	if evtName != "gap" || !strings.Contains(data, `"dropped":7`) {
		t.Fatalf("expected event: gap with dropped=7, got event=%q data=%q", evtName, data)
	}
	evtName, data, err = readNextSSEEvent(reader)
	if err != nil {
		t.Fatalf("read sample event after gap: %v", err)
	}
	if evtName != "sample" || !strings.Contains(data, `"value":55`) {
		t.Fatalf("expected sample after gap, got event=%q data=%q", evtName, data)
	}

	// Part 2: sustained overflow disconnects via overflowCh + sync.Once without panicking.
	overflowSub, _ := hub.trySubscribe("t-overflow", "", "")
	defer hub.unsubscribe(overflowSub)
	var wg sync.WaitGroup
	for g := 0; g < 4; g++ {
		wg.Add(1)
		go func(id int) {
			defer wg.Done()
			for i := 0; i < 50; i++ {
				hub.PublishEnvelope(makeSampleEnvelope("t-overflow", "h-1", "cpu", float64(id*100+i), now))
			}
		}(g)
	}
	wg.Wait()

	select {
	case <-overflowSub.overflowCh:
	default:
		t.Fatal("expected overflowCh closed after sustained overflow")
	}
	stats := hub.Stats()
	if stats.OverflowDisconnects != 1 {
		t.Fatalf("expected exactly 1 overflow disconnect (sync.Once), got %d", stats.OverflowDisconnects)
	}
	if stats.DroppedSamples == 0 {
		t.Fatal("expected DroppedSamples > 0")
	}
}

func TestHubAuthRecheckAndMaxLifetime(t *testing.T) {
	verifier := newThreadSafeTokenVerifier()
	dualAuth := auth.NewDualAuthenticator(verifier, auth.WithCacheConfig(60*time.Second, 32))

	t.Run("revoked bearer disconnects with auth_invalid", func(t *testing.T) {
		tok := "live-recheck-revoke"
		verifier.Set(tok, "tenant-r1", time.Now().Add(time.Hour))

		hub := NewHubWithConfig(Config{
			AuthRecheckInterval: 60 * time.Millisecond,
			MaxStreamDuration:   5 * time.Second,
		})
		mux := http.NewServeMux()
		hub.RegisterHTTP(mux, dualAuth)
		srv := httptest.NewServer(mux)
		defer srv.Close()

		ctx, cancel := context.WithCancel(context.Background())
		defer cancel()
		req, _ := http.NewRequestWithContext(ctx, http.MethodGet, srv.URL+"/v1/live/stream", nil)
		req.Header.Set("Authorization", "Bearer "+tok)
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatalf("GET: %v", err)
		}
		defer resp.Body.Close()
		reader := bufio.NewReader(resp.Body)
		readConnectedHeader(t, reader)

		// Revoke token; cache TTL is 60s so only NoCache bypass can catch it.
		verifier.Revoke(tok)

		evtName, data, err := readNextSSEEvent(reader)
		if err != nil {
			t.Fatalf("read reconnect event: %v", err)
		}
		if evtName != "reconnect" || !strings.Contains(data, `"auth_invalid"`) {
			t.Fatalf("expected reconnect auth_invalid, got event=%q data=%q", evtName, data)
		}
		if !waitForCondition(time.Second, func() bool { return hub.ConnectionCount() == 0 }) {
			t.Fatalf("expected connection count 0 after auth disconnect, got %d", hub.ConnectionCount())
		}
		if got := hub.Stats().AuthDisconnects; got != 1 {
			t.Fatalf("expected AuthDisconnects=1, got %d", got)
		}
	})

	t.Run("backend error fails closed", func(t *testing.T) {
		errVerifier := newThreadSafeTokenVerifier()
		errAuth := auth.NewDualAuthenticator(errVerifier, auth.WithCacheConfig(60*time.Second, 32))
		tok := "live-recheck-err"
		errVerifier.Set(tok, "tenant-r2", time.Now().Add(time.Hour))

		hub := NewHubWithConfig(Config{
			AuthRecheckInterval: 60 * time.Millisecond,
			MaxStreamDuration:   5 * time.Second,
		})
		mux := http.NewServeMux()
		hub.RegisterHTTP(mux, errAuth)
		srv := httptest.NewServer(mux)
		defer srv.Close()

		ctx, cancel := context.WithCancel(context.Background())
		defer cancel()
		req, _ := http.NewRequestWithContext(ctx, http.MethodGet, srv.URL+"/v1/live/stream", nil)
		req.Header.Set("Authorization", "Bearer "+tok)
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatalf("GET: %v", err)
		}
		defer resp.Body.Close()
		reader := bufio.NewReader(resp.Body)
		readConnectedHeader(t, reader)

		errVerifier.SetError(errors.New("pg down"))

		evtName, data, err := readNextSSEEvent(reader)
		if err != nil {
			t.Fatalf("read reconnect event: %v", err)
		}
		if evtName != "reconnect" || !strings.Contains(data, `"auth_invalid"`) {
			t.Fatalf("expected reconnect auth_invalid on backend error, got event=%q data=%q", evtName, data)
		}
		if got := hub.Stats().AuthDisconnects; got != 1 {
			t.Fatalf("expected AuthDisconnects=1, got %d", got)
		}
	})

	t.Run("tenant mismatch on recheck fails closed", func(t *testing.T) {
		tok := "live-recheck-mismatch"
		verifier.Set(tok, "tenant-old", time.Now().Add(time.Hour))

		hub := NewHubWithConfig(Config{
			AuthRecheckInterval: 60 * time.Millisecond,
			MaxStreamDuration:   5 * time.Second,
		})
		mux := http.NewServeMux()
		hub.RegisterHTTP(mux, dualAuth)
		srv := httptest.NewServer(mux)
		defer srv.Close()

		ctx, cancel := context.WithCancel(context.Background())
		defer cancel()
		req, _ := http.NewRequestWithContext(ctx, http.MethodGet, srv.URL+"/v1/live/stream", nil)
		req.Header.Set("Authorization", "Bearer "+tok)
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatalf("GET: %v", err)
		}
		defer resp.Body.Close()
		reader := bufio.NewReader(resp.Body)
		readConnectedHeader(t, reader)

		verifier.Set(tok, "tenant-new", time.Now().Add(time.Hour))

		evtName, data, err := readNextSSEEvent(reader)
		if err != nil {
			t.Fatalf("read reconnect event: %v", err)
		}
		if evtName != "reconnect" || !strings.Contains(data, `"auth_invalid"`) {
			t.Fatalf("expected reconnect auth_invalid on tenant mismatch, got event=%q data=%q", evtName, data)
		}
	})

	t.Run("max stream duration emits reconnect max_duration", func(t *testing.T) {
		hub := NewHubWithConfig(Config{
			InternalKey:         "dur-secret",
			AuthRecheckInterval: 5 * time.Second,
			MaxStreamDuration:   100 * time.Millisecond,
		})
		mux := http.NewServeMux()
		hub.RegisterHTTP(mux, nil)
		srv := httptest.NewServer(mux)
		defer srv.Close()

		ctx, cancel := context.WithCancel(context.Background())
		defer cancel()
		req, _ := http.NewRequestWithContext(ctx, http.MethodGet, srv.URL+"/v1/live/stream?tenant_id=t-max", nil)
		req.Header.Set("X-Internal-Live-Key", "dur-secret")
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatalf("GET: %v", err)
		}
		defer resp.Body.Close()
		reader := bufio.NewReader(resp.Body)
		readConnectedHeader(t, reader)

		evtName, data, err := readNextSSEEvent(reader)
		if err != nil {
			t.Fatalf("read reconnect event: %v", err)
		}
		if evtName != "reconnect" || !strings.Contains(data, `"max_duration"`) {
			t.Fatalf("expected reconnect max_duration, got event=%q data=%q", evtName, data)
		}
		if !waitForCondition(time.Second, func() bool { return hub.ConnectionCount() == 0 }) {
			t.Fatalf("expected connection count 0 after max duration, got %d", hub.ConnectionCount())
		}
	})
}

func TestHub550Clients(t *testing.T) {
	const (
		numTenants    = 10
		perTenant     = 55
		totalClients  = numTenants * perTenant
		stalledCount  = 50
		healthyCount  = totalClients - stalledCount
		revokeClients = 20
	)

	verifier := newThreadSafeTokenVerifier()
	dualAuth := auth.NewDualAuthenticator(verifier, auth.WithCacheConfig(60*time.Second, 2048))

	hub := NewHubWithConfig(Config{
		SubBuffer:           64,
		MaxConsecDrops:      100,
		MaxConnsPerTenant:   100,
		MaxConnsTotal:       2000,
		AuthRecheckInterval: 200 * time.Millisecond,
		MaxStreamDuration:   30 * time.Second,
	})
	mux := http.NewServeMux()
	hub.RegisterHTTP(mux, dualAuth)
	srv := httptest.NewServer(mux)
	defer srv.Close()

	transport := &http.Transport{
		DisableKeepAlives: true,
		MaxConnsPerHost:   0,
	}
	client := &http.Client{Transport: transport}

	// Stabilize GC and capture baseline goroutines & heap after server setup.
	runtime.GC()
	runtime.GC()
	time.Sleep(20 * time.Millisecond)
	baseGoroutines := runtime.NumGoroutine()
	var baseMem runtime.MemStats
	runtime.ReadMemStats(&baseMem)

	ctx, cancel := context.WithCancel(context.Background())
	var (
		healthySamples  atomic.Int64
		revokedSeen     atomic.Int64
		connectErrors   atomic.Int64
		connectedCount  atomic.Int64
		wg              sync.WaitGroup
		respMu          sync.Mutex
		openResponses   []*http.Response
		tokensToRevoke  []string
		stalledObserved atomic.Bool
	)

	for i := 0; i < totalClients; i++ {
		tenantIdx := i % numTenants
		tenantID := fmt.Sprintf("tenant-%02d", tenantIdx)
		tok := fmt.Sprintf("tok-550-%03d", i)
		verifier.Set(tok, tenantID, time.Now().Add(time.Hour))

		isStalled := i < stalledCount
		isRevoked := !isStalled && i < stalledCount+revokeClients
		if isRevoked {
			tokensToRevoke = append(tokensToRevoke, tok)
		}

		req, err := http.NewRequestWithContext(ctx, http.MethodGet, srv.URL+"/v1/live/stream", nil)
		if err != nil {
			cancel()
			t.Fatalf("new request %d: %v", i, err)
		}
		req.Header.Set("Authorization", "Bearer "+tok)

		resp, err := client.Do(req)
		if err != nil {
			connectErrors.Add(1)
			continue
		}
		if resp.StatusCode != http.StatusOK {
			_ = resp.Body.Close()
			connectErrors.Add(1)
			continue
		}
		connectedCount.Add(1)
		respMu.Lock()
		openResponses = append(openResponses, resp)
		respMu.Unlock()

		if isStalled {
			// Intentionally do not read from resp.Body so OS/writer buffer fills up.
			continue
		}

		wg.Add(1)
		go func(r *http.Response, expectRevoke bool) {
			defer wg.Done()
			reader := bufio.NewReader(r.Body)
			line, readErr := reader.ReadString('\n')
			if readErr != nil || !strings.HasPrefix(line, ": connected") {
				return
			}
			_, _ = reader.ReadString('\n')
			for {
				evtName, data, err := readNextSSEEvent(reader)
				if err != nil {
					return
				}
				switch evtName {
				case "sample":
					healthySamples.Add(1)
				case "gap":
					stalledObserved.Store(true)
				case "reconnect":
					if expectRevoke && strings.Contains(data, `"auth_invalid"`) {
						revokedSeen.Add(1)
					}
					return
				}
			}
		}(resp, isRevoked)
	}

	if got := connectErrors.Load(); got != 0 {
		cancel()
		srv.CloseClientConnections()
		t.Fatalf("expected 0 connect errors for 550 clients, got %d", got)
	}
	if !waitForCondition(5*time.Second, func() bool { return hub.ConnectionCount() == totalClients }) {
		cancel()
		srv.CloseClientConnections()
		t.Fatalf("expected %d connected subscribers, got %d", totalClients, hub.ConnectionCount())
	}

	// Phase 1: paced burst so all 500 healthy clients receive samples without overflowing.
	now := time.Now().UTC()
	for round := 0; round < 10; round++ {
		for tenantIdx := 0; tenantIdx < numTenants; tenantIdx++ {
			tenantID := fmt.Sprintf("tenant-%02d", tenantIdx)
			hub.PublishEnvelope(makeSampleEnvelope(tenantID, "host-ok", "system.cpu.utilization", float64(round), now))
		}
		time.Sleep(5 * time.Millisecond)
	}
	if !waitForCondition(2*time.Second, func() bool { return healthySamples.Load() >= int64(healthyCount) }) {
		t.Logf("warning: healthySamples=%d (< %d)", healthySamples.Load(), healthyCount)
	}

	// Phase 2: revoke subset of healthy clients and wait for auth_invalid disconnect.
	for _, tok := range tokensToRevoke {
		verifier.Revoke(tok)
	}
	if !waitForCondition(3*time.Second, func() bool { return revokedSeen.Load() == int64(len(tokensToRevoke)) }) {
		t.Logf("warning: revokedSeen=%d want=%d stats=%+v", revokedSeen.Load(), len(tokensToRevoke), hub.Stats())
	}
	revokedGot := revokedSeen.Load()
	authDiscGot := hub.Stats().AuthDisconnects

	// Phase 3: unpaced burst with larger payloads so the 50 stalled readers overflow
	// (emitting event: gap or disconnecting via overflowCh).
	padHost := "host-" + strings.Repeat("x", 1024)
	for round := 0; round < 350; round++ {
		for tenantIdx := 0; tenantIdx < numTenants; tenantIdx++ {
			tenantID := fmt.Sprintf("tenant-%02d", tenantIdx)
			hub.PublishEnvelope(makeSampleEnvelope(tenantID, padHost, "system.cpu.utilization", float64(round), now))
		}
	}

	_ = waitForCondition(2*time.Second, func() bool {
		st := hub.Stats()
		return st.DroppedSamples > 0 || st.OverflowDisconnects > 0 || stalledObserved.Load()
	})
	midStats := hub.Stats()

	// Cancel all clients and forcibly close lingering stalled TCP sockets.
	cancel()
	srv.CloseClientConnections()
	respMu.Lock()
	for _, resp := range openResponses {
		_ = resp.Body.Close()
	}
	respMu.Unlock()
	transport.CloseIdleConnections()
	wg.Wait()

	if !waitForCondition(5*time.Second, func() bool { return hub.ConnectionCount() == 0 }) {
		t.Fatalf("expected 0 active connections after close, got %d", hub.ConnectionCount())
	}

	// Allow HTTP handler goroutines to unwind cleanly, then measure GC'd heap & goroutines.
	var afterGoroutines int
	ok := waitForCondition(3*time.Second, func() bool {
		runtime.GC()
		afterGoroutines = runtime.NumGoroutine()
		return afterGoroutines <= baseGoroutines+10
	})
	runtime.GC()
	var afterMem runtime.MemStats
	runtime.ReadMemStats(&afterMem)
	var heapDelta uint64
	if afterMem.HeapAlloc > baseMem.HeapAlloc {
		heapDelta = afterMem.HeapAlloc - baseMem.HeapAlloc
	}

	t.Logf("550-client stats: healthy=%d stalled=%d healthySamples=%d dropped=%d overflowDisc=%d authDisc=%d revokedSeen=%d goroutines=%d->%d heapDelta=%dB",
		healthyCount, stalledCount, healthySamples.Load(), midStats.DroppedSamples, midStats.OverflowDisconnects, authDiscGot, revokedGot, baseGoroutines, afterGoroutines, heapDelta)

	if healthySamples.Load() == 0 {
		t.Fatal("expected healthy clients to receive live samples")
	}
	if midStats.DroppedSamples == 0 && midStats.OverflowDisconnects == 0 && !stalledObserved.Load() {
		t.Fatal("expected stalled readers to trigger dropped samples, overflow disconnects, or event: gap")
	}
	if revokedGot == 0 || authDiscGot == 0 {
		t.Fatalf("expected revoked clients to disconnect via auth_invalid (revokedSeen=%d authDisc=%d)", revokedGot, authDiscGot)
	}
	if !ok {
		t.Fatalf("goroutine leak detected: base=%d after=%d (limit=%d)", baseGoroutines, afterGoroutines, baseGoroutines+10)
	}
	const maxHeapDelta = 32 << 20
	if heapDelta >= maxHeapDelta {
		t.Fatalf("heap growth exceeded 32 MiB: delta=%d bytes", heapDelta)
	}
}
