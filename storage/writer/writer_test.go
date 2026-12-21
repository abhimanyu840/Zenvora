package writer

import (
	"context"
	"fmt"
	"strings"
	"testing"
	"time"
	"unicode/utf8"

	ingestv1 "github.com/abhimanyu840/Zenvora/proto/gen/go/zenvora/ingest/v1"
	"github.com/google/uuid"
	"google.golang.org/protobuf/types/known/timestamppb"
)

type recordedSeries struct {
	TenantID   uuid.UUID
	SeriesID   uuid.UUID
	HostID     string
	MetricName string
	Unit       string
	Kind       string
	Labels     map[string]string
	UpdatedAt  time.Time
}

type recordedSample struct {
	TenantID     uuid.UUID
	SeriesID     uuid.UUID
	Timestamp    time.Time
	Value        float64
	CounterValue uint64
}

type mockInserter struct {
	series  []recordedSeries
	samples []recordedSample
	logs    []LogRow
	events  []EventRow
	err     error
}

func (m *mockInserter) InsertSeries(_ context.Context, rows []SeriesRow) error {
	if m.err != nil {
		return m.err
	}
	for _, r := range rows {
		m.series = append(m.series, recordedSeries{
			TenantID:   r.TenantID,
			SeriesID:   r.SeriesID,
			HostID:     r.HostID,
			MetricName: r.MetricName,
			Unit:       r.Unit,
			Kind:       r.Kind,
			Labels:     r.Labels,
			UpdatedAt:  r.UpdatedAt,
		})
	}
	return nil
}

func (m *mockInserter) InsertSamples(_ context.Context, rows []SampleRow) error {
	if m.err != nil {
		return m.err
	}
	for _, r := range rows {
		m.samples = append(m.samples, recordedSample{
			TenantID:     r.TenantID,
			SeriesID:     r.SeriesID,
			Timestamp:    r.Timestamp,
			Value:        r.Value,
			CounterValue: r.CounterValue,
		})
	}
	return nil
}

func (m *mockInserter) InsertLogs(_ context.Context, rows []LogRow) error {
	if m.err != nil {
		return m.err
	}
	m.logs = append(m.logs, rows...)
	return nil
}

func (m *mockInserter) InsertEvents(_ context.Context, rows []EventRow) error {
	if m.err != nil {
		return m.err
	}
	m.events = append(m.events, rows...)
	return nil
}

func TestComputeSeriesIDDeterministic(t *testing.T) {
	labelsA := map[string]string{"cpu": "0", "mode": "user", "env": "prod"}
	labelsB := map[string]string{"env": "prod", "cpu": "0", "mode": "user"}

	id1 := ComputeSeriesID("00000000-0000-0000-0000-000000000001", "host-1", "system.cpu.utilization", labelsA)
	id2 := ComputeSeriesID("00000000-0000-0000-0000-000000000001", "host-1", "system.cpu.utilization", labelsB)
	if id1 != id2 {
		t.Fatalf("expected deterministic UUID, got %s != %s", id1, id2)
	}

	idDiff := ComputeSeriesID("00000000-0000-0000-0000-000000000001", "host-2", "system.cpu.utilization", labelsA)
	if id1 == idDiff {
		t.Fatalf("expected different series_id for different host_id, got %s", id1)
	}
}

