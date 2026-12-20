package sink

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"strings"
	"time"

	ingestv1 "github.com/abhimanyu840/Zenvora/proto/gen/go/zenvora/ingest/v1"
	"github.com/abhimanyu840/Zenvora/storage/writer"
	"github.com/twmb/franz-go/pkg/kgo"
	"google.golang.org/protobuf/proto"
)

const (
	TopicMetrics = "zenvora.metrics.v1"
	TopicLogs    = "zenvora.logs.v1"
	TopicEvents  = "zenvora.events.v1"
	TopicTraces  = "zenvora.traces.v1"
)

// Sink abstracts telemetry publication for standard (Kafka) and lite (direct) modes.
type Sink interface {
	Publish(ctx context.Context, env *ingestv1.Envelope) error
	Close() error
}

// TracesSink is an optional interface implemented by sinks that accept OTLP spans.
type TracesSink interface {
	PublishSpans(ctx context.Context, spans []writer.SpanRecord) error
}

// Config configures which Sink implementation NewSink builds.
type Config struct {
	QueueBackend  string
	KafkaBrokers  []string
	KafkaTopic    string
	ClickHouseDSN string
	BatchWriter   *writer.BatchWriter
	TracesWriter  *writer.TracesWriter
}

// NewSink selects KafkaSink when QueueBackend is "kafka" (or empty) and
// LiteSink when QueueBackend is "none" or "lite" (alias for direct ClickHouse writes).
func NewSink(ctx context.Context, cfg Config) (Sink, error) {
	backend := strings.ToLower(strings.TrimSpace(cfg.QueueBackend))
	if backend == "" {
		backend = "kafka"
	}

	switch backend {
	case "kafka":
		if len(cfg.KafkaBrokers) == 0 {
			cfg.KafkaBrokers = []string{"127.0.0.1:9092"}
		}
		topic := strings.TrimSpace(cfg.KafkaTopic)
		if topic == "" {
			topic = "zenvora.metrics.v1"
		}
		client, err := kgo.NewClient(
			kgo.SeedBrokers(cfg.KafkaBrokers...),
			kgo.AllowAutoTopicCreation(),
		)
		if err != nil {
			return nil, fmt.Errorf("create Kafka producer: %w", err)
		}
		return &KafkaSink{
			client: client,
			topic:  topic,
		}, nil

	case "none", "lite":
		if cfg.BatchWriter != nil {
			return NewLiteSinkWithTraces(cfg.BatchWriter, cfg.TracesWriter, nil), nil
		}
		conn, err := writer.OpenClickHouse(ctx, cfg.ClickHouseDSN)
		if err != nil {
			return nil, err
		}
		bw := writer.NewBatchWriter(writer.NewClickHouseInserter(conn))
		tw := writer.NewTracesWriter(writer.NewClickHouseTraceInserter(conn))
		return NewLiteSinkWithTraces(bw, tw, conn), nil

	default:
		return nil, fmt.Errorf("unsupported QUEUE_BACKEND %q (expected kafka, none, or lite)", cfg.QueueBackend)
	}
}

// KafkaSink publishes serialized Protobuf Envelope bytes to Kafka topics by payload type.
type KafkaSink struct {
	client *kgo.Client
	topic  string
}

// TopicForEnvelope returns the target Kafka topic for an Envelope payload.
func (k *KafkaSink) TopicForEnvelope(env *ingestv1.Envelope) (string, error) {
	if env == nil {
		return "", fmt.Errorf("cannot route nil envelope")
	}
	switch env.Payload.(type) {
	case *ingestv1.Envelope_Metrics:
		if k != nil && k.topic != "" {
			return k.topic, nil
		}
		return TopicMetrics, nil
	case *ingestv1.Envelope_Logs:
		return TopicLogs, nil
	case *ingestv1.Envelope_Events, *ingestv1.Envelope_Heartbeat:
		return TopicEvents, nil
	default:
		return "", fmt.Errorf("unsupported envelope payload type %T", env.Payload)
	}
}

