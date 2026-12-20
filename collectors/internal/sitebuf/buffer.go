package sitebuf

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
)

const (
	// DefaultMaxBytes is the default total disk budget (64 MiB).
	DefaultMaxBytes int64 = 64 << 20
	// DefaultMaxItemBytes is the default per-record size cap (4 MiB).
	DefaultMaxItemBytes int64 = 4 << 20

	recordExt  = ".rec"
	tempPrefix = ".tmp-"
)

var (
	// ErrInvalidDir is returned when Config.Dir is empty.
	ErrInvalidDir = errors.New("sitebuf: buffer directory must not be empty")
	// ErrItemTooLarge is returned when a payload exceeds MaxItemBytes.
	ErrItemTooLarge = errors.New("sitebuf: item exceeds max item bytes")
	// ErrInvalidID is returned when Ack receives a malformed or out-of-bounds segment ID.
	ErrInvalidID = errors.New("sitebuf: invalid segment id")
	// ErrBufferClosed is returned on operations after Close.
	ErrBufferClosed = errors.New("sitebuf: buffer is closed")
	// ErrNilSendFunc is returned when Flush is called with a nil send callback.
	ErrNilSendFunc = errors.New("sitebuf: send function must not be nil")
)

// Config configures a bounded on-disk FIFO DiskBuffer.
type Config struct {
	Dir          string
	MaxBytes     int64
	MaxItemBytes int64
}

// BufferStats summarizes the current state of a DiskBuffer.
type BufferStats struct {
	Depth        int
	TotalBytes   int64
	EvictedCount uint64
}

type segment struct {
	id   string
	seq  uint64
	size int64
}

// DiskBuffer is a zero-dependency, mutex-protected bounded FIFO buffer backed
// by numbered segment files (e.g. 00000001.rec).
type DiskBuffer struct {
	mu           sync.Mutex
	dir          string
	maxBytes     int64
	maxItemBytes int64
	segments     []segment
	nextSeq      uint64
	totalBytes   int64
	evicted      uint64
	closed       bool
}

// Open opens or creates a DiskBuffer rooted at cfg.Dir. Any stale temp files
// left by an interrupted write are removed during recovery.
func Open(cfg Config) (*DiskBuffer, error) {
	dir := strings.TrimSpace(cfg.Dir)
	if dir == "" {
		return nil, ErrInvalidDir
	}

	maxBytes := cfg.MaxBytes
	if maxBytes <= 0 {
		maxBytes = DefaultMaxBytes
	}
	maxItem := cfg.MaxItemBytes
	if maxItem <= 0 {
		maxItem = DefaultMaxItemBytes
	}
	if maxItem > maxBytes {
		maxItem = maxBytes
	}

	if err := os.MkdirAll(dir, 0o750); err != nil {
		return nil, fmt.Errorf("sitebuf: create dir: %w", err)
	}

	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil, fmt.Errorf("sitebuf: read dir: %w", err)
	}

	var (
		segs       []segment
		totalBytes int64
		maxSeq     uint64
	)

	for _, entry := range entries {
		if entry.IsDir() {
			continue
		}
		name := entry.Name()
		if strings.HasPrefix(name, tempPrefix) {
			_ = os.Remove(filepath.Join(dir, name))
			continue
		}
		seq, ok := parseSegmentSeq(name)
		if !ok {
			continue
		}
		info, err := entry.Info()
		if err != nil {
			return nil, fmt.Errorf("sitebuf: stat segment %s: %w", name, err)
		}
		segs = append(segs, segment{
			id:   name,
			seq:  seq,
			size: info.Size(),
		})
		totalBytes += info.Size()
		if seq > maxSeq {
			maxSeq = seq
		}
	}

	sort.Slice(segs, func(i, j int) bool {
		return segs[i].seq < segs[j].seq
	})

	return &DiskBuffer{
		dir:          dir,
		maxBytes:     maxBytes,
		maxItemBytes: maxItem,
		segments:     segs,
		nextSeq:      maxSeq + 1,
		totalBytes:   totalBytes,
	}, nil
}

// Enqueue persists payload atomically as the next FIFO segment. If adding
// payload would exceed MaxBytes, the oldest segment(s) are evicted first and
// EvictedCount is incremented for each dropped record.
func (b *DiskBuffer) Enqueue(payload []byte) error {
	b.mu.Lock()
	defer b.mu.Unlock()

	if b.closed {
		return ErrBufferClosed
	}

	size := int64(len(payload))
	if size > b.maxItemBytes {
		return ErrItemTooLarge
	}

	for b.totalBytes+size > b.maxBytes && len(b.segments) > 0 {
		oldest := b.segments[0]
		path := filepath.Join(b.dir, oldest.id)
		if err := os.Remove(path); err != nil && !errors.Is(err, os.ErrNotExist) {
			return fmt.Errorf("sitebuf: evict segment %s: %w", oldest.id, err)
		}
		b.segments = b.segments[1:]
		b.totalBytes -= oldest.size
		if b.totalBytes < 0 {
			b.totalBytes = 0
		}
		b.evicted++
	}

	seq := b.nextSeq
	id := formatSegmentID(seq)
	finalPath := filepath.Join(b.dir, id)

	if err := writeFileAtomic(b.dir, finalPath, payload); err != nil {
		return fmt.Errorf("sitebuf: write segment %s: %w", id, err)
	}

	b.segments = append(b.segments, segment{
		id:   id,
		seq:  seq,
		size: size,
	})
	b.totalBytes += size
	b.nextSeq++
	return nil
}

