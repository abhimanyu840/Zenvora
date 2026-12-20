package promwrite

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"math"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"time"

	"github.com/abhimanyu840/Zenvora/gateway/internal/auth"
	"github.com/abhimanyu840/Zenvora/gateway/internal/budget"
	ingestv1 "github.com/abhimanyu840/Zenvora/proto/gen/go/zenvora/ingest/v1"
	"github.com/golang/snappy"
	"github.com/google/uuid"
	"google.golang.org/protobuf/encoding/protowire"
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

type testSeries struct {
	labels  [][2]string
	samples []struct {
		val float64
		ts  int64
	}
}

func encodeTestWriteRequest(series []testSeries) []byte {
	var req []byte
	for _, ts := range series {
		var tsBytes []byte
		for _, lbl := range ts.labels {
			var lblBytes []byte
			lblBytes = protowire.AppendTag(lblBytes, 1, protowire.BytesType)
			lblBytes = protowire.AppendString(lblBytes, lbl[0])
			lblBytes = protowire.AppendTag(lblBytes, 2, protowire.BytesType)
			lblBytes = protowire.AppendString(lblBytes, lbl[1])

			tsBytes = protowire.AppendTag(tsBytes, 1, protowire.BytesType)
			tsBytes = protowire.AppendBytes(tsBytes, lblBytes)
		}
		for _, smp := range ts.samples {
			var smpBytes []byte
			smpBytes = protowire.AppendTag(smpBytes, 1, protowire.Fixed64Type)
			smpBytes = protowire.AppendFixed64(smpBytes, math.Float64bits(smp.val))
			smpBytes = protowire.AppendTag(smpBytes, 2, protowire.VarintType)
			smpBytes = protowire.AppendVarint(smpBytes, uint64(smp.ts))

			tsBytes = protowire.AppendTag(tsBytes, 2, protowire.BytesType)
			tsBytes = protowire.AppendBytes(tsBytes, smpBytes)
		}
		req = protowire.AppendTag(req, 1, protowire.BytesType)
		req = protowire.AppendBytes(req, tsBytes)
	}
	return req
}

func TestPromWriteHandler(t *testing.T) {
	realTenant := uuid.New().String()
	spoofedTenant := uuid.New().String()
	token := "prom_remote_write_token"

	verifier := &stubVerifier{
		tokens: map[string]string{
			sha256Hex(token): realTenant,
		},
	}
	authenticator := auth.NewDualAuthenticator(verifier)
	rec := &recordingSink{}
	h := NewHandler(authenticator, rec)

	mux := http.NewServeMux()
	h.RegisterHTTP(mux)

	t.Run("decodes Snappy WriteRequest and publishes Envelope_Metrics", func(t *testing.T) {
		rec.envelopes = nil
		tsMs := time.Now().UnixMilli()
		rawProto := encodeTestWriteRequest([]testSeries{
			{
				labels: [][2]string{
					{"__name__", "node_cpu_seconds_total"},
					{"instance", "worker-01:9100"},
					{"mode", "idle"},
				},
				samples: []struct {
					val float64
					ts  int64
				}{{val: 42.5, ts: tsMs}},
			},
			{
				labels: [][2]string{
					{"__name__", "up"},
					{"job", "prometheus"},
				},
				samples: []struct {
					val float64
					ts  int64
				}{{val: 1, ts: tsMs}},
			},
		})
		compressed := snappy.Encode(nil, rawProto)

		req := httptest.NewRequest(http.MethodPost, "/api/v1/write", bytes.NewReader(compressed))
		req.Header.Set("Authorization", "Bearer "+token)
		req.Header.Set("X-Tenant-ID", spoofedTenant)
		req.Header.Set("Content-Encoding", "snappy")
		req.Header.Set("Content-Type", "application/x-protobuf")

		w := httptest.NewRecorder()
		mux.ServeHTTP(w, req)

		if w.Code != http.StatusNoContent && w.Code != http.StatusOK {
			t.Fatalf("expected 204 or 200, got %d: %s", w.Code, w.Body.String())
		}
		if len(rec.envelopes) != 2 {
			t.Fatalf("expected 2 envelopes (grouped by host_id), got %d", len(rec.envelopes))
		}

		byHost := map[string]*ingestv1.Envelope{}
		for _, env := range rec.envelopes {
			if env.GetTenantId() != realTenant {
				t.Fatalf("expected tenant_id %s, got %s", realTenant, env.GetTenantId())
			}
			byHost[env.GetHostId()] = env
		}

		workerEnv, ok := byHost["worker-01:9100"]
		if !ok {
			t.Fatalf("expected host_id worker-01:9100, got keys %v", byHost)
		}
		if s := workerEnv.GetMetrics().GetSamples(); len(s) != 1 || s[0].GetMetricName() != "node_cpu_seconds_total" || s[0].GetValue() != 42.5 || s[0].GetLabels()["mode"] != "idle" {
			t.Fatalf("unexpected worker samples: %+v", s)
		}

		fallbackEnv, ok := byHost["prometheus-remote"]
		if !ok {
			t.Fatalf("expected fallback host_id prometheus-remote")
		}
		if s := fallbackEnv.GetMetrics().GetSamples(); len(s) != 1 || s[0].GetMetricName() != "up" || s[0].GetValue() != 1 {
			t.Fatalf("unexpected fallback samples: %+v", s)
		}
	})

	t.Run("rejects unauthenticated request with 401", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodPost, "/api/v1/write", bytes.NewReader([]byte("x")))
		req.Header.Set("X-Tenant-ID", spoofedTenant)
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, req)
		if w.Code != http.StatusUnauthorized {
			t.Fatalf("expected 401, got %d", w.Code)
		}
	})

	t.Run("returns 400 on corrupt Snappy input", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodPost, "/api/v1/write", bytes.NewReader([]byte("not-valid-snappy")))
		req.Header.Set("Authorization", "Bearer "+token)
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, req)
		if w.Code != http.StatusBadRequest {
			t.Fatalf("expected 400, got %d", w.Code)
		}
	})

	t.Run("returns 413 when compressed body exceeds MaxBytesReader", func(t *testing.T) {
		h.maxCompressedBytes = 64
		defer func() { h.maxCompressedBytes = DefaultMaxCompressedBytes }()

		req := httptest.NewRequest(http.MethodPost, "/api/v1/write", bytes.NewReader(bytes.Repeat([]byte("a"), 128)))
		req.Header.Set("Authorization", "Bearer "+token)
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, req)
		if w.Code != http.StatusRequestEntityTooLarge {
			t.Fatalf("expected 413, got %d", w.Code)
		}
	})

	t.Run("returns 413 when decompressed payload exceeds decompressed cap", func(t *testing.T) {
		h.maxDecompressedBytes = 64
		defer func() { h.maxDecompressedBytes = DefaultMaxDecompressedBytes }()

		big := bytes.Repeat([]byte("z"), 256)
		compressed := snappy.Encode(nil, big)
		req := httptest.NewRequest(http.MethodPost, "/api/v1/write", bytes.NewReader(compressed))
		req.Header.Set("Authorization", "Bearer "+token)
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, req)
		if w.Code != http.StatusRequestEntityTooLarge {
			t.Fatalf("expected 413, got %d", w.Code)
		}
	})
}

