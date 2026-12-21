package sink

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	ingestv1 "github.com/abhimanyu840/Zenvora/proto/gen/go/zenvora/ingest/v1"
	"github.com/abhimanyu840/Zenvora/storage/writer"
	"google.golang.org/protobuf/proto"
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

func testMetricEnvelope(tenantID, hostID, metric string, val float64) *ingestv1.Envelope {
	return &ingestv1.Envelope{
		TenantId: tenantID,
		HostId:   hostID,
		Payload: &ingestv1.Envelope_Metrics{
			Metrics: &ingestv1.MetricBatch{
				Samples: []*ingestv1.MetricSample{
					{MetricName: metric, Value: val},
				},
			},
		},
	}
}

type flakyInserter struct {
	mu          sync.Mutex
	fail        bool
	failErr     error
	samples     []writer.SampleRow
	series      []writer.SeriesRow
	insertCalls int
}

func (f *flakyInserter) setFail(fail bool) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.fail = fail
}

func (f *flakyInserter) InsertSeries(_ context.Context, rows []writer.SeriesRow) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.insertCalls++
	if f.fail {
		if f.failErr != nil {
			return f.failErr
		}
		return errors.New("clickhouse unavailable")
	}
	f.series = append(f.series, rows...)
	return nil
}

func (f *flakyInserter) InsertSamples(_ context.Context, rows []writer.SampleRow) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.insertCalls++
	if f.fail {
		if f.failErr != nil {
			return f.failErr
		}
		return errors.New("clickhouse unavailable")
	}
	f.samples = append(f.samples, rows...)
	return nil
}

func (f *flakyInserter) InsertLogs(_ context.Context, _ []writer.LogRow) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.fail {
		return errors.New("clickhouse unavailable")
	}
	return nil
}

func (f *flakyInserter) InsertEvents(_ context.Context, _ []writer.EventRow) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.fail {
		return errors.New("clickhouse unavailable")
	}
	return nil
}

func (f *flakyInserter) sampleCount() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.samples)
}

func (f *flakyInserter) sampleValues() []float64 {
	f.mu.Lock()
	defer f.mu.Unlock()
	out := make([]float64, len(f.samples))
	for i, s := range f.samples {
		out[i] = s.Value
	}
	return out
}

func TestEnvelopeSpool_FIFOEvictionAndMaxItemBytes(t *testing.T) {
	dir := t.TempDir()
	const tid = "00000000-0000-0000-0000-000000000001"

	e1 := testMetricEnvelope(tid, "host-1", "cpu.util", 1)
	b1, err := proto.Marshal(e1)
	if err != nil {
		t.Fatalf("marshal e1: %v", err)
	}
	itemSize := int64(len(b1))

	// Allow at most 2 records of this size.
	sp, err := OpenEnvelopeSpool(SpoolConfig{
		Dir:          dir,
		MaxBytes:     itemSize * 2,
		MaxItemBytes: itemSize + 16,
	})
	if err != nil {
		t.Fatalf("OpenEnvelopeSpool: %v", err)
	}
	defer sp.Close()

	// Oversized envelope must be rejected before eviction.
	oversized := testMetricEnvelope(tid, "host-1", strings.Repeat("x", int(itemSize)+64), 99)
	if err := sp.Enqueue(oversized); !errors.Is(err, ErrSpoolItemTooLarge) {
		t.Fatalf("expected ErrSpoolItemTooLarge, got %v", err)
	}

	e2 := testMetricEnvelope(tid, "host-1", "cpu.util", 2)
	e3 := testMetricEnvelope(tid, "host-1", "cpu.util", 3)
	for _, e := range []*ingestv1.Envelope{e1, e2, e3} {
		if err := sp.Enqueue(e); err != nil {
			t.Fatalf("Enqueue failed: %v", err)
		}
	}

	st := sp.Stats()
	if st.Depth != 2 {
		t.Fatalf("Depth = %d, want 2", st.Depth)
	}
	if st.EvictedCount != 1 {
		t.Fatalf("EvictedCount = %d, want 1", st.EvictedCount)
	}
	if st.EnqueuedCount != 3 {
		t.Fatalf("EnqueuedCount = %d, want 3", st.EnqueuedCount)
	}
	if st.TotalBytes > itemSize*2 {
		t.Fatalf("TotalBytes = %d exceeds cap %d", st.TotalBytes, itemSize*2)
	}

	// Verify FIFO order: e1 evicted, e2 then e3 remain.
	items, err := sp.PeekBatch(10)
	if err != nil {
		t.Fatalf("PeekBatch failed: %v", err)
	}
	if len(items) != 2 {
		t.Fatalf("PeekBatch len = %d, want 2", len(items))
	}
	if got := items[0].Envelope.GetMetrics().GetSamples()[0].GetValue(); got != 2 {
		t.Fatalf("first item value = %v, want 2", got)
	}
	if got := items[1].Envelope.GetMetrics().GetSamples()[0].GetValue(); got != 3 {
		t.Fatalf("second item value = %v, want 3", got)
	}

	// Verify no leftover .tmp- files.
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatalf("ReadDir: %v", err)
	}
	for _, entry := range entries {
		if strings.HasPrefix(entry.Name(), spoolTempPrefix) {
			t.Fatalf("unexpected leftover temp file: %s", entry.Name())
		}
	}

	if err := sp.AckBatch([]string{items[0].ID, items[1].ID}); err != nil {
		t.Fatalf("AckBatch failed: %v", err)
	}
	st = sp.Stats()
	if st.Depth != 0 || st.ReplayedCount != 2 || st.TotalBytes != 0 {
		t.Fatalf("unexpected stats after AckBatch: %+v", st)
	}
}

