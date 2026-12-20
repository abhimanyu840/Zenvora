package sink

import (
	"context"
	"strings"
	"testing"

	ingestv1 "github.com/abhimanyu840/Zenvora/proto/gen/go/zenvora/ingest/v1"
	"github.com/abhimanyu840/Zenvora/storage/writer"
)

type noopInserter struct{}

func (noopInserter) InsertSeries(context.Context, []writer.SeriesRow) error  { return nil }
func (noopInserter) InsertSamples(context.Context, []writer.SampleRow) error { return nil }
func (noopInserter) InsertLogs(context.Context, []writer.LogRow) error       { return nil }
func (noopInserter) InsertEvents(context.Context, []writer.EventRow) error   { return nil }

func TestNewSinkSelectsBackend(t *testing.T) {
	t.Run("kafka backend", func(t *testing.T) {
		s, err := NewSink(context.Background(), Config{
			QueueBackend: "kafka",
			KafkaBrokers: []string{"127.0.0.1:9092"},
			KafkaTopic:   "zenvora.metrics.v1",
		})
		if err != nil {
			t.Fatalf("NewSink(kafka) failed: %v", err)
		}
		defer s.Close()

		if _, ok := s.(*KafkaSink); !ok {
			t.Fatalf("expected *KafkaSink, got %T", s)
		}
	})

	t.Run("empty backend defaults to KafkaSink", func(t *testing.T) {
		s, err := NewSink(context.Background(), Config{
			QueueBackend: "",
			KafkaBrokers: []string{"127.0.0.1:9092"},
			KafkaTopic:   "zenvora.metrics.v1",
		})
		if err != nil {
			t.Fatalf("NewSink(empty) failed: %v", err)
		}
		defer s.Close()

		if _, ok := s.(*KafkaSink); !ok {
			t.Fatalf("expected *KafkaSink, got %T", s)
		}
	})

	t.Run("lite backend selects LiteSink", func(t *testing.T) {
		bw := writer.NewBatchWriter(noopInserter{})
		s, err := NewSink(context.Background(), Config{
			QueueBackend: " Lite ",
			BatchWriter:  bw,
		})
		if err != nil {
			t.Fatalf("NewSink(lite) failed: %v", err)
		}
		defer s.Close()

		if _, ok := s.(*LiteSink); !ok {
			t.Fatalf("expected *LiteSink, got %T", s)
		}
	})

	t.Run("none backend selects LiteSink", func(t *testing.T) {
		bw := writer.NewBatchWriter(noopInserter{})
		s, err := NewSink(context.Background(), Config{
			QueueBackend: "none",
			BatchWriter:  bw,
		})
		if err != nil {
			t.Fatalf("NewSink(none) failed: %v", err)
		}
		defer s.Close()

		if _, ok := s.(*LiteSink); !ok {
			t.Fatalf("expected *LiteSink, got %T", s)
		}
	})

	t.Run("unknown backend returns error", func(t *testing.T) {
		_, err := NewSink(context.Background(), Config{QueueBackend: "rabbitmq"})
		if err == nil {
			t.Fatal("expected error for unknown queue backend, got nil")
		}
		for _, want := range []string{"kafka", "none", "lite"} {
			if !strings.Contains(err.Error(), want) {
				t.Fatalf("expected error %q to mention %q", err.Error(), want)
			}
		}
	})
}

func TestLiteSinkPublish(t *testing.T) {
	bw := writer.NewBatchWriter(noopInserter{})
	ls := NewLiteSink(bw, nil)

	err := ls.Publish(context.Background(), &ingestv1.Envelope{
		TenantId: "00000000-0000-0000-0000-000000000001",
		HostId:   "dev-host-01",
		Payload: &ingestv1.Envelope_Metrics{
			Metrics: &ingestv1.MetricBatch{
				Samples: []*ingestv1.MetricSample{
					{MetricName: "system.cpu.utilization", Value: 0.25},
				},
			},
		},
	})
	if err != nil {
		t.Fatalf("LiteSink.Publish failed: %v", err)
	}
}

