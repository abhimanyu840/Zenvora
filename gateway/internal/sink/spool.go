package sink

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	ingestv1 "github.com/abhimanyu840/Zenvora/proto/gen/go/zenvora/ingest/v1"
	"google.golang.org/protobuf/proto"
)

const (
	// DefaultSpoolMaxBytes is the default total disk budget for LiteSink WAL (64 MiB).
	DefaultSpoolMaxBytes int64 = 64 << 20
	// DefaultSpoolMaxItemBytes is the default per-envelope size cap (4 MiB).
	DefaultSpoolMaxItemBytes int64 = 4 << 20
	// DefaultReplayBatchSize is the maximum number of envelopes replayed per ClickHouse batch.
	DefaultReplayBatchSize = 256
	// DefaultReplayInterval is the default idle interval between spool replay checks.
	DefaultReplayInterval = 250 * time.Millisecond
	// DefaultReplayBackoffMin is the minimum exponential backoff delay on replay errors.
	DefaultReplayBackoffMin = 100 * time.Millisecond
	// DefaultReplayBackoffMax is the maximum exponential backoff delay on replay errors.
	DefaultReplayBackoffMax = 30 * time.Second
	// SpoolDirEnvVar configures the persistent directory for LiteSink WAL segments.
	SpoolDirEnvVar = "ZENVORA_LITE_SPOOL_DIR"

	spoolRecordExt  = ".rec"
	spoolTempPrefix = ".tmp-"
	spoolDirPerm    = 0o750
	spoolFilePerm   = 0o600
)

var (
	// ErrInvalidSpoolDir is returned when SpoolConfig.Dir is empty.
	ErrInvalidSpoolDir = errors.New("sink spool: directory must not be empty")
	// ErrSpoolItemTooLarge is returned when a marshaled envelope exceeds MaxItemBytes.
	ErrSpoolItemTooLarge = errors.New("sink spool: envelope exceeds max item bytes")
	// ErrInvalidSpoolSegmentID is returned when AckBatch receives a malformed segment ID.
	ErrInvalidSpoolSegmentID = errors.New("sink spool: invalid segment id")
	// ErrSpoolClosed is returned on spool operations after Close.
	ErrSpoolClosed = errors.New("sink spool: spool is closed")
	// ErrNilEnvelope is returned when attempting to enqueue a nil Envelope.
	ErrNilEnvelope = errors.New("sink spool: envelope must not be nil")
)

// SpoolConfig configures a bounded on-disk FIFO EnvelopeSpool.
type SpoolConfig struct {
	Dir          string
	MaxBytes     int64
	MaxItemBytes int64
}

// SpoolStats summarizes the current state and cumulative counters of an EnvelopeSpool.
type SpoolStats struct {
	Depth         int
	TotalBytes    int64
	EvictedCount  uint64
	EnqueuedCount uint64
	ReplayedCount uint64
}

// SpoolItem pairs an on-disk segment ID with its decoded Envelope.
type SpoolItem struct {
	ID       string
	Envelope *ingestv1.Envelope
}

type spoolSegment struct {
	id   string
	seq  uint64
	size int64
}

// EnvelopeSpool is a zero-dependency, mutex-protected bounded FIFO disk WAL
// for *ingestv1.Envelope backed by numbered .rec segment files written via
// atomic .tmp- file write, fsync, and rename.
type EnvelopeSpool struct {
	mu           sync.Mutex
	dir          string
	maxBytes     int64
	maxItemBytes int64
	segments     []spoolSegment
	nextSeq      uint64
	totalBytes   int64
	evicted      uint64
	enqueued     uint64
	replayed     uint64
	closed       bool
}