func TestEnvelopeSpool_RecoveryAndCorruptSegment(t *testing.T) {
	dir := t.TempDir()
	// Leave a stale .tmp- file and a corrupt .rec file alongside a valid one.
	if err := os.WriteFile(filepath.Join(dir, ".tmp-stale"), []byte("partial"), 0o600); err != nil {
		t.Fatalf("write stale temp: %v", err)
	}
	if err := os.WriteFile(filepath.Join(dir, "00000001.rec"), []byte("not-a-protobuf"), 0o600); err != nil {
		t.Fatalf("write corrupt segment: %v", err)
	}

	sp, err := OpenEnvelopeSpool(SpoolConfig{Dir: dir})
	if err != nil {
		t.Fatalf("OpenEnvelopeSpool: %v", err)
	}
	defer sp.Close()

	if _, err := os.Stat(filepath.Join(dir, ".tmp-stale")); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("expected stale .tmp- file to be removed on open")
	}

	const tid = "00000000-0000-0000-0000-000000000001"
	if err := sp.Enqueue(testMetricEnvelope(tid, "host-1", "mem.used", 42)); err != nil {
		t.Fatalf("Enqueue: %v", err)
	}

	items, err := sp.PeekBatch(10)
	if err != nil {
		t.Fatalf("PeekBatch: %v", err)
	}
	if len(items) != 1 {
		t.Fatalf("expected 1 valid item after skipping corrupt segment, got %d", len(items))
	}
	if got := items[0].Envelope.GetMetrics().GetSamples()[0].GetValue(); got != 42 {
		t.Fatalf("got value %v, want 42", got)
	}
}

