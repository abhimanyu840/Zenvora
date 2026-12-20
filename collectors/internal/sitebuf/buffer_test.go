package sitebuf

import (
	"bytes"
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"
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
