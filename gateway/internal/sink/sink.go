package sink

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"math/rand"
	"os"
	"strings"
	"sync"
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
	TopicFlows   = "zenvora.flows.v1"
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
	QueueBackend      string
	KafkaBrokers      []string
	KafkaTopic        string
	ClickHouseDSN     string
	BatchWriter       *writer.BatchWriter
	TracesWriter      *writer.TracesWriter
	SpoolDir          string
	SpoolMaxBytes     int64
	SpoolMaxItemBytes int64
	ReplayBatchSize   int
	ReplayInterval    time.Duration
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
			return NewLiteSinkWithConfig(cfg, nil)
		}
		conn, err := writer.OpenClickHouse(ctx, cfg.ClickHouseDSN)
		if err != nil {
			return nil, err
		}
		cfg.BatchWriter = writer.NewBatchWriter(writer.NewClickHouseInserter(conn))
		cfg.TracesWriter = writer.NewTracesWriter(writer.NewClickHouseTraceInserter(conn))
		ls, err := NewLiteSinkWithConfig(cfg, conn)
		if err != nil {
			_ = conn.Close()
			return nil, err
		}
		return ls, nil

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

// PublishFlowBatch produces a serialized FlowBatch JSON payload to topic keyed by tenant_id.
func (k *KafkaSink) PublishFlowBatch(ctx context.Context, topic, tenantID string, payload []byte) error {
	if k == nil || k.client == nil {
		return fmt.Errorf("kafka sink not initialized")
	}
	if strings.TrimSpace(topic) == "" {
		topic = TopicFlows
	}
	rec := &kgo.Record{
		Topic: topic,
		Key:   []byte(tenantID),
		Value: payload,
	}
	if err := k.client.ProduceSync(ctx, rec).FirstErr(); err != nil {
		return fmt.Errorf("produce to Kafka topic %s: %w", topic, err)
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
// When ClickHouse writes fail, Envelopes are durably persisted to a bounded local WAL/spool
// (.rec/.tmp- segments) and replayed in batches with jittered exponential backoff.
type LiteSink struct {
	writer       *writer.BatchWriter
	tracesWriter *writer.TracesWriter
	closer       io.Closer

	spoolCfg       SpoolConfig
	ownsSpoolDir   bool
	replayBatch    int
	replayInterval time.Duration
	backoffMin     time.Duration
	backoffMax     time.Duration

	mu            sync.Mutex
	spool         *EnvelopeSpool
	replayStarted bool
	closed        bool
	cancel        context.CancelFunc
	wg            sync.WaitGroup
	wakeCh        chan struct{}

	flushMu sync.Mutex

	rngMu sync.Mutex
	rng   *rand.Rand
}

// NewLiteSink constructs a LiteSink wrapping the given BatchWriter.
func NewLiteSink(bw *writer.BatchWriter, closer io.Closer) *LiteSink {
	return NewLiteSinkWithTraces(bw, nil, closer)
}

// NewLiteSinkWithTraces constructs a LiteSink wrapping both BatchWriter and TracesWriter.
func NewLiteSinkWithTraces(bw *writer.BatchWriter, tw *writer.TracesWriter, closer io.Closer) *LiteSink {
	ls, err := NewLiteSinkWithConfig(Config{
		BatchWriter:  bw,
		TracesWriter: tw,
	}, closer)
	if err != nil {
		// Fallback without eager spool open; Publish will retry opening an owned temp spool.
		return &LiteSink{
			writer:         bw,
			tracesWriter:   tw,
			closer:         closer,
			spoolCfg:       SpoolConfig{MaxBytes: DefaultSpoolMaxBytes, MaxItemBytes: DefaultSpoolMaxItemBytes},
			replayBatch:    DefaultReplayBatchSize,
			replayInterval: DefaultReplayInterval,
			backoffMin:     DefaultReplayBackoffMin,
			backoffMax:     DefaultReplayBackoffMax,
			wakeCh:         make(chan struct{}, 1),
			rng:            rand.New(rand.NewSource(time.Now().UnixNano())),
		}
	}
	return ls
}

// NewLiteSinkWithConfig constructs a LiteSink with explicit WAL/spool and replay settings.
// If neither cfg.SpoolDir nor ZENVORA_LITE_SPOOL_DIR is set, an ephemeral temp spool is
// created lazily on the first write failure and removed on Close.
func NewLiteSinkWithConfig(cfg Config, closer io.Closer) (*LiteSink, error) {
	maxBytes := cfg.SpoolMaxBytes
	if maxBytes <= 0 {
		maxBytes = DefaultSpoolMaxBytes
	}
	maxItemBytes := cfg.SpoolMaxItemBytes
	if maxItemBytes <= 0 {
		maxItemBytes = DefaultSpoolMaxItemBytes
	}
	replayBatch := cfg.ReplayBatchSize
	if replayBatch <= 0 {
		replayBatch = DefaultReplayBatchSize
	}
	replayInterval := cfg.ReplayInterval
	if replayInterval <= 0 {
		replayInterval = DefaultReplayInterval
	}

	dir := strings.TrimSpace(cfg.SpoolDir)
	if dir == "" {
		dir = strings.TrimSpace(os.Getenv(SpoolDirEnvVar))
	}

	ls := &LiteSink{
		writer:       cfg.BatchWriter,
		tracesWriter: cfg.TracesWriter,
		closer:       closer,
		spoolCfg: SpoolConfig{
			Dir:          dir,
			MaxBytes:     maxBytes,
			MaxItemBytes: maxItemBytes,
		},
		replayBatch:    replayBatch,
		replayInterval: replayInterval,
		backoffMin:     DefaultReplayBackoffMin,
		backoffMax:     DefaultReplayBackoffMax,
		wakeCh:         make(chan struct{}, 1),
		rng:            rand.New(rand.NewSource(time.Now().UnixNano())),
	}

	if dir != "" {
		sp, err := OpenEnvelopeSpool(ls.spoolCfg)
		if err != nil {
			return nil, fmt.Errorf("open lite sink spool: %w", err)
		}
		ls.spool = sp
		if sp.Stats().Depth > 0 {
			ls.ensureReplayLoop()
		}
	}
	return ls, nil
}

func (l *LiteSink) getOrOpenSpool() (*EnvelopeSpool, error) {
	l.mu.Lock()
	defer l.mu.Unlock()

	if l.closed {
		return nil, ErrSpoolClosed
	}
	if l.spool != nil {
		return l.spool, nil
	}

	cfg := l.spoolCfg
	owns := false
	if strings.TrimSpace(cfg.Dir) == "" {
		tmpDir, err := os.MkdirTemp("", "zenvora-lite-spool-*")
		if err != nil {
			return nil, fmt.Errorf("create temp lite sink spool dir: %w", err)
		}
		cfg.Dir = tmpDir
		owns = true
	}

	sp, err := OpenEnvelopeSpool(cfg)
	if err != nil {
		if owns {
			_ = os.RemoveAll(cfg.Dir)
		}
		return nil, err
	}
	l.spool = sp
	l.spoolCfg.Dir = cfg.Dir
	l.ownsSpoolDir = owns
	return sp, nil
}

func (l *LiteSink) getSpool() *EnvelopeSpool {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.spool
}

func (l *LiteSink) ensureReplayLoop() {
	l.mu.Lock()
	defer l.mu.Unlock()

	if l.closed || l.replayStarted || l.writer == nil {
		return
	}
	ctx, cancel := context.WithCancel(context.Background())
	l.cancel = cancel
	l.replayStarted = true
	l.wg.Add(1)
	go l.replayLoop(ctx)
}

func (l *LiteSink) signalReplay() {
	select {
	case l.wakeCh <- struct{}{}:
	default:
	}
}

func (l *LiteSink) nextBackoff(attempt int) time.Duration {
	if attempt < 0 {
		attempt = 0
	}
	base := l.backoffMin
	if base <= 0 {
		base = DefaultReplayBackoffMin
	}
	maxDelay := l.backoffMax
	if maxDelay < base {
		maxDelay = base
	}
	for i := 0; i < attempt; i++ {
		if base >= maxDelay/2 {
			base = maxDelay
			break
		}
		base *= 2
	}
	l.rngMu.Lock()
	jitter := 0.5 + l.rng.Float64()*0.5
	l.rngMu.Unlock()
	delay := time.Duration(float64(base) * jitter)
	if delay < l.backoffMin {
		delay = l.backoffMin
	}
	if delay > maxDelay {
		delay = maxDelay
	}
	return delay
}

func (l *LiteSink) replayLoop(ctx context.Context) {
	defer l.wg.Done()

	attempt := 0
	for {
		sp := l.getSpool()
		var delay time.Duration
		if sp == nil || sp.Stats().Depth == 0 {
			attempt = 0
			delay = l.replayInterval
		} else {
			if err := l.Flush(ctx); err != nil {
				if ctx.Err() != nil {
					return
				}
				delay = l.nextBackoff(attempt)
				if attempt < 30 {
					attempt++
				}
			} else {
				attempt = 0
				delay = l.replayInterval
			}
		}

		timer := time.NewTimer(delay)
		select {
		case <-ctx.Done():
			timer.Stop()
			return
		case <-l.wakeCh:
			timer.Stop()
		case <-timer.C:
		}
	}
}

func (l *LiteSink) Publish(ctx context.Context, env *ingestv1.Envelope) error {
	if env == nil {
		return fmt.Errorf("cannot publish nil envelope")
	}
	l.mu.Lock()
	closed := l.closed
	l.mu.Unlock()
	if closed {
		return ErrSpoolClosed
	}
	switch env.Payload.(type) {
	case *ingestv1.Envelope_Metrics, *ingestv1.Envelope_Logs, *ingestv1.Envelope_Events, *ingestv1.Envelope_Heartbeat:
	default:
		return fmt.Errorf("unsupported envelope payload type %T", env.Payload)
	}

	// Preserve FIFO order if an outage has already queued envelopes on disk.
	if sp := l.getSpool(); sp != nil && sp.Stats().Depth > 0 {
		if err := sp.Enqueue(env); err != nil {
			return fmt.Errorf("spool envelope during active outage: %w", err)
		}
		l.ensureReplayLoop()
		l.signalReplay()
		return nil
	}

	if l.writer == nil {
		return fmt.Errorf("lite sink batch writer not configured")
	}

	_, writeErr := l.writer.WriteEnvelopes(ctx, []*ingestv1.Envelope{env})
	if writeErr == nil {
		return nil
	}

	sp, openErr := l.getOrOpenSpool()
	if openErr != nil {
		return fmt.Errorf("write envelope failed (%w) and spool unavailable (%v)", writeErr, openErr)
	}
	if spoolErr := sp.Enqueue(env); spoolErr != nil {
		return fmt.Errorf("write envelope failed (%w) and spool enqueue failed (%v)", writeErr, spoolErr)
	}
	l.ensureReplayLoop()
	l.signalReplay()
	return nil
}

// Flush drains all currently spooled Envelopes to ClickHouse in bounded batches.
// Segments are acknowledged only after WriteEnvelopes succeeds.
func (l *LiteSink) Flush(ctx context.Context) error {
	l.flushMu.Lock()
	defer l.flushMu.Unlock()

	sp := l.getSpool()
	if sp == nil || l.writer == nil {
		return nil
	}

	batchSize := l.replayBatch
	if batchSize <= 0 {
		batchSize = DefaultReplayBatchSize
	}

	for {
		if err := ctx.Err(); err != nil {
			return err
		}
		items, err := sp.PeekBatch(batchSize)
		if err != nil {
			return err
		}
		if len(items) == 0 {
			return nil
		}

		envs := make([]*ingestv1.Envelope, len(items))
		ids := make([]string, len(items))
		for i, item := range items {
			envs[i] = item.Envelope
			ids[i] = item.ID
		}

		if _, err := l.writer.WriteEnvelopes(ctx, envs); err != nil {
			return err
		}
		if err := sp.AckBatch(ids); err != nil {
			return err
		}
	}
}

// SpoolStats returns a snapshot of the local WAL/spool state and counters.
func (l *LiteSink) SpoolStats() SpoolStats {
	sp := l.getSpool()
	if sp == nil {
		return SpoolStats{}
	}
	return sp.Stats()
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
	l.mu.Lock()
	if l.closed {
		l.mu.Unlock()
		return nil
	}
	l.closed = true
	cancel := l.cancel
	sp := l.spool
	ownsDir := l.ownsSpoolDir
	dir := l.spoolCfg.Dir
	l.mu.Unlock()

	if cancel != nil {
		cancel()
	}
	l.wg.Wait()

	var firstErr error
	if sp != nil {
		if sp.Stats().Depth > 0 && l.writer != nil {
			flushCtx, flushCancel := context.WithTimeout(context.Background(), 500*time.Millisecond)
			_ = l.Flush(flushCtx)
			flushCancel()
		}
		if err := sp.Close(); err != nil && firstErr == nil {
			firstErr = err
		}
	}
	if ownsDir && dir != "" {
		_ = os.RemoveAll(dir)
	}
	if l.closer != nil {
		if err := l.closer.Close(); err != nil && firstErr == nil {
			firstErr = err
		}
	}
	return firstErr
}