func TestLiteSink_OutageSpoolAndReplay(t *testing.T) {
	dir := t.TempDir()
	ins := &flakyInserter{fail: true}
	bw := writer.NewBatchWriter(ins)

	ls, err := NewLiteSinkWithConfig(Config{
		BatchWriter:       bw,
		SpoolDir:          dir,
		SpoolMaxBytes:     1 << 20,
		SpoolMaxItemBytes: 64 << 10,
		ReplayBatchSize:   2,
		ReplayInterval:    25 * time.Millisecond,
	}, nil)
	if err != nil {
		t.Fatalf("NewLiteSinkWithConfig: %v", err)
	}
	ls.backoffMin = 20 * time.Millisecond
	ls.backoffMax = 50 * time.Millisecond
	defer ls.Close()

	const tid = "00000000-0000-0000-0000-000000000001"
	const total = 5
	for i := 1; i <= total; i++ {
		if err := ls.Publish(context.Background(), testMetricEnvelope(tid, "host-1", "system.cpu", float64(i))); err != nil {
			t.Fatalf("Publish(%d) during outage failed: %v", i, err)
		}
	}

	st := ls.SpoolStats()
	if st.Depth != total {
		t.Fatalf("spool Depth during outage = %d, want %d", st.Depth, total)
	}
	if ins.sampleCount() != 0 {
		t.Fatalf("expected 0 samples persisted during outage, got %d", ins.sampleCount())
	}

	// Recover ClickHouse; background replay loop should drain all 5 records in FIFO order.
	ins.setFail(false)

	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		if ls.SpoolStats().Depth == 0 && ins.sampleCount() == total {
			break
		}
		time.Sleep(15 * time.Millisecond)
	}

	st = ls.SpoolStats()
	if st.Depth != 0 {
		t.Fatalf("spool Depth after recovery = %d, want 0", st.Depth)
	}
	if st.ReplayedCount != total {
		t.Fatalf("ReplayedCount = %d, want %d", st.ReplayedCount, total)
	}
	vals := ins.sampleValues()
	if len(vals) != total {
		t.Fatalf("persisted sample count = %d, want %d (vals=%v)", len(vals), total, vals)
	}
	for i, v := range vals {
		if v != float64(i+1) {
			t.Fatalf("FIFO mismatch at index %d: got %v, want %v (vals=%v)", i, v, float64(i+1), vals)
		}
	}
}

func TestLiteSink_CleanCloseAndRestartRecovery(t *testing.T) {
	dir := t.TempDir()
	ins := &flakyInserter{fail: true}
	bw := writer.NewBatchWriter(ins)

	ls1, err := NewLiteSinkWithConfig(Config{
		BatchWriter:    bw,
		SpoolDir:       dir,
		ReplayInterval: 50 * time.Millisecond,
	}, nil)
	if err != nil {
		t.Fatalf("NewLiteSinkWithConfig(1): %v", err)
	}

	const tid = "00000000-0000-0000-0000-000000000001"
	if err := ls1.Publish(context.Background(), testMetricEnvelope(tid, "host-1", "disk.io", 10)); err != nil {
		t.Fatalf("Publish 1: %v", err)
	}
	if err := ls1.Publish(context.Background(), testMetricEnvelope(tid, "host-1", "disk.io", 20)); err != nil {
		t.Fatalf("Publish 2: %v", err)
	}

	// Close while ClickHouse is still down; double Close must be safe.
	if err := ls1.Close(); err != nil {
		t.Fatalf("ls1.Close: %v", err)
	}
	if err := ls1.Close(); err != nil {
		t.Fatalf("ls1 second Close: %v", err)
	}
	if err := ls1.Publish(context.Background(), testMetricEnvelope(tid, "host-1", "disk.io", 30)); !errors.Is(err, ErrSpoolClosed) {
		t.Fatalf("expected ErrSpoolClosed after Close, got %v", err)
	}

	// Reopen a new LiteSink on the same SpoolDir after ClickHouse recovers.
	ins.setFail(false)
	ls2, err := NewLiteSinkWithConfig(Config{
		BatchWriter:    writer.NewBatchWriter(ins),
		SpoolDir:       dir,
		ReplayInterval: 25 * time.Millisecond,
	}, nil)
	if err != nil {
		t.Fatalf("NewLiteSinkWithConfig(2): %v", err)
	}
	defer ls2.Close()

	if err := ls2.Flush(context.Background()); err != nil {
		t.Fatalf("ls2.Flush: %v", err)
	}
	if ls2.SpoolStats().Depth != 0 {
		t.Fatalf("expected empty spool after restart flush, got %+v", ls2.SpoolStats())
	}
	if ins.sampleCount() != 2 {
		t.Fatalf("expected 2 recovered samples, got %d", ins.sampleCount())
	}
}
