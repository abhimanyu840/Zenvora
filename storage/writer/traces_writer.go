package writer

import (
	"context"
	"encoding/json"
	"fmt"
	"sort"
	"time"

	"github.com/ClickHouse/clickhouse-go/v2/lib/driver"
	"github.com/google/uuid"
)

// MaxSpanPayloadBytes caps serialized resource_attrs + span_attrs + events_json per span at 1 MiB.
const MaxSpanPayloadBytes = 1 << 20

// SpanRecord represents a normalized OTLP trace span persisted to ClickHouse otel_traces.
type SpanRecord struct {
	TenantID      string            `json:"tenant_id"`
	TraceID       string            `json:"trace_id"`
	SpanID        string            `json:"span_id"`
	ParentSpanID  string            `json:"parent_span_id"`
	ServiceName   string            `json:"service_name"`
	SpanName      string            `json:"span_name"`
	SpanKind      string            `json:"span_kind"`
	StartTime     time.Time         `json:"start_time"`
	EndTime       time.Time         `json:"end_time"`
	DurationNS    uint64            `json:"duration_ns"`
	StatusCode    string            `json:"status_code"`
	StatusMessage string            `json:"status_message"`
	ResourceAttrs map[string]string `json:"resource_attrs"`
	SpanAttrs     map[string]string `json:"span_attrs"`
	EventsJSON    string            `json:"events_json"`
}

// TraceBatchInserter abstracts ClickHouse batch insertion for otel_traces.
type TraceBatchInserter interface {
	InsertSpans(ctx context.Context, rows []SpanRecord) error
}

// ClickHouseTraceInserter writes SpanRecord batches to ClickHouse otel_traces.
type ClickHouseTraceInserter struct {
	conn driver.Conn
}

// NewClickHouseTraceInserter creates a ClickHouseTraceInserter backed by driver.Conn.
func NewClickHouseTraceInserter(conn driver.Conn) *ClickHouseTraceInserter {
	return &ClickHouseTraceInserter{conn: conn}
}

// InsertSpans validates tenant_id UUIDs (failing closed), caps payloads to 1 MiB,
// and batch-inserts SpanRecord rows into otel_traces.
func (c *ClickHouseTraceInserter) InsertSpans(ctx context.Context, rows []SpanRecord) error {
	if len(rows) == 0 {
		return nil
	}
	batch, err := c.conn.PrepareBatch(ctx, `INSERT INTO otel_traces (
		tenant_id, trace_id, span_id, parent_span_id,
		service_name, span_name, span_kind,
		start_time, end_time, duration_ns,
		status_code, status_message,
		resource_attrs, span_attrs, events_json
	)`)
	if err != nil {
		return fmt.Errorf("prepare otel_traces batch: %w", err)
	}
	for _, r := range rows {
		tid, err := uuid.Parse(r.TenantID)
		if err != nil {
			return fmt.Errorf("invalid tenant_id %q: %w", r.TenantID, err)
		}
		rec := cloneSpanRecord(r)
		CapSpanPayload(&rec, MaxSpanPayloadBytes)

		startTS := rec.StartTime.UTC()
		if startTS.IsZero() {
			startTS = time.Now().UTC()
		}
		endTS := rec.EndTime.UTC()
		if endTS.IsZero() || endTS.Before(startTS) {
			endTS = startTS
		}
		eventsJSON := rec.EventsJSON
		if eventsJSON == "" {
			eventsJSON = "[]"
		}

		if err := batch.Append(
			tid,
			rec.TraceID,
			rec.SpanID,
			rec.ParentSpanID,
			rec.ServiceName,
			rec.SpanName,
			rec.SpanKind,
			startTS,
			endTS,
			rec.DurationNS,
			rec.StatusCode,
			rec.StatusMessage,
			rec.ResourceAttrs,
			rec.SpanAttrs,
			eventsJSON,
		); err != nil {
			return fmt.Errorf("append otel_traces row: %w", err)
		}
	}
	if err := batch.Send(); err != nil {
		return fmt.Errorf("send otel_traces batch: %w", err)
	}
	return nil
}

