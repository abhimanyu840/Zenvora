package writer

import (
	"context"
	"errors"
	"fmt"
	"sync"
	"testing"
	"time"

	ingestv1 "github.com/abhimanyu840/Zenvora/proto/gen/go/zenvora/ingest/v1"
	"github.com/google/uuid"
	"google.golang.org/protobuf/types/known/timestamppb"
)

func makeIdempMetricEnv(tenantID, hostID, sourceID, sourceInstID, idempKey string, ts time.Time, vals ...float64) *ingestv1.Envelope {
	samples := make([]*ingestv1.MetricSample, 0, len(vals))
	for i, v := range vals {
		samples = append(samples, &ingestv1.MetricSample{
			MetricName: "system.cpu.utilization",
			Unit:       "1",
			Kind:       ingestv1.MetricKind_METRIC_KIND_GAUGE,
			Labels:     map[string]string{"core": fmt.Sprintf("%d", i)},
			Timestamp:  timestamppb.New(ts),
			Value:      v,
		})
	}
	return &ingestv1.Envelope{
		TenantId:         tenantID,
		HostId:           hostID,
		SourceId:         sourceID,
		SourceInstanceId: sourceInstID,
		IdempotencyKey:   idempKey,
		SchemaVersion:    1,
		SentAt:           timestamppb.New(ts),
		Payload: &ingestv1.Envelope_Metrics{
			Metrics: &ingestv1.MetricBatch{Samples: samples},
		},
	}
}

func TestBatchWriterIdempotencyDedup_ReplayTenantSourceAndDistinctSamples(t *testing.T) {
	mock := &mockInserter{}
	bw := NewBatchWriter(mock)
	ts := time.Date(2026, 12, 21, 10, 0, 0, 0, time.UTC)

	tA := "00000000-0000-0000-0000-000000000001"
	tB := "00000000-0000-0000-0000-000000000002"

	envA1 := makeIdempMetricEnv(tA, "host-1", "src-1", "inst-1", "key-1", ts, 0.1, 0.2)
	// First submission writes both distinct samples.
	n, err := bw.WriteEnvelopes(context.Background(), []*ingestv1.Envelope{envA1})
	if err != nil || n != 2 {
		t.Fatalf("first write: n=%d err=%v, want 2 nil", n, err)
	}
	// Exact replay drops duplicate samples.
	n, err = bw.WriteEnvelopes(context.Background(), []*ingestv1.Envelope{envA1})
	if err != nil || n != 0 {
		t.Fatalf("replay write: n=%d err=%v, want 0 nil", n, err)
	}
	// Duplicate inside a single batch is emitted only once.
	envA2 := makeIdempMetricEnv(tA, "host-1", "src-1", "inst-1", "key-2", ts, 0.3)
	n, err = bw.WriteEnvelopes(context.Background(), []*ingestv1.Envelope{envA2, envA2})
	if err != nil || n != 1 {
		t.Fatalf("in-batch dup write: n=%d err=%v, want 1 nil", n, err)
	}
	// Same key under different tenant is accepted.
	envB1 := makeIdempMetricEnv(tB, "host-1", "src-1", "inst-1", "key-1", ts, 0.4)
	n, err = bw.WriteEnvelopes(context.Background(), []*ingestv1.Envelope{envB1})
	if err != nil || n != 1 {
		t.Fatalf("other tenant same key: n=%d err=%v, want 1 nil", n, err)
	}
	// Same key under different source instance is accepted.
	envA1OtherSrc := makeIdempMetricEnv(tA, "host-1", "src-1", "inst-2", "key-1", ts, 0.5)
	n, err = bw.WriteEnvelopes(context.Background(), []*ingestv1.Envelope{envA1OtherSrc})
	if err != nil || n != 1 {
		t.Fatalf("other source same key: n=%d err=%v, want 1 nil", n, err)
	}
	if len(mock.samples) != 5 {
		t.Fatalf("total persisted samples = %d, want 5", len(mock.samples))
	}
}

type blockingMockInserter struct {
	mu          sync.Mutex
	samples     []SampleRow
	failFirst   bool
	sampleCalls int
	entered     chan struct{}
	release     chan struct{}
}

func (b *blockingMockInserter) InsertSeries(context.Context, []SeriesRow) error { return nil }
func (b *blockingMockInserter) InsertLogs(context.Context, []LogRow) error       { return nil }
func (b *blockingMockInserter) InsertEvents(context.Context, []EventRow) error   { return nil }
func (b *blockingMockInserter) InsertSamples(_ context.Context, rows []SampleRow) error {
	b.mu.Lock()
	b.sampleCalls++
	call := b.sampleCalls
	if call == 1 && b.entered != nil {
		close(b.entered)
	}
	fail := b.failFirst && call == 1
	b.mu.Unlock()

	if call == 1 && b.release != nil {
		<-b.release
	}
	if fail {
		return errors.New("transient sample write failure")
	}
	b.mu.Lock()
	b.samples = append(b.samples, rows...)
	b.mu.Unlock()
	return nil
}

