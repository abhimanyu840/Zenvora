package sitebuf

import (
	"bytes"
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestDiskBufferFIFOOrderAndAck(t *testing.T) {
	buf, err := Open(Config{Dir: t.TempDir()})
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer buf.Close()

	items := [][]byte{[]byte("first"), []byte("second"), []byte("third")}
	for _, item := range items {
		if err := buf.Enqueue(item); err != nil {
			t.Fatalf("Enqueue(%q): %v", item, err)
		}
	}

	stats := buf.Stats()
	if stats.Depth != 3 {
		t.Fatalf("expected depth 3, got %d", stats.Depth)
	}
	if stats.TotalBytes != int64(len("first")+len("second")+len("third")) {
		t.Fatalf("unexpected total bytes: %d", stats.TotalBytes)
	}

	for _, want := range items {
		id, got, ok, err := buf.Peek()
		if err != nil {
			t.Fatalf("Peek: %v", err)
		}
		if !ok {
			t.Fatalf("expected record %q, got empty buffer", want)
		}
		if !bytes.Equal(got, want) {
			t.Fatalf("expected %q, got %q", want, got)
		}
		// Calling Peek again before Ack must return the same record.
		id2, got2, ok2, err := buf.Peek()
		if err != nil || !ok2 || id2 != id || !bytes.Equal(got2, want) {
			t.Fatalf("second Peek mismatch: id=%s ok=%v err=%v", id2, ok2, err)
		}
		if err := buf.Ack(id); err != nil {
			t.Fatalf("Ack(%s): %v", id, err)
		}
	}

	_, _, ok, err := buf.Peek()
	if err != nil {
		t.Fatalf("Peek empty: %v", err)
	}
	if ok {
		t.Fatal("expected empty buffer after acking all items")
	}
}

func TestDiskBufferEvictsOldestWhenMaxBytesExceeded(t *testing.T) {
	buf, err := Open(Config{
		Dir:          t.TempDir(),
		MaxBytes:     20,
		MaxItemBytes: 10,
	})
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer buf.Close()

	// Each payload is 8 bytes; MaxBytes=20 holds at most 2 records (16 bytes).
	for _, p := range []string{"rec-0001", "rec-0002", "rec-0003", "rec-0004"} {
		if err := buf.Enqueue([]byte(p)); err != nil {
			t.Fatalf("Enqueue(%s): %v", p, err)
		}
	}

	if got := buf.EvictedCount(); got != 2 {
		t.Fatalf("expected EvictedCount=2, got %d", got)
	}

	stats := buf.Stats()
	if stats.Depth != 2 || stats.TotalBytes != 16 || stats.EvictedCount != 2 {
		t.Fatalf("unexpected stats: %+v", stats)
	}

	var remaining []string
	_, err = buf.Flush(context.Background(), func(_ context.Context, payload []byte) error {
		remaining = append(remaining, string(payload))
		return nil
	})
	if err != nil {
		t.Fatalf("Flush: %v", err)
	}
	if len(remaining) != 2 || remaining[0] != "rec-0003" || remaining[1] != "rec-0004" {
		t.Fatalf("unexpected remaining items: %v", remaining)
	}
}

func TestDiskBufferPersistsAcrossReopenAndCleansTempFiles(t *testing.T) {
	dir := t.TempDir()
	buf, err := Open(Config{Dir: dir, MaxBytes: 1024, MaxItemBytes: 256})
	if err != nil {
		t.Fatalf("Open: %v", err)
	}

	for _, p := range []string{"alpha", "beta", "gamma"} {
		if err := buf.Enqueue([]byte(p)); err != nil {
			t.Fatalf("Enqueue(%s): %v", p, err)
		}
	}
	// Ack first record before simulated restart.
	id, _, ok, err := buf.Peek()
	if err != nil || !ok {
		t.Fatalf("Peek: ok=%v err=%v", ok, err)
	}
	if err := buf.Ack(id); err != nil {
		t.Fatalf("Ack: %v", err)
	}
	if err := buf.Close(); err != nil {
		t.Fatalf("Close: %v", err)
	}

	// Simulate leftover temp file from an interrupted write.
	staleTmp := filepath.Join(dir, ".tmp-crash123")
	if err := os.WriteFile(staleTmp, []byte("partial"), 0o600); err != nil {
		t.Fatalf("write stale temp: %v", err)
	}

	reopened, err := Open(Config{Dir: dir, MaxBytes: 1024, MaxItemBytes: 256})
	if err != nil {
		t.Fatalf("reopen: %v", err)
	}
	defer reopened.Close()

	if _, err := os.Stat(staleTmp); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("expected stale temp file to be cleaned up, err=%v", err)
	}

	// New writes must continue sequence numbers after existing segments.
	if err := reopened.Enqueue([]byte("delta")); err != nil {
		t.Fatalf("Enqueue delta: %v", err)
	}

	var drained []string
	sent, err := reopened.Flush(context.Background(), func(_ context.Context, payload []byte) error {
		drained = append(drained, string(payload))
		return nil
	})
	if err != nil {
		t.Fatalf("Flush after reopen: %v", err)
	}
	if sent != 3 {
		t.Fatalf("expected sent=3, got %d", sent)
	}
	want := []string{"beta", "gamma", "delta"}
	for i := range want {
		if drained[i] != want[i] {
			t.Fatalf("drained=%v, want=%v", drained, want)
		}
	}
}