// Peek returns the oldest unacknowledged record without removing it.
func (b *DiskBuffer) Peek() (id string, payload []byte, ok bool, err error) {
	b.mu.Lock()
	defer b.mu.Unlock()

	if b.closed {
		return "", nil, false, ErrBufferClosed
	}
	if len(b.segments) == 0 {
		return "", nil, false, nil
	}

	head := b.segments[0]
	data, err := os.ReadFile(filepath.Join(b.dir, head.id))
	if err != nil {
		return "", nil, false, fmt.Errorf("sitebuf: read segment %s: %w", head.id, err)
	}
	return head.id, data, true, nil
}

// Ack deletes the acknowledged segment after the central gateway confirms
// receipt.
func (b *DiskBuffer) Ack(id string) error {
	b.mu.Lock()
	defer b.mu.Unlock()

	if b.closed {
		return ErrBufferClosed
	}
	if !isValidSegmentID(id) {
		return ErrInvalidID
	}

	idx := -1
	for i, seg := range b.segments {
		if seg.id == id {
			idx = i
			break
		}
	}
	if idx == -1 {
		return os.ErrNotExist
	}

	seg := b.segments[idx]
	path := filepath.Join(b.dir, seg.id)
	if err := os.Remove(path); err != nil && !errors.Is(err, os.ErrNotExist) {
		return fmt.Errorf("sitebuf: remove segment %s: %w", seg.id, err)
	}

	b.segments = append(b.segments[:idx], b.segments[idx+1:]...)
	b.totalBytes -= seg.size
	if b.totalBytes < 0 {
		b.totalBytes = 0
	}
	return nil
}

// Flush drains records in FIFO order using send. It stops cleanly on context
// cancellation or the first send error, leaving the failed item unacked on disk.
func (b *DiskBuffer) Flush(ctx context.Context, send func(context.Context, []byte) error) (sent int, err error) {
	if send == nil {
		return 0, ErrNilSendFunc
	}

	for {
		if err := ctx.Err(); err != nil {
			return sent, err
		}

		id, payload, ok, err := b.Peek()
		if err != nil {
			return sent, err
		}
		if !ok {
			return sent, nil
		}

		if err := send(ctx, payload); err != nil {
			return sent, err
		}
		if err := b.Ack(id); err != nil {
			return sent, err
		}
		sent++
	}
}

// EvictedCount returns the cumulative number of records evicted since Open.
func (b *DiskBuffer) EvictedCount() uint64 {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.evicted
}

// Stats returns the current buffer depth, byte footprint, and eviction count.
func (b *DiskBuffer) Stats() BufferStats {
	b.mu.Lock()
	defer b.mu.Unlock()
	return BufferStats{
		Depth:        len(b.segments),
		TotalBytes:   b.totalBytes,
		EvictedCount: b.evicted,
	}
}

// Close marks the buffer closed so subsequent operations fail fast.
func (b *DiskBuffer) Close() error {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.closed = true
	return nil
}

func formatSegmentID(seq uint64) string {
	return fmt.Sprintf("%08d%s", seq, recordExt)
}

func parseSegmentSeq(name string) (uint64, bool) {
	if !strings.HasSuffix(name, recordExt) {
		return 0, false
	}
	base := strings.TrimSuffix(name, recordExt)
	if base == "" {
		return 0, false
	}
	seq, err := strconv.ParseUint(base, 10, 64)
	if err != nil {
		return 0, false
	}
	return seq, true
}

func isValidSegmentID(id string) bool {
	if id == "" || filepath.Base(id) != id {
		return false
	}
	_, ok := parseSegmentSeq(id)
	return ok
}

func writeFileAtomic(dir, finalPath string, data []byte) error {
	tmp, err := os.CreateTemp(dir, tempPrefix+"*")
	if err != nil {
		return err
	}
	tmpPath := tmp.Name()

	cleanup := true
	defer func() {
		if cleanup {
			_ = os.Remove(tmpPath)
		}
	}()

	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Sync(); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if err := os.Rename(tmpPath, finalPath); err != nil {
		return err
	}
	cleanup = false
	return nil
}