// TracesWriter validates tenant UUIDs, caps attr/event payloads, and inserts spans.
type TracesWriter struct {
	inserter TraceBatchInserter
}

// NewTracesWriter creates a TracesWriter backed by inserter.
func NewTracesWriter(inserter TraceBatchInserter) *TracesWriter {
	return &TracesWriter{inserter: inserter}
}

// WriteSpans fails closed on invalid tenant_id UUIDs, enforces MaxSpanPayloadBytes
// per span on a cloned slice, and delegates batch insertion to inserter.
func (w *TracesWriter) WriteSpans(ctx context.Context, rows []SpanRecord) error {
	if len(rows) == 0 {
		return nil
	}
	prepared := make([]SpanRecord, len(rows))
	for i, r := range rows {
		if _, err := uuid.Parse(r.TenantID); err != nil {
			return fmt.Errorf("invalid tenant_id %q: %w", r.TenantID, err)
		}
		rec := cloneSpanRecord(r)
		CapSpanPayload(&rec, MaxSpanPayloadBytes)
		prepared[i] = rec
	}
	return w.inserter.InsertSpans(ctx, prepared)
}

func cloneSpanRecord(r SpanRecord) SpanRecord {
	cp := r
	cp.ResourceAttrs = copyStringMap(r.ResourceAttrs)
	cp.SpanAttrs = copyStringMap(r.SpanAttrs)
	return cp
}

func spanSerializedPayloadSize(r *SpanRecord) int {
	resBytes, err := json.Marshal(r.ResourceAttrs)
	if err != nil {
		resBytes = []byte("{}")
	}
	spanBytes, err := json.Marshal(r.SpanAttrs)
	if err != nil {
		spanBytes = []byte("{}")
	}
	return len(resBytes) + len(spanBytes) + len(r.EventsJSON)
}

func trimMapLargestFirst(m map[string]string, r *SpanRecord, maxBytes int) {
	if len(m) == 0 {
		return
	}
	type entry struct {
		key  string
		size int
	}
	entries := make([]entry, 0, len(m))
	for k, v := range m {
		entries = append(entries, entry{key: k, size: len(k) + len(v)})
	}
	// Deterministic ordering: largest entries dropped first, tie-break by key descending.
	sort.Slice(entries, func(i, j int) bool {
		if entries[i].size != entries[j].size {
			return entries[i].size > entries[j].size
		}
		return entries[i].key > entries[j].key
	})
	for _, e := range entries {
		if spanSerializedPayloadSize(r) <= maxBytes {
			return
		}
		delete(m, e.key)
	}
}

// CapSpanPayload trims oversized events_json, span_attrs, and resource_attrs
// deterministically so the combined JSON-serialized resource_attrs + span_attrs
// + events_json bytes never exceed maxBytes.
func CapSpanPayload(r *SpanRecord, maxBytes int) {
	if r == nil {
		return
	}
	if maxBytes <= 0 {
		maxBytes = MaxSpanPayloadBytes
	}
	if r.ResourceAttrs == nil {
		r.ResourceAttrs = map[string]string{}
	}
	if r.SpanAttrs == nil {
		r.SpanAttrs = map[string]string{}
	}
	if r.EventsJSON == "" {
		r.EventsJSON = "[]"
	}
	if spanSerializedPayloadSize(r) <= maxBytes {
		return
	}

	// 1. Shed events_json first while keeping valid JSON array representation.
	if r.EventsJSON != "[]" {
		r.EventsJSON = "[]"
		if spanSerializedPayloadSize(r) <= maxBytes {
			return
		}
	}

	// 2. Shed largest span_attrs entries deterministically.
	trimMapLargestFirst(r.SpanAttrs, r, maxBytes)
	if spanSerializedPayloadSize(r) <= maxBytes {
		return
	}

	// 3. Shed largest resource_attrs entries deterministically.
	trimMapLargestFirst(r.ResourceAttrs, r, maxBytes)
	if spanSerializedPayloadSize(r) <= maxBytes {
		return
	}

	// Extreme tiny-budget fallback (e.g., maxBytes < 6).
	r.EventsJSON = ""
}