func TestBatchWriterIdempotencyDedup_PartialFailureAndConcurrency(t *testing.T) {
	ts := time.Date(2026, 12, 21, 10, 0, 0, 0, time.UTC)
	env := makeIdempMetricEnv("00000000-0000-0000-0000-000000000001", "host-1", "src-1", "inst-1", "key-retry", ts, 0.77)

	// 1. Failed insert must not poison seenIdemp; retry succeeds once.
	failMock := &blockingMockInserter{failFirst: true}
	bwRetry := NewBatchWriter(failMock)
	if _, err := bwRetry.WriteEnvelopes(context.Background(), []*ingestv1.Envelope{env}); err == nil {
		t.Fatal("expected error on failed first insert")
	}
	n, err := bwRetry.WriteEnvelopes(context.Background(), []*ingestv1.Envelope{env})
	if err != nil || n != 1 {
		t.Fatalf("retry after failure: n=%d err=%v, want 1 nil", n, err)
	}
	if n, err = bwRetry.WriteEnvelopes(context.Background(), []*ingestv1.Envelope{env}); err != nil || n != 0 {
		t.Fatalf("replay after successful retry: n=%d err=%v, want 0 nil", n, err)
	}

	// 2. Concurrent identical submissions emit samples exactly once.
	concMock := &blockingMockInserter{
		entered: make(chan struct{}),
		release: make(chan struct{}),
	}
	bwConc := NewBatchWriter(concMock)
	var wg sync.WaitGroup
	results := make([]int, 2)
	errs := make([]error, 2)
	wg.Add(2)
	go func() {
		defer wg.Done()
		results[0], errs[0] = bwConc.WriteEnvelopes(context.Background(), []*ingestv1.Envelope{env})
	}()
	<-concMock.entered
	go func() {
		defer wg.Done()
		results[1], errs[1] = bwConc.WriteEnvelopes(context.Background(), []*ingestv1.Envelope{env})
	}()
	time.Sleep(25 * time.Millisecond)
	close(concMock.release)
	wg.Wait()

	if errs[0] != nil || errs[1] != nil {
		t.Fatalf("concurrent errors: %v, %v", errs[0], errs[1])
	}
	if results[0]+results[1] != 1 {
		t.Fatalf("concurrent emitted counts = %v, sum want 1", results)
	}
	if len(concMock.samples) != 1 {
		t.Fatalf("concurrent persisted samples = %d, want 1", len(concMock.samples))
	}
}

func TestBoundedKeySet_EvictsOldestFIFO(t *testing.T) {
	bs := newBoundedKeySet(2)
	tid := uuid.MustParse("00000000-0000-0000-0000-000000000001")
	k1 := idempKey{tenantID: tid, key: "1", payloadType: "metrics"}
	k2 := idempKey{tenantID: tid, key: "2", payloadType: "metrics"}
	k3 := idempKey{tenantID: tid, key: "3", payloadType: "metrics"}
	bs.add(k1)
	bs.add(k2)
	bs.add(k3)
	if bs.contains(k1) {
		t.Fatal("expected oldest key k1 to be evicted")
	}
	if !bs.contains(k2) || !bs.contains(k3) {
		t.Fatal("expected k2 and k3 to remain in bounded set")
	}
}

func BenchmarkBatchWriterSeenSeriesCardinality(b *testing.B) {
	for _, nSeries := range []int{100_000, 500_000, 1_000_000} {
		b.Run(fmt.Sprintf("series_%d", nSeries), func(b *testing.B) {
			tid := uuid.MustParse("00000000-0000-0000-0000-000000000001")
			ids := make([]uuid.UUID, nSeries)
			for i := 0; i < nSeries; i++ {
				ids[i] = ComputeSeriesID(tid.String(), fmt.Sprintf("host-%d", i%1000), "cpu.util", map[string]string{"i": fmt.Sprintf("%d", i)})
			}
			b.ResetTimer()
			b.ReportAllocs()
			for iter := 0; iter < b.N; iter++ {
				bw := NewBatchWriter(&mockInserter{})
				batch := make([]SeriesRow, 0, 256)
				for i := 0; i < nSeries; i++ {
					if bw.isSeriesSeen(ids[i]) {
						continue
					}
					batch = append(batch, SeriesRow{SeriesID: ids[i]})
					if len(batch) == 256 {
						bw.markSeriesSeen(batch)
						batch = batch[:0]
					}
				}
				if len(batch) > 0 {
					bw.markSeriesSeen(batch)
				}
			}
		})
	}
}