func TestDiskBufferFlushRetainsFailedItem(t *testing.T) {
	buf, err := Open(Config{Dir: t.TempDir()})
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer buf.Close()

	for _, p := range []string{"one", "two", "three"} {
		if err := buf.Enqueue([]byte(p)); err != nil {
			t.Fatalf("Enqueue(%s): %v", p, err)
		}
	}

	sendErr := errors.New("gateway unavailable")
	var delivered []string
	sent, err := buf.Flush(context.Background(), func(_ context.Context, payload []byte) error {
		if string(payload) == "two" {
			return sendErr
		}
		delivered = append(delivered, string(payload))
		return nil
	})
	if !errors.Is(err, sendErr) {
		t.Fatalf("expected sendErr, got %v", err)
	}
	if sent != 1 {
		t.Fatalf("expected sent=1 before failure, got %d", sent)
	}
	if len(delivered) != 1 || delivered[0] != "one" {
		t.Fatalf("unexpected delivered slice: %v", delivered)
	}
	if buf.Stats().Depth != 2 {
		t.Fatalf("expected depth=2 after failed flush, got %d", buf.Stats().Depth)
	}

	// Retrying Flush must start at "two" and drain the rest cleanly.
	sent, err = buf.Flush(context.Background(), func(_ context.Context, payload []byte) error {
		delivered = append(delivered, string(payload))
		return nil
	})
	if err != nil {
		t.Fatalf("second Flush: %v", err)
	}
	if sent != 2 {
		t.Fatalf("expected sent=2 on retry, got %d", sent)
	}
	if buf.Stats().Depth != 0 {
		t.Fatalf("expected empty buffer after retry, got depth=%d", buf.Stats().Depth)
	}
	want := []string{"one", "two", "three"}
	for i := range want {
		if delivered[i] != want[i] {
			t.Fatalf("delivered=%v, want=%v", delivered, want)
		}
	}
}

func TestDiskBufferRejectsOversizedItem(t *testing.T) {
	buf, err := Open(Config{
		Dir:          t.TempDir(),
		MaxBytes:     1024,
		MaxItemBytes: 16,
	})
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer buf.Close()

	oversized := bytes.Repeat([]byte("x"), 17)
	err = buf.Enqueue(oversized)
	if !errors.Is(err, ErrItemTooLarge) {
		t.Fatalf("expected ErrItemTooLarge, got %v", err)
	}
	if stats := buf.Stats(); stats.Depth != 0 || stats.TotalBytes != 0 || stats.EvictedCount != 0 {
		t.Fatalf("expected empty unchanged stats, got %+v", stats)
	}
}

