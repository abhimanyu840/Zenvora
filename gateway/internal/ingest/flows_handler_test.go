package ingest

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"math"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/abhimanyu840/Zenvora/gateway/internal/auth"
	"github.com/abhimanyu840/Zenvora/storage/writer"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

type spyFlowInserter struct {
	batches [][]writer.FlowRecord
	err     error
}

func (s *spyFlowInserter) InsertFlows(_ context.Context, rows []writer.FlowRecord) error {
	if s.err != nil {
		return s.err
	}
	cp := make([]writer.FlowRecord, len(rows))
	copy(cp, rows)
	s.batches = append(s.batches, cp)
	return nil
}

type spyFlowProducer struct {
	topic    string
	tenantID string
	payload  []byte
	calls    int
	err      error
}

func (s *spyFlowProducer) PublishFlowBatch(_ context.Context, topic, tenantID string, payload []byte) error {
	s.calls++
	if s.err != nil {
		return s.err
	}
	s.topic = topic
	s.tenantID = tenantID
	s.payload = append([]byte(nil), payload...)
	return nil
}

type staticTokenVerifier struct {
	tokens map[string]string
}

func (v staticTokenVerifier) VerifyToken(_ context.Context, tokenHash string) (string, time.Time, bool, error) {
	tid, ok := v.tokens[tokenHash]
	if !ok {
		return "", time.Time{}, false, nil
	}
	return tid, time.Now().Add(time.Hour), true, nil
}

func TestMapFlowBatchToWriterRecords(t *testing.T) {
	if got := MapFlowBatchToWriterRecords(nil); got != nil {
		t.Fatalf("expected nil for nil batch, got %+v", got)
	}
	if got := MapFlowBatchToWriterRecords(&FlowBatch{}); got != nil {
		t.Fatalf("expected nil for empty batch, got %+v", got)
	}

	const startMs = int64(1735000000000)
	const endMs = int64(1735000060000)
	batch := &FlowBatch{
		TenantID:   "00000000-0000-0000-0000-000000000001",
		SiteID:     "dc-west",
		ExporterIP: "10.0.0.1",
		Records: []FlowRecord{
			{
				SrcIP:             "192.168.1.10",
				DstIP:             "10.10.0.5",
				SrcPort:           54321,
				DstPort:           443,
				Protocol:          6,
				TOS:               0x18,
				InputIf:           10,
				OutputIf:          20,
				SrcAS:             65001,
				DstAS:             65002,
				Bytes:             2048,
				Packets:           16,
				FlowsCount:        2,
				WindowStartUnixMs: startMs,
				WindowEndUnixMs:   endMs,
			},
			{
				TenantID:          "00000000-0000-0000-0000-000000000001",
				SiteID:            "dc-east",
				ExporterIP:        "10.0.0.2",
				SrcIP:             "10.1.1.1",
				DstIP:             "10.2.2.2",
				SrcPort:           99999,
				DstPort:           70000,
				Protocol:          999,
				TOS:               70000,
				WindowStartUnixMs: startMs,
			},
		},
	}

	rows := MapFlowBatchToWriterRecords(batch)
	if len(rows) != 2 {
		t.Fatalf("len(rows) = %d, want 2", len(rows))
	}

	r0 := rows[0]
	if r0.TenantID != batch.TenantID || r0.SiteID != "dc-west" || r0.ExporterIP != "10.0.0.1" {
		t.Fatalf("unexpected inherited metadata on row 0: %+v", r0)
	}
	if !r0.Timestamp.Equal(time.UnixMilli(endMs).UTC()) {
		t.Fatalf("row 0 timestamp = %v, want %v", r0.Timestamp, time.UnixMilli(endMs).UTC())
	}
	if r0.SrcPort != 54321 || r0.DstPort != 443 || r0.Protocol != 6 || r0.TCPFlags != 0x18 {
		t.Fatalf("unexpected L4 fields on row 0: %+v", r0)
	}
	if r0.InputSNMP != 10 || r0.OutputSNMP != 20 || r0.SrcASN != 65001 || r0.DstASN != 65002 {
		t.Fatalf("unexpected routing fields on row 0: %+v", r0)
	}
	if r0.Bytes != 2048 || r0.Packets != 16 || r0.FlowsCount != 2 {
		t.Fatalf("unexpected counters on row 0: %+v", r0)
	}
	if r0.FlowSource != "netflow" || r0.SamplingRate != 1 {
		t.Fatalf("unexpected defaults on row 0: flow_source=%q sampling_rate=%d", r0.FlowSource, r0.SamplingRate)
	}

	// Row 1 tests WindowStartUnixMs fallback, record-level overrides, and uint clamping.
	r1 := rows[1]
	if r1.SiteID != "dc-east" || r1.ExporterIP != "10.0.0.2" {
		t.Fatalf("expected record-level site/exporter override, got %+v", r1)
	}
	if !r1.Timestamp.Equal(time.UnixMilli(startMs).UTC()) {
		t.Fatalf("row 1 timestamp = %v, want %v", r1.Timestamp, time.UnixMilli(startMs).UTC())
	}
	if r1.SrcPort != math.MaxUint16 || r1.DstPort != math.MaxUint16 || r1.Protocol != math.MaxUint8 || r1.TCPFlags != math.MaxUint16 {
		t.Fatalf("expected clamped integer conversions on row 1, got srcPort=%d dstPort=%d proto=%d flags=%d",
			r1.SrcPort, r1.DstPort, r1.Protocol, r1.TCPFlags)
	}
}