func TestPromWriteDefaultsAndRejectCallbacks(t *testing.T) {
	if DefaultMaxCompressedBytes != 16<<20 {
		t.Fatalf("DefaultMaxCompressedBytes = %d, want %d (16 MiB)", DefaultMaxCompressedBytes, 16<<20)
	}
	if DefaultMaxDecompressedBytes != 64<<20 {
		t.Fatalf("DefaultMaxDecompressedBytes = %d, want %d (64 MiB bomb guard)", DefaultMaxDecompressedBytes, 64<<20)
	}

	realTenant := uuid.New().String()
	token := "prom_cb_token"
	verifier := &stubVerifier{
		tokens: map[string]string{sha256Hex(token): realTenant},
	}
	h := NewHandler(auth.NewDualAuthenticator(verifier), &recordingSink{})
	h.SetMaxCompressedBytes(64)
	h.SetMaxCompressedBytes(-1) // ignored

	type rejectEvent struct {
		profile  string
		reason   budget.RejectReason
		tenantID string
	}
	var events []rejectEvent
	h.SetRejectCallback(func(profile string, reason budget.RejectReason, tenantID string) {
		events = append(events, rejectEvent{profile: profile, reason: reason, tenantID: tenantID})
	})

	mux := http.NewServeMux()
	h.RegisterHTTP(mux)

	req413 := httptest.NewRequest(http.MethodPost, "/api/v1/write", bytes.NewReader(bytes.Repeat([]byte("a"), 128)))
	req413.Header.Set("Authorization", "Bearer "+token)
	w413 := httptest.NewRecorder()
	mux.ServeHTTP(w413, req413)
	if w413.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("expected 413, got %d", w413.Code)
	}
	if len(events) != 1 || events[0].profile != "promwrite" || events[0].reason != budget.ReasonBodySize || events[0].tenantID != realTenant {
		t.Fatalf("unexpected body_size reject event: %+v", events)
	}

	// Budget exhaustion -> 429 + ReasonRPS.
	h.SetMaxCompressedBytes(16 << 20)
	h.SetBudgetLimiter(budget.NewLimiter(budget.Config{
		RequestsPerSecond: 1,
		Burst:             1,
		MaxInFlight:       4,
		RetryAfterSeconds: 1,
	}))
	compressed := snappy.Encode(nil, encodeTestWriteRequest(nil))

	r1 := httptest.NewRequest(http.MethodPost, "/api/v1/write", bytes.NewReader(compressed))
	r1.Header.Set("Authorization", "Bearer "+token)
	w1 := httptest.NewRecorder()
	mux.ServeHTTP(w1, r1)
	if w1.Code != http.StatusNoContent {
		t.Fatalf("first request expected 204, got %d", w1.Code)
	}

	r2 := httptest.NewRequest(http.MethodPost, "/api/v1/write", bytes.NewReader(compressed))
	r2.Header.Set("Authorization", "Bearer "+token)
	w2 := httptest.NewRecorder()
	mux.ServeHTTP(w2, r2)
	if w2.Code != http.StatusTooManyRequests {
		t.Fatalf("second request expected 429, got %d", w2.Code)
	}
	if len(events) != 2 || events[1].profile != "promwrite" || events[1].reason != budget.ReasonRPS {
		t.Fatalf("unexpected rps reject events: %+v", events)
	}
}