func TestZSB1RoundTripAndLegacyFallback(t *testing.T) {
	dir := t.TempDir()

	// Write a legacy headerless .rec file before Open.
	legacyPath := filepath.Join(dir, "00000001.rec")
	if err := os.WriteFile(legacyPath, []byte("legacy-payload"), 0o600); err != nil {
		t.Fatalf("write legacy rec: %v", err)
	}

	buf, err := Open(Config{Dir: dir, MaxBytes: 4096, MaxItemBytes: 1024})
	if err != nil {
		t.Fatalf("Open: %v", err)
	}

	if err := buf.EnqueueWithMeta(RecordMeta{
		TenantID: "tenant-a",
		SourceID: "snmp-01",
		Priority: PriorityControl,
	}, []byte("clear-trap")); err != nil {
		t.Fatalf("EnqueueWithMeta: %v", err)
	}

	if err := buf.Close(); err != nil {
		t.Fatalf("Close: %v", err)
	}

	// Reopen and verify both legacy fallback and ZSB1 metadata survived.
	reopened, err := Open(Config{Dir: dir, MaxBytes: 4096, MaxItemBytes: 1024})
	if err != nil {
		t.Fatalf("reopen: %v", err)
	}
	defer reopened.Close()

	id1, m1, p1, ok1, err := reopened.PeekWithMeta()
	if err != nil || !ok1 {
		t.Fatalf("PeekWithMeta legacy: ok=%v err=%v", ok1, err)
	}
	if m1.TenantID != LegacyTenantID || m1.SourceID != LegacySourceID || m1.Priority != PriorityBulk {
		t.Fatalf("unexpected legacy meta: %+v", m1)
	}
	if string(p1) != "legacy-payload" {
		t.Fatalf("unexpected legacy payload: %q", p1)
	}
	if err := reopened.Ack(id1); err != nil {
		t.Fatalf("Ack legacy: %v", err)
	}

	id2, m2, p2, ok2, err := reopened.PeekWithMeta()
	if err != nil || !ok2 {
		t.Fatalf("PeekWithMeta zsb1: ok=%v err=%v", ok2, err)
	}
	if m2.TenantID != "tenant-a" || m2.SourceID != "snmp-01" || m2.Priority != PriorityControl {
		t.Fatalf("unexpected zsb1 meta: %+v", m2)
	}
	if string(p2) != "clear-trap" {
		t.Fatalf("unexpected zsb1 payload: %q", p2)
	}
	if err := reopened.Ack(id2); err != nil {
		t.Fatalf("Ack zsb1: %v", err)
	}
}

func TestTenantQuotaIsolationAndSourceQuota(t *testing.T) {
	var mu sync.Mutex
	var audit []LossEvent

	buf, err := Open(Config{
		Dir:            t.TempDir(),
		MaxBytes:       4096,
		MaxItemBytes:   512,
		MaxTenantBytes: 140,
		MaxSourceBytes: 140,
		OnLossAudit: func(ev LossEvent) {
			mu.Lock()
			audit = append(audit, ev)
			mu.Unlock()
		},
	})
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer buf.Close()

	// Seed tenant-b first (must NOT be evicted when tenant-a overflows its quota).
	if err := buf.EnqueueWithMeta(RecordMeta{TenantID: "tenant-b", SourceID: "src-b", Priority: PriorityBulk}, []byte("BBBBBBBBBB")); err != nil {
		t.Fatalf("enqueue tenant-b: %v", err)
	}
	// Overflow tenant-a quota across multiple bulk records from the same tenant.
	for i := 0; i < 6; i++ {
		if err := buf.EnqueueWithMeta(RecordMeta{TenantID: "tenant-a", SourceID: "src-a", Priority: PriorityBulk}, []byte("AAAAAAAAAA")); err != nil {
			t.Fatalf("enqueue tenant-a[%d]: %v", i, err)
		}
	}

	stats := buf.Stats()
	if stats.TenantBytes["tenant-b"] == 0 {
		t.Fatalf("tenant-b was evicted by tenant-a quota overflow: %+v", stats.TenantBytes)
	}
	if stats.EvictedCount == 0 || stats.DroppedRecords == 0 {
		t.Fatalf("expected tenant-a evictions, got stats=%+v", stats)
	}

	mu.Lock()
	auditCount := len(audit)
	mu.Unlock()
	if auditCount == 0 {
		t.Fatal("expected OnLossAudit events on tenant quota eviction")
	}
}

func TestControlReserveAndGlobalFullNoVictim(t *testing.T) {
	// Measure a single control frame size (~44 bytes for t="t", s="s", payload="control-1").
	ctrlFrame, err := encodeZSB1(RecordMeta{TenantID: "t", SourceID: "s", Priority: PriorityControl}, zsb1FlagControl, time.Now().UTC(), []byte("control-1"))
	if err != nil {
		t.Fatalf("encodeZSB1: %v", err)
	}
	maxBytes := int64(len(ctrlFrame) * 3)

	var audit []LossEvent
	buf, err := Open(Config{
		Dir:                 t.TempDir(),
		MaxBytes:            maxBytes,
		MaxItemBytes:        int64(len(ctrlFrame)),
		ControlReserveRatio: 0.10,
		OnLossAudit: func(ev LossEvent) {
			audit = append(audit, ev)
		},
	})
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer buf.Close()

	// Fill buffer completely with priority=control segments.
	for i := 0; i < 3; i++ {
		if err := buf.EnqueueWithMeta(RecordMeta{TenantID: "t", SourceID: "s", Priority: PriorityControl}, []byte("control-1")); err != nil {
			t.Fatalf("enqueue control[%d]: %v", i, err)
		}
	}

	// Bulk write must be rejected without evicting control segments.
	err = buf.EnqueueWithMeta(RecordMeta{TenantID: "t", SourceID: "s", Priority: PriorityBulk}, []byte("bulk-data"))
	if !errors.Is(err, ErrBufferFullNoVictim) {
		t.Fatalf("expected ErrBufferFullNoVictim, got %v", err)
	}
	stats := buf.Stats()
	if stats.Depth != 3 || stats.GlobalFullNoVictim != 1 || stats.DroppedRecords != 1 || stats.EvictedCount != 0 {
		t.Fatalf("unexpected stats after GlobalFullNoVictim: %+v", stats)
	}
	if len(audit) != 1 || audit[0].Reason != "global_full_no_victim" {
		t.Fatalf("unexpected audit events: %+v", audit)
	}
}

