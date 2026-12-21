package sink_test

import (
	"context"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/abhimanyu840/Zenvora/gateway/internal/ingest"
	"github.com/abhimanyu840/Zenvora/gateway/internal/sink"
	ingestv1 "github.com/abhimanyu840/Zenvora/proto/gen/go/zenvora/ingest/v1"
	"github.com/abhimanyu840/Zenvora/storage/writer"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/timestamppb"
)

type captureBatchInserter struct {
	mu      sync.Mutex
	series  []writer.SeriesRow
	samples []writer.SampleRow
	logs    []writer.LogRow
	events  []writer.EventRow
}

func (c *captureBatchInserter) InsertSeries(_ context.Context, rows []writer.SeriesRow) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.series = append(c.series, rows...)
	return nil
}

func (c *captureBatchInserter) InsertSamples(_ context.Context, rows []writer.SampleRow) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.samples = append(c.samples, rows...)
	return nil
}

func (c *captureBatchInserter) InsertLogs(_ context.Context, rows []writer.LogRow) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.logs = append(c.logs, rows...)
	return nil
}

func (c *captureBatchInserter) InsertEvents(_ context.Context, rows []writer.EventRow) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.events = append(c.events, rows...)
	return nil
}

func normalizeSeriesForDiff(rows []writer.SeriesRow) []writer.SeriesRow {
	out := make([]writer.SeriesRow, len(rows))
	for i, r := range rows {
		r.UpdatedAt = time.Time{}
		out[i] = r
	}
	return out
}

func canonicalParityFixtures(tenantID string) []*ingestv1.Envelope {
	sentAt := time.Date(2026, 12, 20, 12, 0, 0, 0, time.UTC)
	observedAt := sentAt.Add(-2 * time.Second)
	collectedAt := sentAt.Add(-1 * time.Second)

	return []*ingestv1.Envelope{
		{
			TenantId:              tenantID,
			HostId:                "parity-host-01",
			SchemaVersion:         1,
			SentAt:                timestamppb.New(sentAt),
			SourceId:              "agent-parity-01",
			SourceInstanceId:      "inst-us-east-1",
			CollectionMethod:      "agent",
			ObservedAt:            timestamppb.New(observedAt),
			CollectedAt:           timestamppb.New(collectedAt),
			IdempotencyKey:        "idemp-parity-metrics-001",
			MappingProfileVersion: "1.0.0",
			Payload: &ingestv1.Envelope_Metrics{
				Metrics: &ingestv1.MetricBatch{
					Samples: []*ingestv1.MetricSample{
						{
							MetricName: "system.cpu.utilization",
							Unit:       "ratio",
							Kind:       ingestv1.MetricKind_METRIC_KIND_GAUGE,
							Labels:     map[string]string{"env": "prod", "region": "us-east"},
							Timestamp:  timestamppb.New(observedAt),
							Value:      0.42,
						},
						{
							MetricName:   "network.rx.bytes",
							Unit:         "bytes",
							Kind:         ingestv1.MetricKind_METRIC_KIND_COUNTER,
							Labels:       map[string]string{"iface": "eth0"},
							Timestamp:    timestamppb.New(observedAt),
							CounterValue: 987654321,
						},
					},
				},
			},
		},
		{
			TenantId:              tenantID,
			HostId:                "parity-host-01",
			SchemaVersion:         1,
			SentAt:                timestamppb.New(sentAt),
			SourceId:              "agent-parity-01",
			SourceInstanceId:      "inst-us-east-1",
			CollectionMethod:      "agent",
			ObservedAt:            timestamppb.New(observedAt),
			CollectedAt:           timestamppb.New(collectedAt),
			IdempotencyKey:        "idemp-parity-logs-001",
			MappingProfileVersion: "1.0.0",
			Payload: &ingestv1.Envelope_Logs{
				Logs: &ingestv1.LogBatch{
					Records: []*ingestv1.LogRecord{
						{
							Timestamp:  timestamppb.New(observedAt),
							Severity:   ingestv1.LogSeverity_LOG_SEVERITY_WARN,
							Source:     "systemd",
							Body:       "disk queue depth elevated",
							Attributes: map[string]string{"unit": "postgres.service", "env": "prod"},
						},
					},
				},
			},
		},
		{
			TenantId:              tenantID,
			HostId:                "parity-host-01",
			SchemaVersion:         1,
			SentAt:                timestamppb.New(sentAt),
			SourceId:              "collector-snmp-01",
			SourceInstanceId:      "site-eu-west-1",
			CollectionMethod:      "snmp_trap",
			ObservedAt:            timestamppb.New(observedAt),
			CollectedAt:           timestamppb.New(collectedAt),
			IdempotencyKey:        "idemp-parity-events-001",
			MappingProfileVersion: "1.0.0",
			Payload: &ingestv1.Envelope_Events{
				Events: &ingestv1.EventBatch{
					Events: []*ingestv1.EventRecord{
						{
							EventId:    "evt-parity-001",
							Timestamp:  timestamppb.New(observedAt),
							Source:     "snmp",
							EventType:  "link_down",
							Severity:   "critical",
							Summary:    "interface Gi0/1 transitioned down",
							Attributes: map[string]string{"ifName": "Gi0/1", "vendor": "cisco"},
						},
					},
				},
			},
		},
		{
			TenantId:              tenantID,
			HostId:                "parity-host-01",
			SchemaVersion:         1,
			SentAt:                timestamppb.New(sentAt),
			SourceId:              "agent-parity-01",
			SourceInstanceId:      "inst-us-east-1",
			CollectionMethod:      "agent",
			ObservedAt:            timestamppb.New(observedAt),
			CollectedAt:           timestamppb.New(collectedAt),
			IdempotencyKey:        "idemp-parity-hb-001",
			MappingProfileVersion: "1.0.0",
			Payload: &ingestv1.Envelope_Heartbeat{
				Heartbeat: &ingestv1.Heartbeat{
					AgentVersion:      "2.1.0",
					UptimeSeconds:     86400,
					SqliteBufferBytes: 4096,
					HostLabels:        map[string]string{"os": "linux", "tier": "db"},
				},
			},
		},
	}
}