func TestBatchWriterWriteEnvelopesDeduplicatesSeries(t *testing.T) {
	mock := &mockInserter{}
	bw := NewBatchWriter(mock)

	ts := time.Date(2026, 12, 5, 10, 0, 0, 0, time.UTC)
	env := &ingestv1.Envelope{
		TenantId:      "00000000-0000-0000-0000-000000000001",
		HostId:        "dev-host-01",
		SchemaVersion: 1,
		SentAt:        timestamppb.New(ts),
		Payload: &ingestv1.Envelope_Metrics{
			Metrics: &ingestv1.MetricBatch{
				Samples: []*ingestv1.MetricSample{
					{
						MetricName: "system.cpu.utilization",
						Unit:       "1",
						Kind:       ingestv1.MetricKind_METRIC_KIND_GAUGE,
						Labels:     map[string]string{"state": "active"},
						Timestamp:  timestamppb.New(ts),
						Value:      0.42,
					},
				},
			},
		},
	}

	n, err := bw.WriteEnvelopes(context.Background(), []*ingestv1.Envelope{env})
	if err != nil {
		t.Fatalf("first WriteEnvelopes failed: %v", err)
	}
	if n != 1 {
		t.Fatalf("got sample count %d, want 1", n)
	}
	if len(mock.series) != 1 || len(mock.samples) != 1 {
		t.Fatalf("got series=%d samples=%d, want 1 and 1", len(mock.series), len(mock.samples))
	}

	// Second write of the same series should skip metrics_series insertion.
	n, err = bw.WriteEnvelopes(context.Background(), []*ingestv1.Envelope{env})
	if err != nil {
		t.Fatalf("second WriteEnvelopes failed: %v", err)
	}
	if n != 1 {
		t.Fatalf("got sample count %d, want 1", n)
	}
	if len(mock.series) != 1 {
		t.Fatalf("expected cached series to be skipped, got %d series inserts", len(mock.series))
	}
	if len(mock.samples) != 2 {
		t.Fatalf("expected 2 sample inserts, got %d", len(mock.samples))
	}
}

func TestBatchWriterInvalidTenantUUID(t *testing.T) {
	mock := &mockInserter{}
	bw := NewBatchWriter(mock)

	env := &ingestv1.Envelope{
		TenantId: "not-a-uuid",
		HostId:   "dev-host-01",
		Payload: &ingestv1.Envelope_Metrics{
			Metrics: &ingestv1.MetricBatch{
				Samples: []*ingestv1.MetricSample{
					{MetricName: "system.cpu.utilization", Value: 0.5},
				},
			},
		},
	}

	if _, err := bw.WriteEnvelopes(context.Background(), []*ingestv1.Envelope{env}); err == nil {
		t.Fatal("expected error for invalid tenant_id UUID, got nil")
	}
}

func TestBatchWriterWriteLogsEventsAndHeartbeat(t *testing.T) {
	mock := &mockInserter{}
	bw := NewBatchWriter(mock)

	ts := time.Date(2026, 12, 5, 11, 0, 0, 0, time.UTC)
	tenantID := "00000000-0000-0000-0000-000000000001"

	logEnv := &ingestv1.Envelope{
		TenantId: tenantID,
		HostId:   "host-01",
		SentAt:   timestamppb.New(ts),
		Payload: &ingestv1.Envelope_Logs{
			Logs: &ingestv1.LogBatch{
				Records: []*ingestv1.LogRecord{
					{
						Timestamp:  timestamppb.New(ts),
						Severity:   ingestv1.LogSeverity_LOG_SEVERITY_ERROR,
						Source:     "/var/log/syslog",
						Body:       "disk full",
						Attributes: map[string]string{"unit": "systemd"},
					},
				},
			},
		},
	}

	eventEnv := &ingestv1.Envelope{
		TenantId: tenantID,
		HostId:   "host-01",
		SentAt:   timestamppb.New(ts),
		Payload: &ingestv1.Envelope_Events{
			Events: &ingestv1.EventBatch{
				Events: []*ingestv1.EventRecord{
					{
						EventId:    "evt-1",
						Timestamp:  timestamppb.New(ts),
						Source:     "snmp",
						EventType:  "link_down",
						Severity:   "critical",
						Summary:    "eth0 link down",
						Attributes: map[string]string{"iface": "eth0"},
					},
				},
			},
		},
	}

	hbEnv := &ingestv1.Envelope{
		TenantId: tenantID,
		HostId:   "host-01",
		SentAt:   timestamppb.New(ts),
		Payload: &ingestv1.Envelope_Heartbeat{
			Heartbeat: &ingestv1.Heartbeat{
				AgentVersion:  "0.1.0",
				UptimeSeconds: 120,
				HostLabels:    map[string]string{"os": "linux"},
			},
		},
	}

	n, err := bw.WriteEnvelopes(context.Background(), []*ingestv1.Envelope{logEnv, eventEnv, hbEnv})
	if err != nil {
		t.Fatalf("WriteEnvelopes failed: %v", err)
	}
	if n != 3 {
		t.Fatalf("got count %d, want 3", n)
	}
	if len(mock.logs) != 1 {
		t.Fatalf("got %d logs, want 1", len(mock.logs))
	}
	if mock.logs[0].Severity != "error" || mock.logs[0].Body != "disk full" || mock.logs[0].Source != "/var/log/syslog" {
		t.Fatalf("unexpected log row: %+v", mock.logs[0])
	}
	if len(mock.events) != 2 {
		t.Fatalf("got %d events, want 2", len(mock.events))
	}
	if mock.events[0].EventID != "evt-1" || mock.events[0].EventType != "link_down" || mock.events[0].Summary != "eth0 link down" {
		t.Fatalf("unexpected event row: %+v", mock.events[0])
	}
	if mock.events[1].EventType != "heartbeat" || mock.events[1].Severity != "info" {
		t.Fatalf("unexpected heartbeat event row: %+v", mock.events[1])
	}
}