func TestCorruptSegmentPoisonPillSkippedWithoutStallingFlush(t *testing.T) {
	dir := t.TempDir()
	var audit []LossEvent

	buf, err := Open(Config{
		Dir:          dir,
		MaxBytes:     4096,
		MaxItemBytes: 1024,
		OnLossAudit: func(ev LossEvent) {
			audit = append(audit, ev)
		},
	})
	if err != nil {
		t.Fatalf("Open: %v", err)
	}

	if err := buf.EnqueueWithMeta(RecordMeta{TenantID: "t1", SourceID: "s1", Priority: PriorityBulk}, []byte("good-1")); err != nil {
		t.Fatalf("enqueue good-1: %v", err)
	}
	if err := buf.EnqueueWithMeta(RecordMeta{TenantID: "t1", SourceID: "s1", Priority: PriorityBulk}, []byte("poison")); err != nil {
		t.Fatalf("enqueue poison: %v", err)
	}
	if err := buf.EnqueueWithMeta(RecordMeta{TenantID: "t1", SourceID: "s1", Priority: PriorityBulk}, []byte("good-2")); err != nil {
		t.Fatalf("enqueue good-2: %v", err)
	}

	// Corrupt the middle segment's last byte (CRC mismatch).
	poisonPath := filepath.Join(dir, "00000002.rec")
	raw, err := os.ReadFile(poisonPath)
	if err != nil {
		t.Fatalf("read poison: %v", err)
	}
	raw[len(raw)-1] ^= 0xFF
	if err := os.WriteFile(poisonPath, raw, 0o600); err != nil {
		t.Fatalf("write corrupt poison: %v", err)
	}

	var delivered []string
	sent, err := buf.Flush(context.Background(), func(_ context.Context, payload []byte) error {
		delivered = append(delivered, string(payload))
		return nil
	})
	if err != nil {
		t.Fatalf("Flush: %v", err)
	}
	if sent != 2 || len(delivered) != 2 || delivered[0] != "good-1" || delivered[1] != "good-2" {
		t.Fatalf("unexpected delivered=%v sent=%d", delivered, sent)
	}
	stats := buf.Stats()
	if stats.CorruptRecords != 1 || stats.DroppedRecords != 1 || stats.Depth != 0 {
		t.Fatalf("unexpected stats after corrupt skip: %+v", stats)
	}
	if len(audit) != 1 || audit[0].Reason != "corrupt_segment" {
		t.Fatalf("unexpected audit events: %+v", audit)
	}
	_ = buf.Close()
}

func TestGzipCompressionRoundTripAndLimit(t *testing.T) {
	buf, err := Open(Config{
		Dir:          t.TempDir(),
		MaxBytes:     16384,
		MaxItemBytes: 4096,
		EnableGzip:   true,
	})
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer buf.Close()

	payload := []byte(strings.Repeat("metric_cpu_usage_percent=42.5,", 80))
	if err := buf.EnqueueWithMeta(RecordMeta{TenantID: "t1", SourceID: "s1", Priority: PriorityBulk}, payload); err != nil {
		t.Fatalf("EnqueueWithMeta gzip: %v", err)
	}

	stats := buf.Stats()
	if stats.TotalBytes >= int64(len(payload)) {
		t.Fatalf("expected compressed segment size < raw payload (%d >= %d)", stats.TotalBytes, len(payload))
	}

	id, got, ok, err := buf.Peek()
	if err != nil || !ok {
		t.Fatalf("Peek gzip: ok=%v err=%v", ok, err)
	}
	if !bytes.Equal(got, payload) {
		t.Fatalf("gzip round-trip mismatch: got len=%d want len=%d", len(got), len(payload))
	}
	if err := buf.Ack(id); err != nil {
		t.Fatalf("Ack: %v", err)
	}

	// Verify zip-bomb protection in DecompressGzip.
	gz, err := CompressGzip(payload)
	if err != nil {
		t.Fatalf("CompressGzip: %v", err)
	}
	if _, err := DecompressGzip(gz, 64); !errors.Is(err, ErrDecompressLimit) {
		t.Fatalf("expected ErrDecompressLimit, got %v", err)
	}
}