func TestLiteVsKafkaSinkParity(t *testing.T) {
	const tenantID = "00000000-0000-0000-0000-000000000001"
	const otherTenantID = "00000000-0000-0000-0000-000000000002"
	ctx := context.Background()

	t.Run("canonical fixtures produce identical writer rows and preserve additive fields", func(t *testing.T) {
		fixtures := canonicalParityFixtures(tenantID)
		wantTopics := []string{sink.TopicMetrics, sink.TopicLogs, sink.TopicEvents, sink.TopicEvents}

		liteCap := &captureBatchInserter{}
		liteSink := sink.NewLiteSink(writer.NewBatchWriter(liteCap), nil)
		defer liteSink.Close()

		kafkaCap := &captureBatchInserter{}
		kafkaWriter := writer.NewBatchWriter(kafkaCap)
		kafkaSink := &sink.KafkaSink{}

		for i, env := range fixtures {
			// Validate canonical metadata upstream (same gate for both sinks).
			liteMeta, err := ingest.NormalizeAndValidateEnvelope(env, tenantID, env.GetHostId(), "batch-parity", true)
			if err != nil {
				t.Fatalf("fixture %d NormalizeAndValidateEnvelope (lite): %v", i, err)
			}

			// Path 1: LiteSink direct write.
			if err := liteSink.Publish(ctx, env); err != nil {
				t.Fatalf("fixture %d LiteSink.Publish: %v", i, err)
			}

			// Path 2: KafkaSink routing + proto round-trip + BatchWriter.
			topic, err := kafkaSink.TopicForEnvelope(env)
			if err != nil {
				t.Fatalf("fixture %d KafkaSink.TopicForEnvelope: %v", i, err)
			}
			if topic != wantTopics[i] {
				t.Fatalf("fixture %d topic = %q, want %q", i, topic, wantTopics[i])
			}
			wire, err := proto.Marshal(env)
			if err != nil {
				t.Fatalf("fixture %d proto.Marshal: %v", i, err)
			}
			var decoded ingestv1.Envelope
			if err := proto.Unmarshal(wire, &decoded); err != nil {
				t.Fatalf("fixture %d proto.Unmarshal: %v", i, err)
			}

			kafkaMeta, err := ingest.NormalizeAndValidateEnvelope(&decoded, tenantID, decoded.GetHostId(), "batch-parity", true)
			if err != nil {
				t.Fatalf("fixture %d NormalizeAndValidateEnvelope (kafka round-trip): %v", i, err)
			}
			if !reflect.DeepEqual(liteMeta, kafkaMeta) {
				t.Fatalf("fixture %d CanonicalMeta mismatch:\n  lite:  %+v\n  kafka: %+v", i, liteMeta, kafkaMeta)
			}

			if _, err := kafkaWriter.WriteEnvelopes(ctx, []*ingestv1.Envelope{&decoded}); err != nil {
				t.Fatalf("fixture %d kafkaWriter.WriteEnvelopes: %v", i, err)
			}
		}

		if len(liteCap.series) != 2 || len(liteCap.samples) != 2 || len(liteCap.logs) != 1 || len(liteCap.events) != 2 {
			t.Fatalf("unexpected LiteSink row counts: series=%d samples=%d logs=%d events=%d",
				len(liteCap.series), len(liteCap.samples), len(liteCap.logs), len(liteCap.events))
		}
		for i, r := range liteCap.series {
			if r.UpdatedAt.IsZero() {
				t.Fatalf("lite series[%d].UpdatedAt is zero", i)
			}
		}
		for i, r := range kafkaCap.series {
			if r.UpdatedAt.IsZero() {
				t.Fatalf("kafka series[%d].UpdatedAt is zero", i)
			}
		}

		if !reflect.DeepEqual(normalizeSeriesForDiff(liteCap.series), normalizeSeriesForDiff(kafkaCap.series)) {
			t.Fatalf("SeriesRow mismatch:\n  lite:  %+v\n  kafka: %+v", liteCap.series, kafkaCap.series)
		}
		if !reflect.DeepEqual(liteCap.samples, kafkaCap.samples) {
			t.Fatalf("SampleRow mismatch:\n  lite:  %+v\n  kafka: %+v", liteCap.samples, kafkaCap.samples)
		}
		if !reflect.DeepEqual(liteCap.logs, kafkaCap.logs) {
			t.Fatalf("LogRow mismatch:\n  lite:  %+v\n  kafka: %+v", liteCap.logs, kafkaCap.logs)
		}
		if !reflect.DeepEqual(liteCap.events, kafkaCap.events) {
			t.Fatalf("EventRow mismatch:\n  lite:  %+v\n  kafka: %+v", liteCap.events, kafkaCap.events)
		}
	})

	t.Run("duplicate idempotency_key behaves identically in both sinks", func(t *testing.T) {
		dup := canonicalParityFixtures(tenantID)[0]

		liteCap := &captureBatchInserter{}
		liteSink := sink.NewLiteSink(writer.NewBatchWriter(liteCap), nil)
		defer liteSink.Close()

		kafkaCap := &captureBatchInserter{}
		kafkaWriter := writer.NewBatchWriter(kafkaCap)

		for attempt := 0; attempt < 2; attempt++ {
			if err := liteSink.Publish(ctx, dup); err != nil {
				t.Fatalf("LiteSink attempt %d failed: %v", attempt, err)
			}
			wire, err := proto.Marshal(dup)
			if err != nil {
				t.Fatalf("proto.Marshal attempt %d failed: %v", attempt, err)
			}
			var decoded ingestv1.Envelope
			if err := proto.Unmarshal(wire, &decoded); err != nil {
				t.Fatalf("proto.Unmarshal attempt %d failed: %v", attempt, err)
			}
			if _, err := kafkaWriter.WriteEnvelopes(ctx, []*ingestv1.Envelope{&decoded}); err != nil {
				t.Fatalf("kafkaWriter attempt %d failed: %v", attempt, err)
			}
		}

		// Both modes currently deduplicate metrics_series metadata via BatchWriter.seenSeries
		// (2 unique series across 2 deliveries) and emit all sample rows (4 total) without
		// sink-level idempotency_key dropping.
		if len(liteCap.series) != 2 || len(kafkaCap.series) != 2 {
			t.Fatalf("series dedup mismatch: lite=%d kafka=%d, want 2 each", len(liteCap.series), len(kafkaCap.series))
		}
		if len(liteCap.samples) != 4 || len(kafkaCap.samples) != 4 {
			t.Fatalf("sample count mismatch on duplicate delivery: lite=%d kafka=%d, want 4 each", len(liteCap.samples), len(kafkaCap.samples))
		}
		if !reflect.DeepEqual(normalizeSeriesForDiff(liteCap.series), normalizeSeriesForDiff(kafkaCap.series)) {
			t.Fatalf("duplicate SeriesRow mismatch:\n  lite:  %+v\n  kafka: %+v", liteCap.series, kafkaCap.series)
		}
		if !reflect.DeepEqual(liteCap.samples, kafkaCap.samples) {
			t.Fatalf("duplicate SampleRow mismatch:\n  lite:  %+v\n  kafka: %+v", liteCap.samples, kafkaCap.samples)
		}
	})

	t.Run("nil envelope and unsupported payload return matching errors", func(t *testing.T) {
		liteSink := sink.NewLiteSink(writer.NewBatchWriter(&captureBatchInserter{}), nil)
		defer liteSink.Close()
		kafkaSink := &sink.KafkaSink{}

		liteNilErr := liteSink.Publish(ctx, nil)
		kafkaNilErr := kafkaSink.Publish(ctx, nil)
		if liteNilErr == nil || kafkaNilErr == nil {
			t.Fatalf("expected non-nil errors for nil envelope: lite=%v kafka=%v", liteNilErr, kafkaNilErr)
		}
		if liteNilErr.Error() != kafkaNilErr.Error() {
			t.Fatalf("nil envelope error mismatch: lite=%q kafka=%q", liteNilErr.Error(), kafkaNilErr.Error())
		}

		emptyPayload := &ingestv1.Envelope{TenantId: tenantID, HostId: "parity-host-01"}
		litePayloadErr := liteSink.Publish(ctx, emptyPayload)
		_, kafkaPayloadErr := kafkaSink.TopicForEnvelope(emptyPayload)
		if litePayloadErr == nil || kafkaPayloadErr == nil {
			t.Fatalf("expected non-nil errors for unsupported payload: lite=%v kafka=%v", litePayloadErr, kafkaPayloadErr)
		}
		if litePayloadErr.Error() != kafkaPayloadErr.Error() {
			t.Fatalf("unsupported payload error mismatch: lite=%q kafka=%q", litePayloadErr.Error(), kafkaPayloadErr.Error())
		}
	})

	t.Run("tenant mismatch is rejected before either sink", func(t *testing.T) {
		env := canonicalParityFixtures(otherTenantID)[0]
		for _, strict := range []bool{false, true} {
			_, err := ingest.NormalizeAndValidateEnvelope(env, tenantID, env.GetHostId(), "batch-mismatch", strict)
			if err == nil {
				t.Fatalf("expected TENANT_MISMATCH error (strict=%v), got nil", strict)
			}
			if status.Code(err) != codes.PermissionDenied {
				t.Fatalf("strict=%v code = %v, want PermissionDenied", strict, status.Code(err))
			}
			if !strings.Contains(err.Error(), "TENANT_MISMATCH") {
				t.Fatalf("strict=%v error %q missing TENANT_MISMATCH", strict, err.Error())
			}
		}
	})
}
