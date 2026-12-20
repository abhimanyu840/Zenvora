package writer

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"
)

type mockTraceInserter struct {
	batches [][]SpanRecord
	err     error
}

func (m *mockTraceInserter) InsertSpans(_ context.Context, rows []SpanRecord) error {
	if m.err != nil {
		return m.err
	}
	cp := make([]SpanRecord, len(rows))
	copy(cp, rows)
	m.batches = append(m.batches, cp)
	return nil
}

func serializedSpanPayloadBytes(t *testing.T, r SpanRecord) int {
	t.Helper()
	resBytes, err := json.Marshal(r.ResourceAttrs)
	if err != nil {
		t.Fatalf("marshal resource_attrs: %v", err)
	}
	spanBytes, err := json.Marshal(r.SpanAttrs)
	if err != nil {
		t.Fatalf("marshal span_attrs: %v", err)
	}
	return len(resBytes) + len(spanBytes) + len(r.EventsJSON)
}

func TestTracesWriter_InsertsValidSpans(t *testing.T) {
	ins := &mockTraceInserter{}
	tw := NewTracesWriter(ins)

	start := time.Date(2026, 12, 20, 6, 0, 0, 0, time.UTC)
	end := start.Add(25 * time.Millisecond)

	err := tw.WriteSpans(context.Background(), []SpanRecord{
		{
			TenantID:      "11111111-1111-1111-1111-111111111111",
			TraceID:       "0123456789abcdef0123456789abcdef",
			SpanID:        "0123456789abcdef",
			ParentSpanID:  "fedcba9876543210",
			ServiceName:   "checkout-api",
			SpanName:      "POST /orders",
			SpanKind:      "SERVER",
			StartTime:     start,
			EndTime:       end,
			DurationNS:    uint64(25 * time.Millisecond),
			StatusCode:    "OK",
			StatusMessage: "",
			ResourceAttrs: map[string]string{"service.name": "checkout-api"},
			SpanAttrs:     map[string]string{"http.method": "POST"},
			EventsJSON:    `[{"name":"validated"}]`,
		},
	})
	if err != nil {
		t.Fatalf("WriteSpans failed: %v", err)
	}
	if len(ins.batches) != 1 || len(ins.batches[0]) != 1 {
		t.Fatalf("expected 1 batch of 1 row, got %+v", ins.batches)
	}
	got := ins.batches[0][0]
	if got.ServiceName != "checkout-api" || got.TraceID != "0123456789abcdef0123456789abcdef" {
		t.Fatalf("unexpected inserted span: %+v", got)
	}
}

func TestTracesWriter_RejectsInvalidTenantUUID(t *testing.T) {
	cases := []struct {
		name     string
		tenantID string
	}{
		{name: "empty", tenantID: ""},
		{name: "malformed", tenantID: "not-a-uuid"},
		{name: "whitespace", tenantID: "   "},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			ins := &mockTraceInserter{}
			tw := NewTracesWriter(ins)
			err := tw.WriteSpans(context.Background(), []SpanRecord{
				{
					TenantID:    tc.tenantID,
					TraceID:     "0123456789abcdef0123456789abcdef",
					SpanID:      "0123456789abcdef",
					ServiceName: "checkout-api",
				},
			})
			if err == nil {
				t.Fatalf("expected error for invalid tenant_id %q, got nil", tc.tenantID)
			}
			if !strings.Contains(err.Error(), "tenant_id") {
				t.Fatalf("expected error mentioning tenant_id, got %v", err)
			}
			if len(ins.batches) != 0 {
				t.Fatalf("inserter must not be called when tenant_id is invalid")
			}
		})
	}
}

func TestTracesWriter_Enforces1MiBSpanCap(t *testing.T) {
	if MaxSpanPayloadBytes != 1<<20 {
		t.Fatalf("MaxSpanPayloadBytes = %d, want %d", MaxSpanPayloadBytes, 1<<20)
	}

	ins := &mockTraceInserter{}
	tw := NewTracesWriter(ins)

	oversized := SpanRecord{
		TenantID:    "11111111-1111-1111-1111-111111111111",
		TraceID:     "0123456789abcdef0123456789abcdef",
		SpanID:      "0123456789abcdef",
		ServiceName: "checkout-api",
		ResourceAttrs: map[string]string{
			"service.name": "checkout-api",
			"res.blob":     strings.Repeat("r", 300<<10),
		},
		SpanAttrs: map[string]string{
			"http.method": "POST",
			"span.blob":   strings.Repeat("s", 900<<10),
		},
		EventsJSON: `[{"name":"big","data":"` + strings.Repeat("e", 700<<10) + `"}]`,
	}

	if err := tw.WriteSpans(context.Background(), []SpanRecord{oversized}); err != nil {
		t.Fatalf("WriteSpans failed on oversized span: %v", err)
	}
	if len(ins.batches) != 1 || len(ins.batches[0]) != 1 {
		t.Fatalf("expected batch to be written with capped span, got %d batches", len(ins.batches))
	}
	got := ins.batches[0][0]
	total := serializedSpanPayloadBytes(t, got)
	if total > MaxSpanPayloadBytes {
		t.Fatalf("capped span payload size %d exceeds MaxSpanPayloadBytes %d", total, MaxSpanPayloadBytes)
	}
	if got.EventsJSON != "[]" {
		t.Fatalf("expected oversized events_json to be trimmed to [], got len=%d", len(got.EventsJSON))
	}

	// Verify determinism and trimming of span_attrs even when events_json is empty.
	attrsOnly := SpanRecord{
		ResourceAttrs: map[string]string{"env": "prod"},
		SpanAttrs: map[string]string{
			"keep": "small",
			"big1": strings.Repeat("a", 700<<10),
			"big2": strings.Repeat("b", 700<<10),
		},
		EventsJSON: "[]",
	}
	CapSpanPayload(&attrsOnly, MaxSpanPayloadBytes)
	if gotSize := serializedSpanPayloadBytes(t, attrsOnly); gotSize > MaxSpanPayloadBytes {
		t.Fatalf("attrs-only capped size %d exceeds %d", gotSize, MaxSpanPayloadBytes)
	}
	if attrsOnly.SpanAttrs["keep"] != "small" {
		t.Fatalf("expected small attr to be preserved when oversized attrs are dropped")
	}
}