func TestEnrichEnvelopeAttributesPropagatesProvenanceWithCaps(t *testing.T) {
	mock := &mockInserter{}
	bw := NewBatchWriter(mock)
	ts := time.Date(2026, 12, 20, 12, 0, 0, 0, time.UTC)
	tenantID := "00000000-0000-0000-0000-000000000001"
	longKey := strings.Repeat("k", 200)

	logEnv := &ingestv1.Envelope{
		TenantId:              tenantID,
		HostId:                "host-prov-01",
		SchemaVersion:         1,
		SentAt:                timestamppb.New(ts),
		SourceId:              "agent-01",
		SourceInstanceId:      "inst-west-1",
		CollectionMethod:      "agent",
		IdempotencyKey:        longKey,
		MappingProfileVersion: "1.2.3",
		Payload: &ingestv1.Envelope_Logs{
			Logs: &ingestv1.LogBatch{
				Records: []*ingestv1.LogRecord{
					{
						Timestamp:  timestamppb.New(ts),
						Severity:   ingestv1.LogSeverity_LOG_SEVERITY_INFO,
						Source:     "syslog",
						Body:       "started",
						Attributes: map[string]string{"unit": "app", "source_id": "record-override"},
					},
				},
			},
		},
	}

	eventEnv := &ingestv1.Envelope{
		TenantId:              tenantID,
		HostId:                "host-prov-01",
		SchemaVersion:         1,
		SentAt:                timestamppb.New(ts),
		SourceId:              "collector-snmp-01",
		SourceInstanceId:      "site-eu-1",
		CollectionMethod:      "snmp_trap",
		IdempotencyKey:        "idemp-evt-001",
		MappingProfileVersion: "2.0.0",
		Payload: &ingestv1.Envelope_Events{
			Events: &ingestv1.EventBatch{
				Events: []*ingestv1.EventRecord{
					{
						EventId:   "evt-prov-1",
						Timestamp: timestamppb.New(ts),
						Source:    "snmp",
						EventType: "trap",
						Severity:  "warn",
						Summary:   "link flap",
					},
				},
			},
		},
	}

	// Verify schema_version=1 envelope with no additive fields leaves attrs untouched.
	legacyEnv := &ingestv1.Envelope{
		TenantId:      tenantID,
		HostId:        "host-legacy-01",
		SchemaVersion: 1,
		SentAt:        timestamppb.New(ts),
		Payload: &ingestv1.Envelope_Logs{
			Logs: &ingestv1.LogBatch{
				Records: []*ingestv1.LogRecord{
					{
						Timestamp:  timestamppb.New(ts),
						Severity:   ingestv1.LogSeverity_LOG_SEVERITY_INFO,
						Source:     "app",
						Body:       "legacy log",
						Attributes: map[string]string{"k": "v"},
					},
				},
			},
		},
	}

	// Verify 16-label cap stops adding provenance keys beyond maxEnvelopeAttributes.
	fullAttrs := make(map[string]string, 15)
	for i := 0; i < 15; i++ {
		fullAttrs[fmt.Sprintf("custom_%02d", i)] = "val"
	}
	cappedEnv := &ingestv1.Envelope{
		TenantId:              tenantID,
		HostId:                "host-cap-01",
		SchemaVersion:         1,
		SentAt:                timestamppb.New(ts),
		SourceId:              "src-cap",
		SourceInstanceId:      "inst-cap",
		CollectionMethod:      "http",
		IdempotencyKey:        "idemp-cap",
		MappingProfileVersion: "1.0.0",
		Payload: &ingestv1.Envelope_Events{
			Events: &ingestv1.EventBatch{
				Events: []*ingestv1.EventRecord{
					{
						EventId:    "evt-cap-1",
						Timestamp:  timestamppb.New(ts),
						Source:     "http",
						EventType:  "push",
						Severity:   "info",
						Summary:    "capped attrs",
						Attributes: fullAttrs,
					},
				},
			},
		},
	}

	// Also verify UTF-8 boundary truncation for multibyte characters.
	utf8Env := &ingestv1.Envelope{
		TenantId:       tenantID,
		IdempotencyKey: strings.Repeat("é", 100), // 200 bytes in UTF-8
	}
	utf8Out := enrichEnvelopeAttributes(utf8Env, nil)
	if len(utf8Out["idempotency_key"]) > maxEnvelopeAttrValueByte || !utf8.ValidString(utf8Out["idempotency_key"]) {
		t.Fatalf("expected valid UTF-8 truncated <= %d bytes, got len=%d valid=%v",
			maxEnvelopeAttrValueByte, len(utf8Out["idempotency_key"]), utf8.ValidString(utf8Out["idempotency_key"]))
	}

	n, err := bw.WriteEnvelopes(context.Background(), []*ingestv1.Envelope{logEnv, eventEnv, legacyEnv, cappedEnv})
	if err != nil {
		t.Fatalf("WriteEnvelopes failed: %v", err)
	}
	if n != 4 {
		t.Fatalf("got count %d, want 4", n)
	}

	// Record-level source_id preserved; other provenance keys populated; idempotency_key capped at 128 bytes.
	gotLog := mock.logs[0].Attributes
	if gotLog["source_id"] != "record-override" {
		t.Fatalf("expected record-level source_id preserved, got %q", gotLog["source_id"])
	}
	if gotLog["source_instance_id"] != "inst-west-1" || gotLog["collection_method"] != "agent" || gotLog["mapping_profile_version"] != "1.2.3" {
		t.Fatalf("missing provenance on log row: %+v", gotLog)
	}
	if len(gotLog["idempotency_key"]) != maxEnvelopeAttrValueByte {
		t.Fatalf("expected idempotency_key truncated to %d bytes, got %d", maxEnvelopeAttrValueByte, len(gotLog["idempotency_key"]))
	}

	// Event row gets all 5 provenance keys.
	gotEvt := mock.events[0].Attributes
	if gotEvt["source_id"] != "collector-snmp-01" ||
		gotEvt["source_instance_id"] != "site-eu-1" ||
		gotEvt["collection_method"] != "snmp_trap" ||
		gotEvt["idempotency_key"] != "idemp-evt-001" ||
		gotEvt["mapping_profile_version"] != "2.0.0" {
		t.Fatalf("unexpected event provenance attributes: %+v", gotEvt)
	}

	// Legacy envelope has only its original attribute.
	gotLegacy := mock.logs[1].Attributes
	if len(gotLegacy) != 1 || gotLegacy["k"] != "v" {
		t.Fatalf("expected legacy envelope attrs unchanged, got %+v", gotLegacy)
	}

	// Capped envelope stops at 16 total attributes.
	gotCapped := mock.events[1].Attributes
	if len(gotCapped) != maxEnvelopeAttributes {
		t.Fatalf("expected capped attrs length %d, got %d (%+v)", maxEnvelopeAttributes, len(gotCapped), gotCapped)
	}
	if gotCapped["source_id"] != "src-cap" {
		t.Fatalf("expected first provenance key source_id to fit under cap, got %+v", gotCapped)
	}
}