func TestKafkaSinkTopicRouting(t *testing.T) {
	ks := &KafkaSink{topic: TopicMetrics}

	cases := []struct {
		name string
		env  *ingestv1.Envelope
		want string
	}{
		{
			name: "metrics",
			env:  &ingestv1.Envelope{Payload: &ingestv1.Envelope_Metrics{Metrics: &ingestv1.MetricBatch{}}},
			want: TopicMetrics,
		},
		{
			name: "logs",
			env:  &ingestv1.Envelope{Payload: &ingestv1.Envelope_Logs{Logs: &ingestv1.LogBatch{}}},
			want: TopicLogs,
		},
		{
			name: "events",
			env:  &ingestv1.Envelope{Payload: &ingestv1.Envelope_Events{Events: &ingestv1.EventBatch{}}},
			want: TopicEvents,
		},
		{
			name: "heartbeat",
			env:  &ingestv1.Envelope{Payload: &ingestv1.Envelope_Heartbeat{Heartbeat: &ingestv1.Heartbeat{}}},
			want: TopicEvents,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got, err := ks.TopicForEnvelope(tc.env)
			if err != nil {
				t.Fatalf("TopicForEnvelope(%s) error: %v", tc.name, err)
			}
			if got != tc.want {
				t.Fatalf("got topic %q, want %q", got, tc.want)
			}
		})
	}
}

type recordingTraceInserter struct {
	batches [][]writer.SpanRecord
}

func (m *recordingTraceInserter) InsertSpans(_ context.Context, rows []writer.SpanRecord) error {
	cp := make([]writer.SpanRecord, len(rows))
	copy(cp, rows)
	m.batches = append(m.batches, cp)
	return nil
}

func TestKafkaSinkAndLiteSink_PublishSpans(t *testing.T) {
	if TopicTraces != "zenvora.traces.v1" {
		t.Fatalf("TopicTraces = %q, want zenvora.traces.v1", TopicTraces)
	}
	sample := []writer.SpanRecord{
		{
			TenantID:    "11111111-1111-1111-1111-111111111111",
			TraceID:     "0123456789abcdef0123456789abcdef",
			SpanID:      "0123456789abcdef",
			ServiceName: "orders",
			SpanName:    "GET /items",
		},
	}

	t.Run("KafkaSink encodes SpanRecord JSON to zenvora.traces.v1 keyed by tenant_id:trace_id", func(t *testing.T) {
		ks := &KafkaSink{topic: TopicMetrics}
		recs, err := ks.buildSpanRecords(sample)
		if err != nil {
			t.Fatalf("buildSpanRecords failed: %v", err)
		}
		if len(recs) != 1 {
			t.Fatalf("expected 1 record, got %d", len(recs))
		}
		if recs[0].Topic != TopicTraces {
			t.Fatalf("topic = %q, want %q", recs[0].Topic, TopicTraces)
		}
		wantKey := sample[0].TenantID + ":" + sample[0].TraceID
		if string(recs[0].Key) != wantKey {
			t.Fatalf("key = %q, want %q", string(recs[0].Key), wantKey)
		}
		if !strings.Contains(string(recs[0].Value), `"service_name":"orders"`) {
			t.Fatalf("unexpected JSON value: %s", string(recs[0].Value))
		}
	})

	t.Run("LiteSink delegates PublishSpans to TracesWriter", func(t *testing.T) {
		bw := writer.NewBatchWriter(noopInserter{})
		ti := &recordingTraceInserter{}
		tw := writer.NewTracesWriter(ti)
		s, err := NewSink(context.Background(), Config{
			QueueBackend: "lite",
			BatchWriter:  bw,
			TracesWriter: tw,
		})
		if err != nil {
			t.Fatalf("NewSink(lite) failed: %v", err)
		}
		defer s.Close()

		ts, ok := s.(TracesSink)
		if !ok {
			t.Fatalf("expected LiteSink to implement TracesSink")
		}
		if err := ts.PublishSpans(context.Background(), sample); err != nil {
			t.Fatalf("LiteSink.PublishSpans failed: %v", err)
		}
		if len(ti.batches) != 1 || len(ti.batches[0]) != 1 {
			t.Fatalf("expected 1 trace batch of 1 span, got %+v", ti.batches)
		}
	})
}