func TestFlowsHandler_LiteMode(t *testing.T) {
	const tenantA = "00000000-0000-0000-0000-000000000001"
	const tenantB = "00000000-0000-0000-0000-000000000002"
	const hostA = "router-01"

	t.Run("writes directly via FlowsWriter with valid mTLS SAN", func(t *testing.T) {
		ins := &spyFlowInserter{}
		h := NewLiteFlowsHandler(writer.NewFlowsWriter(ins))

		ctx := mTLSPeerCtx(tenantA, hostA)
		accepted, err := h.HandleFlowBatch(ctx, &FlowBatch{
			TenantID:   tenantA,
			SiteID:     "dc-1",
			ExporterIP: "10.0.0.1",
			Records: []FlowRecord{
				{SrcIP: "10.0.0.2", DstIP: "10.0.0.3", SrcPort: 1234, DstPort: 443, Protocol: 6, Bytes: 512, Packets: 4, FlowsCount: 1},
			},
		})
		if err != nil {
			t.Fatalf("HandleFlowBatch failed: %v", err)
		}
		if accepted != 1 {
			t.Fatalf("accepted = %d, want 1", accepted)
		}
		if len(ins.batches) != 1 || len(ins.batches[0]) != 1 {
			t.Fatalf("expected 1 batch of 1 row, got %+v", ins.batches)
		}
		if ins.batches[0][0].TenantID != tenantA {
			t.Fatalf("expected tenant_id %q, got %q", tenantA, ins.batches[0][0].TenantID)
		}
	})

	t.Run("rejects unauthenticated request", func(t *testing.T) {
		ins := &spyFlowInserter{}
		h := NewLiteFlowsHandler(writer.NewFlowsWriter(ins))

		_, err := h.HandleFlowBatch(context.Background(), &FlowBatch{
			TenantID: tenantA,
			Records:  []FlowRecord{{SrcIP: "10.0.0.2", DstIP: "10.0.0.3"}},
		})
		if status.Code(err) != codes.Unauthenticated {
			t.Fatalf("got code %v, want Unauthenticated", status.Code(err))
		}
		if len(ins.batches) != 0 {
			t.Fatalf("expected 0 writes on unauthenticated request")
		}
	})

	t.Run("rejects cross-tenant batch mismatch", func(t *testing.T) {
		ins := &spyFlowInserter{}
		h := NewLiteFlowsHandler(writer.NewFlowsWriter(ins))

		_, err := h.HandleFlowBatch(mTLSPeerCtx(tenantA, hostA), &FlowBatch{
			TenantID: tenantB,
			Records:  []FlowRecord{{SrcIP: "10.0.0.2", DstIP: "10.0.0.3"}},
		})
		if status.Code(err) != codes.PermissionDenied {
			t.Fatalf("got code %v, want PermissionDenied", status.Code(err))
		}
		if len(ins.batches) != 0 {
			t.Fatalf("expected 0 writes on cross-tenant mismatch")
		}
	})

	t.Run("rejects cross-tenant record mismatch", func(t *testing.T) {
		ins := &spyFlowInserter{}
		h := NewLiteFlowsHandler(writer.NewFlowsWriter(ins))

		_, err := h.HandleFlowBatch(mTLSPeerCtx(tenantA, hostA), &FlowBatch{
			TenantID: tenantA,
			Records: []FlowRecord{
				{TenantID: tenantB, SrcIP: "10.0.0.2", DstIP: "10.0.0.3"},
			},
		})
		if status.Code(err) != codes.PermissionDenied {
			t.Fatalf("got code %v, want PermissionDenied", status.Code(err))
		}
		if len(ins.batches) != 0 {
			t.Fatalf("expected 0 writes on cross-tenant record mismatch")
		}
	})

	t.Run("rejects batch exceeding MaxFlowRecordsPerBatch", func(t *testing.T) {
		ins := &spyFlowInserter{}
		h := NewLiteFlowsHandler(writer.NewFlowsWriter(ins))

		recs := make([]FlowRecord, MaxFlowRecordsPerBatch+1)
		_, err := h.HandleFlowBatch(mTLSPeerCtx(tenantA, hostA), &FlowBatch{
			TenantID: tenantA,
			Records:  recs,
		})
		if status.Code(err) != codes.ResourceExhausted {
			t.Fatalf("got code %v, want ResourceExhausted", status.Code(err))
		}
	})

	t.Run("surfaces FlowWriter errors as codes.Internal", func(t *testing.T) {
		ins := &spyFlowInserter{err: errors.New("clickhouse down")}
		h := NewLiteFlowsHandler(writer.NewFlowsWriter(ins))

		_, err := h.HandleFlowBatch(mTLSPeerCtx(tenantA, hostA), &FlowBatch{
			TenantID: tenantA,
			Records:  []FlowRecord{{SrcIP: "10.0.0.2", DstIP: "10.0.0.3"}},
		})
		if status.Code(err) != codes.Internal {
			t.Fatalf("got code %v, want Internal", status.Code(err))
		}
	})
}