func (k *KafkaSink) Publish(ctx context.Context, env *ingestv1.Envelope) error {
	if env == nil {
		return fmt.Errorf("cannot publish nil envelope")
	}
	topic, err := k.TopicForEnvelope(env)
	if err != nil {
		return err
	}
	payload, err := proto.Marshal(env)
	if err != nil {
		return fmt.Errorf("marshal envelope: %w", err)
	}

	rec := &kgo.Record{
		Topic: topic,
		Key:   []byte(env.GetTenantId() + ":" + env.GetHostId()),
		Value: payload,
	}
	if err := k.client.ProduceSync(ctx, rec).FirstErr(); err != nil {
		return fmt.Errorf("produce to Kafka topic %s: %w", topic, err)
	}
	return nil
}

func (k *KafkaSink) buildSpanRecords(spans []writer.SpanRecord) ([]*kgo.Record, error) {
	recs := make([]*kgo.Record, 0, len(spans))
	for _, sp := range spans {
		payload, err := json.Marshal(sp)
		if err != nil {
			return nil, fmt.Errorf("marshal span: %w", err)
		}
		recs = append(recs, &kgo.Record{
			Topic: TopicTraces,
			Key:   []byte(sp.TenantID + ":" + sp.TraceID),
			Value: payload,
		})
	}
	return recs, nil
}

// PublishSpans encodes each SpanRecord as JSON and produces it to TopicTraces
// keyed by tenant_id:trace_id.
func (k *KafkaSink) PublishSpans(ctx context.Context, spans []writer.SpanRecord) error {
	if len(spans) == 0 {
		return nil
	}
	if k == nil || k.client == nil {
		return fmt.Errorf("kafka sink not initialized")
	}
	recs, err := k.buildSpanRecords(spans)
	if err != nil {
		return err
	}
	if err := k.client.ProduceSync(ctx, recs...).FirstErr(); err != nil {
		return fmt.Errorf("produce to Kafka topic %s: %w", TopicTraces, err)
	}
	return nil
}

func (k *KafkaSink) Close() error {
	if k.client != nil {
		flushCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		err := k.client.Flush(flushCtx)
		k.client.Close()
		return err
	}
	return nil
}

// LiteSink writes Envelopes and optional SpanRecords directly to ClickHouse without Kafka.
type LiteSink struct {
	writer       *writer.BatchWriter
	tracesWriter *writer.TracesWriter
	closer       io.Closer
}

// NewLiteSink constructs a LiteSink wrapping the given BatchWriter.
func NewLiteSink(bw *writer.BatchWriter, closer io.Closer) *LiteSink {
	return &LiteSink{writer: bw, closer: closer}
}

// NewLiteSinkWithTraces constructs a LiteSink wrapping both BatchWriter and TracesWriter.
func NewLiteSinkWithTraces(bw *writer.BatchWriter, tw *writer.TracesWriter, closer io.Closer) *LiteSink {
	return &LiteSink{writer: bw, tracesWriter: tw, closer: closer}
}

func (l *LiteSink) Publish(ctx context.Context, env *ingestv1.Envelope) error {
	if env == nil {
		return fmt.Errorf("cannot publish nil envelope")
	}
	_, err := l.writer.WriteEnvelopes(ctx, []*ingestv1.Envelope{env})
	return err
}

// PublishSpans writes spans directly via TracesWriter.
func (l *LiteSink) PublishSpans(ctx context.Context, spans []writer.SpanRecord) error {
	if len(spans) == 0 {
		return nil
	}
	if l == nil || l.tracesWriter == nil {
		return fmt.Errorf("lite sink traces writer not configured")
	}
	return l.tracesWriter.WriteSpans(ctx, spans)
}

func (l *LiteSink) Close() error {
	if l.closer != nil {
		return l.closer.Close()
	}
	return nil
}