func TestBackpressureHysteresis(t *testing.T) {
	buf, err := Open(Config{
		Dir:            t.TempDir(),
		MaxBytes:       100,
		MaxItemBytes:   20,
		HighWaterRatio: 0.80,
		LowWaterRatio:  0.65,
	})
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer buf.Close()

	// Write 4 x 20 = 80 bytes -> hits 0.80 high-water mark.
	var ids []string
	for i := 0; i < 4; i++ {
		if err := buf.Enqueue(bytes.Repeat([]byte("a"), 20)); err != nil {
			t.Fatalf("Enqueue[%d]: %v", i, err)
		}
		ids = append(ids, formatSegmentID(uint64(i+1)))
	}
	if !buf.IsBackpressured() || !buf.Stats().Backpressured {
		t.Fatal("expected backpressure true at 80% utilization")
	}

	// Ack 1 x 10? Use 10-byte records instead so we land at 70% between 0.65 and 0.80.
	buf2, err := Open(Config{
		Dir:            t.TempDir(),
		MaxBytes:       100,
		MaxItemBytes:   20,
		HighWaterRatio: 0.80,
		LowWaterRatio:  0.65,
	})
	if err != nil {
		t.Fatalf("Open buf2: %v", err)
	}
	defer buf2.Close()

	for i := 0; i < 8; i++ {
		if err := buf2.Enqueue(bytes.Repeat([]byte("b"), 10)); err != nil {
			t.Fatalf("buf2 Enqueue[%d]: %v", i, err)
		}
	}
	if !buf2.IsBackpressured() {
		t.Fatal("expected buf2 backpressure true at 80/100")
	}
	// Drop to 70/100 -> must STAY backpressured (hysteresis).
	if err := buf2.Ack(formatSegmentID(1)); err != nil {
		t.Fatalf("Ack 1: %v", err)
	}
	if !buf2.IsBackpressured() {
		t.Fatal("expected buf2 backpressure to stay true at 70/100 (above 0.65 floor)")
	}
	// Drop to 60/100 -> must CLEAR.
	if err := buf2.Ack(formatSegmentID(2)); err != nil {
		t.Fatalf("Ack 2: %v", err)
	}
	if buf2.IsBackpressured() {
		t.Fatal("expected buf2 backpressure to clear at 60/100 (below 0.65 floor)")
	}
}

func TestFlushWithRetryAndTelemetryStats(t *testing.T) {
	buf, err := Open(Config{Dir: t.TempDir()})
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer buf.Close()

	for _, p := range []string{"m1", "m2"} {
		if err := buf.EnqueueWithMeta(RecordMeta{TenantID: "t1", SourceID: "s1", Priority: PriorityBulk}, []byte(p)); err != nil {
			t.Fatalf("EnqueueWithMeta(%s): %v", p, err)
		}
	}

	time.Sleep(5 * time.Millisecond)
	preStats := buf.Stats()
	if preStats.OldestRecordAge <= 0 {
		t.Fatalf("expected OldestRecordAge > 0, got %v", preStats.OldestRecordAge)
	}

	attempts := 0
	sent, err := buf.FlushWithRetry(context.Background(), func(_ context.Context, payload []byte) error {
		attempts++
		if attempts <= 2 {
			return errors.New("transient wan blip")
		}
		return nil
	}, RetryConfig{
		BaseBackoff: 1 * time.Millisecond,
		MaxBackoff:  5 * time.Millisecond,
		MaxAttempts: 4,
	})
	if err != nil {
		t.Fatalf("FlushWithRetry: %v", err)
	}
	if sent != 2 || attempts != 4 {
		t.Fatalf("expected sent=2 attempts=4, got sent=%d attempts=%d", sent, attempts)
	}
	postStats := buf.Stats()
	if postStats.Depth != 0 || postStats.ReplayRate <= 0 {
		t.Fatalf("unexpected postStats: %+v", postStats)
	}
}

func TestQuotaOversubscriptionWarning(t *testing.T) {
	var warnings []string
	buf, err := Open(Config{
		Dir:      t.TempDir(),
		MaxBytes: 100,
		TenantQuotas: map[string]int64{
			"t1": 70,
			"t2": 70,
		},
		OnWarn: func(msg string) {
			warnings = append(warnings, msg)
		},
	})
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer buf.Close()
	if len(warnings) != 1 || !strings.Contains(warnings[0], "exceeds MaxBytes") {
		t.Fatalf("expected oversubscription warning, got %v", warnings)
	}
}