// OpenEnvelopeSpool opens or creates an EnvelopeSpool rooted at cfg.Dir.
// Stale .tmp- files left by an interrupted write are removed during recovery.
func OpenEnvelopeSpool(cfg SpoolConfig) (*EnvelopeSpool, error) {
	dir := strings.TrimSpace(cfg.Dir)
	if dir == "" {
		return nil, ErrInvalidSpoolDir
	}

	maxBytes := cfg.MaxBytes
	if maxBytes <= 0 {
		maxBytes = DefaultSpoolMaxBytes
	}
	maxItem := cfg.MaxItemBytes
	if maxItem <= 0 {
		maxItem = DefaultSpoolMaxItemBytes
	}
	if maxItem > maxBytes {
		maxItem = maxBytes
	}

	if err := os.MkdirAll(dir, spoolDirPerm); err != nil {
		return nil, fmt.Errorf("sink spool: create dir: %w", err)
	}

	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil, fmt.Errorf("sink spool: read dir: %w", err)
	}

	var (
		segs       []spoolSegment
		totalBytes int64
		maxSeq     uint64
	)

	for _, entry := range entries {
		if entry.IsDir() {
			continue
		}
		name := entry.Name()
		if strings.HasPrefix(name, spoolTempPrefix) {
			_ = os.Remove(filepath.Join(dir, name))
			continue
		}
		seq, ok := parseSpoolSegmentSeq(name)
		if !ok {
			continue
		}
		info, err := entry.Info()
		if err != nil {
			return nil, fmt.Errorf("sink spool: stat segment %s: %w", name, err)
		}
		segs = append(segs, spoolSegment{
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

	return &EnvelopeSpool{
		dir:          dir,
		maxBytes:     maxBytes,
		maxItemBytes: maxItem,
		segments:     segs,
		nextSeq:      maxSeq + 1,
		totalBytes:   totalBytes,
	}, nil
}

// Enqueue marshals env with protobuf and persists it atomically as the next
// FIFO segment. If adding the record would exceed MaxBytes, the oldest
// segment(s) are evicted first and EvictedCount is incremented for each drop.
func (s *EnvelopeSpool) Enqueue(env *ingestv1.Envelope) error {
	if env == nil {
		return ErrNilEnvelope
	}
	payload, err := proto.Marshal(env)
	if err != nil {
		return fmt.Errorf("sink spool: marshal envelope: %w", err)
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	if s.closed {
		return ErrSpoolClosed
	}

	size := int64(len(payload))
	if size > s.maxItemBytes {
		return ErrSpoolItemTooLarge
	}

	for s.totalBytes+size > s.maxBytes && len(s.segments) > 0 {
		oldest := s.segments[0]
		path := filepath.Join(s.dir, oldest.id)
		if err := os.Remove(path); err != nil && !errors.Is(err, os.ErrNotExist) {
			return fmt.Errorf("sink spool: evict segment %s: %w", oldest.id, err)
		}
		s.segments = s.segments[1:]
		s.totalBytes -= oldest.size
		if s.totalBytes < 0 {
			s.totalBytes = 0
		}
		s.evicted++
	}

	seq := s.nextSeq
	id := formatSpoolSegmentID(seq)
	finalPath := filepath.Join(s.dir, id)

	if err := writeSpoolFileAtomic(s.dir, finalPath, payload); err != nil {
		return fmt.Errorf("sink spool: write segment %s: %w", id, err)
	}

	s.segments = append(s.segments, spoolSegment{
		id:   id,
		seq:  seq,
		size: size,
	})
	s.totalBytes += size
	s.nextSeq++
	s.enqueued++
	return nil
}

// PeekBatch decodes up to maxItems oldest unacknowledged segments without
// removing valid entries. Missing or corrupt segments are dropped so replay
// cannot wedge permanently.
func (s *EnvelopeSpool) PeekBatch(maxItems int) ([]SpoolItem, error) {
	if maxItems <= 0 {
		maxItems = DefaultReplayBatchSize
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	if s.closed {
		return nil, ErrSpoolClosed
	}
	if len(s.segments) == 0 {
		return nil, nil
	}

	items := make([]SpoolItem, 0, min(maxItems, len(s.segments)))
	i := 0
	for i < len(s.segments) && len(items) < maxItems {
		seg := s.segments[i]
		path := filepath.Join(s.dir, seg.id)
		data, err := os.ReadFile(path)
		if err != nil {
			if errors.Is(err, os.ErrNotExist) {
				s.removeSegmentAtLocked(i)
				continue
			}
			return items, fmt.Errorf("sink spool: read segment %s: %w", seg.id, err)
		}

		env := &ingestv1.Envelope{}
		if err := proto.Unmarshal(data, env); err != nil {
			// Discard corrupt segment so head-of-line cannot stall replay forever.
			_ = os.Remove(path)
			s.removeSegmentAtLocked(i)
			s.evicted++
			continue
		}

		items = append(items, SpoolItem{
			ID:       seg.id,
			Envelope: env,
		})
		i++
	}
	return items, nil
}

// AckBatch deletes the acknowledged segment files and updates spool counters.
func (s *EnvelopeSpool) AckBatch(ids []string) error {
	if len(ids) == 0 {
		return nil
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	if s.closed {
		return ErrSpoolClosed
	}

	for _, id := range ids {
		if !isValidSpoolSegmentID(id) {
			return ErrInvalidSpoolSegmentID
		}
	}

	idSet := make(map[string]struct{}, len(ids))
	for _, id := range ids {
		idSet[id] = struct{}{}
	}

	kept := make([]spoolSegment, 0, len(s.segments))
	for i, seg := range s.segments {
		if _, ack := idSet[seg.id]; !ack {
			kept = append(kept, seg)
			continue
		}
		path := filepath.Join(s.dir, seg.id)
		if err := os.Remove(path); err != nil && !errors.Is(err, os.ErrNotExist) {
			kept = append(kept, s.segments[i:]...)
			s.segments = kept
			return fmt.Errorf("sink spool: remove segment %s: %w", seg.id, err)
		}
		s.totalBytes -= seg.size
		if s.totalBytes < 0 {
			s.totalBytes = 0
		}
		s.replayed++
	}
	s.segments = kept
	return nil
}

// Stats returns a snapshot of spool depth, byte footprint, and counters.
func (s *EnvelopeSpool) Stats() SpoolStats {
	s.mu.Lock()
	defer s.mu.Unlock()
	return SpoolStats{
		Depth:         len(s.segments),
		TotalBytes:    s.totalBytes,
		EvictedCount:  s.evicted,
		EnqueuedCount: s.enqueued,
		ReplayedCount: s.replayed,
	}
}

// Dir returns the spool directory path.
func (s *EnvelopeSpool) Dir() string {
	return s.dir
}

// Close marks the spool closed so subsequent operations fail fast.
func (s *EnvelopeSpool) Close() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.closed = true
	return nil
}

func (s *EnvelopeSpool) removeSegmentAtLocked(idx int) {
	seg := s.segments[idx]
	s.segments = append(s.segments[:idx], s.segments[idx+1:]...)
	s.totalBytes -= seg.size
	if s.totalBytes < 0 {
		s.totalBytes = 0
	}
}

func formatSpoolSegmentID(seq uint64) string {
	return fmt.Sprintf("%08d%s", seq, spoolRecordExt)
}

func parseSpoolSegmentSeq(name string) (uint64, bool) {
	if !strings.HasSuffix(name, spoolRecordExt) {
		return 0, false
	}
	base := strings.TrimSuffix(name, spoolRecordExt)
	if base == "" {
		return 0, false
	}
	seq, err := strconv.ParseUint(base, 10, 64)
	if err != nil {
		return 0, false
	}
	return seq, true
}

func isValidSpoolSegmentID(id string) bool {
	if id == "" || filepath.Base(id) != id {
		return false
	}
	_, ok := parseSpoolSegmentSeq(id)
	return ok
}

func writeSpoolFileAtomic(dir, finalPath string, data []byte) error {
	tmp, err := os.CreateTemp(dir, spoolTempPrefix+"*")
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

	if err := tmp.Chmod(spoolFilePerm); err != nil {
		_ = tmp.Close()
		return err
	}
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