func TestFlowsHandler_KafkaMode(t *testing.T) {
	const tenantA = "00000000-0000-0000-0000-000000000001"
	const hostA = "router-01"

	prod := &spyFlowProducer{}
	h := NewFlowsHandler(prod)

	accepted, err := h.HandleFlowBatch(mTLSPeerCtx(tenantA, hostA), &FlowBatch{
		TenantID: tenantA,
		SiteID:   "dc-1",
		Records:  []FlowRecord{{SrcIP: "10.0.0.1", DstIP: "10.0.0.2", Bytes: 100}},
	})
	if err != nil {
		t.Fatalf("HandleFlowBatch kafka failed: %v", err)
	}
	if accepted != 1 {
		t.Fatalf("accepted = %d, want 1", accepted)
	}
	if prod.calls != 1 || prod.topic != FlowsTopic || prod.tenantID != tenantA {
		t.Fatalf("unexpected producer call: %+v", prod)
	}
}

func TestFlowsHandler_ServeHTTP(t *testing.T) {
	const tenantA = "00000000-0000-0000-0000-000000000001"
	const tenantB = "00000000-0000-0000-0000-000000000002"
	const rawToken = "test-flow-token"
	sum := sha256.Sum256([]byte(rawToken))
	tokenHash := hex.EncodeToString(sum[:])

	dualAuth := auth.NewDualAuthenticator(staticTokenVerifier{
		tokens: map[string]string{tokenHash: tenantA},
	})
	ins := &spyFlowInserter{}
	h := NewLiteFlowsHandler(writer.NewFlowsWriter(ins))
	h.SetAuthenticator(dualAuth)
	h.SetMaxBodyBytes(512)

	mux := http.NewServeMux()
	h.RegisterHTTP(mux)

	t.Run("unauthenticated returns 401", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodPost, FlowsHTTPPath, bytes.NewBufferString(`{}`))
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)
		if rec.Code != http.StatusUnauthorized {
			t.Fatalf("status = %d, want 401", rec.Code)
		}
	})

	t.Run("GET returns 405", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, FlowsHTTPPath, nil)
		req.Header.Set("Authorization", "Bearer "+rawToken)
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)
		if rec.Code != http.StatusMethodNotAllowed {
			t.Fatalf("status = %d, want 405", rec.Code)
		}
	})

	t.Run("valid bearer POST persists flows and returns 202", func(t *testing.T) {
		body, _ := json.Marshal(FlowBatch{
			SiteID: "dc-1",
			Records: []FlowRecord{
				{SrcIP: "10.0.0.1", DstIP: "10.0.0.2", SrcPort: 1000, DstPort: 443, Protocol: 6, Bytes: 256, Packets: 2, FlowsCount: 1},
			},
		})
		req := httptest.NewRequest(http.MethodPost, FlowsHTTPPath, bytes.NewReader(body))
		req.Header.Set("Authorization", "Bearer "+rawToken)
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)
		if rec.Code != http.StatusAccepted {
			t.Fatalf("status = %d, want 202 (body=%s)", rec.Code, rec.Body.String())
		}
		if len(ins.batches) != 1 || ins.batches[0][0].TenantID != tenantA {
			t.Fatalf("expected persisted flow for tenant %q, got %+v", tenantA, ins.batches)
		}
	})

	t.Run("cross-tenant bearer POST returns 403", func(t *testing.T) {
		body, _ := json.Marshal(FlowBatch{
			TenantID: tenantB,
			Records:  []FlowRecord{{SrcIP: "10.0.0.1", DstIP: "10.0.0.2"}},
		})
		req := httptest.NewRequest(http.MethodPost, FlowsHTTPPath, bytes.NewReader(body))
		req.Header.Set("Authorization", "Bearer "+rawToken)
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)
		if rec.Code != http.StatusForbidden {
			t.Fatalf("status = %d, want 403", rec.Code)
		}
	})

	t.Run("oversized body returns 413", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodPost, FlowsHTTPPath, bytes.NewReader(bytes.Repeat([]byte("a"), 1024)))
		req.Header.Set("Authorization", "Bearer "+rawToken)
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)
		if rec.Code != http.StatusRequestEntityTooLarge {
			t.Fatalf("status = %d, want 413", rec.Code)
		}
	})

	t.Run("invalid JSON returns 400", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodPost, FlowsHTTPPath, bytes.NewBufferString(`{not-json`))
		req.Header.Set("Authorization", "Bearer "+rawToken)
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)
		if rec.Code != http.StatusBadRequest {
			t.Fatalf("status = %d, want 400", rec.Code)
		}
	})
}
