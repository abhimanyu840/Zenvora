package sitebuf

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"hash/crc32"
	"io"
	"log"
	"math/rand/v2"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	// DefaultMaxBytes is the default total disk budget (64 MiB).
	DefaultMaxBytes int64 = 64 << 20
	// DefaultMaxItemBytes is the default per-record size cap (4 MiB).
	DefaultMaxItemBytes int64 = 4 << 20

	// DefaultControlReserveRatio reserves 10% of MaxBytes for priority=control segments.
	DefaultControlReserveRatio = 0.10
	// DefaultHighWaterRatio trips IsBackpressured() at 80% utilization (D-55-07).
	DefaultHighWaterRatio = 0.80
	// DefaultLowWaterRatio clears IsBackpressured() at 65% utilization hysteresis floor (D-55-07).
	DefaultLowWaterRatio = 0.65

	// PriorityControl marks critical control-plane telemetry (e.g., SNMP clear/recovery traps)
	// that bulk writes are never allowed to evict.
	PriorityControl = "control"
	// PriorityBulk marks standard bulk telemetry eligible for quota/global eviction.
	PriorityBulk = "bulk"

	// LegacyTenantID and LegacySourceID are assigned to headerless legacy .rec files.
	LegacyTenantID = "unknown"
	LegacySourceID = "legacy"
	// DefaultSourceID is assigned to EnqueueWithMeta calls that omit SourceID.
	DefaultSourceID = "default"

	// DefaultBaseBackoff, DefaultMaxBackoff, and DefaultMaxAttempts configure FlushWithRetry defaults.
	DefaultBaseBackoff = 50 * time.Millisecond
	DefaultMaxBackoff  = 5 * time.Second
	DefaultMaxAttempts = 5

	recordExt  = ".rec"
	tempPrefix = ".tmp-"

	// ZSB1 binary segment header v1:
	// [4B magic "ZSB1"][1B version=1][1B flags (bit0=gzip, bit1=control)][2B reserved]
	// [8B unix_nano][2B tenant_len][tenant_bytes][2B source_len][source_bytes]
	// [4B payload_crc32][payload]
	zsb1Version     byte = 1
	zsb1FlagGzip    byte = 1 << 0
	zsb1FlagControl byte = 1 << 1
	zsb1FixedPrefix      = 16 // 4 magic + 1 ver + 1 flags + 2 reserved + 8 unix_nano
	zsb1MaxMetaLen       = 65535
)

var zsb1Magic = []byte("ZSB1")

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
	// ErrBufferFullNoVictim is returned when global or quota limits are hit and no eligible bulk victim remains (D-55-07).
	ErrBufferFullNoVictim = errors.New("sitebuf: buffer full with no eligible eviction victim")
	// ErrCorruptSegment is returned when a ZSB1 segment header, CRC32, or gzip stream is corrupt.
	ErrCorruptSegment = errors.New("sitebuf: corrupt segment framing or checksum")
	// ErrDecompressLimit is returned when a gzip-compressed payload exceeds maxItemBytes.
	ErrDecompressLimit = errors.New("sitebuf: decompressed payload exceeds max item bytes")
)

// RecordMeta carries tenant, source, and eviction-priority metadata stored in the ZSB1 header.
type RecordMeta struct {
	TenantID string
	SourceID string
	Priority string // PriorityControl ("control") | PriorityBulk ("bulk")
}

// LossEvent records every evicted, dropped, or quarantined/skipped segment (D-55-05).
type LossEvent struct {
	TenantID  string
	SourceID  string
	SegmentID string
	Bytes     int64
	Reason    string
	At        time.Time
}

// RetryConfig configures jittered exponential backoff for FlushWithRetry.
type RetryConfig struct {
	BaseBackoff time.Duration
	MaxBackoff  time.Duration
	MaxAttempts int
}

// Config configures a bounded on-disk FIFO DiskBuffer.
type Config struct {
	Dir          string
	MaxBytes     int64
	MaxItemBytes int64

	// Per-tenant and per-source byte quotas. Zero disables the respective cap.
	MaxTenantBytes      int64
	MaxSourceBytes      int64
	TenantQuotas        map[string]int64
	ControlReserveRatio float64

	// Backpressure hysteresis thresholds (default 0.80 trip / 0.65 clear per D-55-07).
	HighWaterRatio float64
	LowWaterRatio  float64

	// EnableGzip compresses ZSB1 payloads using stdlib compress/gzip (D-55-01).
	// Peek/Flush decompress before returning/sending so gRPC wire gzip never double-compresses.
	EnableGzip bool

	// OnLossAudit is invoked outside the buffer mutex for every eviction, drop, or corrupt skip.
	OnLossAudit func(LossEvent)
	// OnWarn receives non-fatal configuration warnings (e.g., sum(TenantQuotas) > MaxBytes).
	OnWarn func(string)
}

// BufferStats summarizes the current state and WAN telemetry of a DiskBuffer.
type BufferStats struct {
	Depth              int
	TotalBytes         int64
	OldestRecordAge    time.Duration
	ReplayRate         float64
	DroppedRecords     uint64
	EvictedCount       uint64
	GlobalFullNoVictim uint64
	CorruptRecords     uint64
	Backpressured      bool
	TenantBytes        map[string]int64
	SourceBytes        map[string]int64
}

type segment struct {
	id        string
	seq       uint64
	size      int64
	tenantID  string
	sourceID  string
	priority  string
	flags     byte
	createdAt time.Time
}

// DiskBuffer is a zero-dependency, mutex-protected bounded FIFO buffer backed
// by numbered segment files (e.g. 00000001.rec).
type DiskBuffer struct {
	mu                  sync.Mutex
	dir                 string
	maxBytes            int64
	maxItemBytes        int64
	maxTenantBytes      int64
	maxSourceBytes      int64
	tenantQuotas        map[string]int64
	controlReserveRatio float64
	highWaterRatio      float64
	lowWaterRatio       float64
	enableGzip          bool
	onLossAudit         func(LossEvent)

	segments           []segment
	nextSeq            uint64
	totalBytes         int64
	tenantBytes        map[string]int64
	sourceBytes        map[string]int64
	evicted            uint64
	dropped            uint64
	globalFullNoVictim uint64
	corrupt            uint64
	backpressured      bool
	lastReplayRate     float64
	closed             bool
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

	controlReserve := cfg.ControlReserveRatio
	if controlReserve <= 0 || controlReserve >= 1 {
		controlReserve = DefaultControlReserveRatio
	}
	highWater := cfg.HighWaterRatio
	if highWater <= 0 || highWater > 1 {
		highWater = DefaultHighWaterRatio
	}
	lowWater := cfg.LowWaterRatio
	if lowWater <= 0 || lowWater >= highWater {
		if highWater > DefaultLowWaterRatio {
			lowWater = DefaultLowWaterRatio
		} else {
			lowWater = highWater * 0.8
		}
	}

	var quotas map[string]int64
	if len(cfg.TenantQuotas) > 0 {
		quotas = make(map[string]int64, len(cfg.TenantQuotas))
		var sum int64
		for k, v := range cfg.TenantQuotas {
			if v > 0 {
				quotas[k] = v
				sum += v
			}
		}
		if sum > maxBytes {
			msg := fmt.Sprintf("sitebuf: sum(TenantQuotas)=%d exceeds MaxBytes=%d", sum, maxBytes)
			if cfg.OnWarn != nil {
				cfg.OnWarn(msg)
			} else {
				log.Print(msg)
			}
		}
	}

	if err := os.MkdirAll(dir, 0o750); err != nil {
		return nil, fmt.Errorf("sitebuf: create dir: %w", err)
	}

	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil, fmt.Errorf("sitebuf: read dir: %w", err)
	}

	var (
		segs        []segment
		totalBytes  int64
		maxSeq      uint64
		tenantBytes = make(map[string]int64)
		sourceBytes = make(map[string]int64)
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

		seg := segment{
			id:        name,
			seq:       seq,
			size:      info.Size(),
			tenantID:  LegacyTenantID,
			sourceID:  LegacySourceID,
			priority:  PriorityBulk,
			createdAt: info.ModTime(),
		}
		if data, rErr := os.ReadFile(filepath.Join(dir, name)); rErr == nil {
			if meta, flags, ts, _, decErr := decodeSegment(data); decErr == nil {
				seg.tenantID = meta.TenantID
				seg.sourceID = meta.SourceID
				seg.priority = meta.Priority
				seg.flags = flags
				if !ts.IsZero() {
					seg.createdAt = ts
				}
			}
		}

		segs = append(segs, seg)
		totalBytes += seg.size
		tenantBytes[seg.tenantID] += seg.size
		sourceBytes[seg.sourceID] += seg.size
		if seq > maxSeq {
			maxSeq = seq
		}
	}

	sort.Slice(segs, func(i, j int) bool {
		return segs[i].seq < segs[j].seq
	})

	buf := &DiskBuffer{
		dir:                 dir,
		maxBytes:            maxBytes,
		maxItemBytes:        maxItem,
		maxTenantBytes:      cfg.MaxTenantBytes,
		maxSourceBytes:      cfg.MaxSourceBytes,
		tenantQuotas:        quotas,
		controlReserveRatio: controlReserve,
		highWaterRatio:      highWater,
		lowWaterRatio:       lowWater,
		enableGzip:          cfg.EnableGzip,
		onLossAudit:         cfg.OnLossAudit,
		segments:            segs,
		nextSeq:             maxSeq + 1,
		totalBytes:          totalBytes,
		tenantBytes:         tenantBytes,
		sourceBytes:         sourceBytes,
	}
	buf.updateBackpressureLocked()
	return buf, nil
}

// Enqueue persists payload atomically as the next FIFO segment. This legacy
// wrapper preserves backwards compatibility for existing callers and headerless
// .rec expectations; new callers should prefer EnqueueWithMeta.
func (b *DiskBuffer) Enqueue(payload []byte) error {
	if b.enableGzip {
		return b.EnqueueWithMeta(RecordMeta{
			TenantID: LegacyTenantID,
			SourceID: DefaultSourceID,
			Priority: PriorityBulk,
		}, payload)
	}
	return b.enqueueRaw(payload)
}

func (b *DiskBuffer) enqueueRaw(payload []byte) error {
	var events []LossEvent

	b.mu.Lock()
	if b.closed {
		b.mu.Unlock()
		return ErrBufferClosed
	}

	size := int64(len(payload))
	if size > b.maxItemBytes {
		b.mu.Unlock()
		return ErrItemTooLarge
	}

	for b.totalBytes+size > b.maxBytes && len(b.segments) > 0 {
		idx := b.findOldestVictimLocked("", "", PriorityBulk)
		if idx < 0 {
			b.globalFullNoVictim++
			b.dropped++
			events = append(events, LossEvent{
				TenantID: LegacyTenantID,
				SourceID: LegacySourceID,
				Bytes:    size,
				Reason:   "global_full_no_victim",
				At:       time.Now().UTC(),
			})
			b.mu.Unlock()
			b.emitLossEvents(events)
			return ErrBufferFullNoVictim
		}
		ev, err := b.removeSegmentAtLocked(idx, "evicted_global")
		if err != nil {
			b.mu.Unlock()
			b.emitLossEvents(events)
			return err
		}
		events = append(events, ev)
	}

	seq := b.nextSeq
	id := formatSegmentID(seq)
	finalPath := filepath.Join(b.dir, id)

	if err := writeFileAtomic(b.dir, finalPath, payload); err != nil {
		b.mu.Unlock()
		b.emitLossEvents(events)
		return fmt.Errorf("sitebuf: write segment %s: %w", id, err)
	}

	seg := segment{
		id:        id,
		seq:       seq,
		size:      size,
		tenantID:  LegacyTenantID,
		sourceID:  LegacySourceID,
		priority:  PriorityBulk,
		createdAt: time.Now().UTC(),
	}
	b.segments = append(b.segments, seg)
	b.totalBytes += size
	b.tenantBytes[seg.tenantID] += size
	b.sourceBytes[seg.sourceID] += size
	b.nextSeq++
	b.updateBackpressureLocked()
	b.mu.Unlock()

	b.emitLossEvents(events)
	return nil
}

// EnqueueWithMeta persists payload framed with a ZSB1 v1 binary header containing
// tenant_id, source_id, priority (control|bulk), flags, timestamp, and CRC32.
// Enforces MaxTenantBytes, MaxSourceBytes, and ControlReserveRatio so bulk writes
// never evict priority=control segments.
func (b *DiskBuffer) EnqueueWithMeta(meta RecordMeta, payload []byte) error {
	meta = normalizeMeta(meta)
	rawSize := int64(len(payload))
	if rawSize > b.maxItemBytes {
		return ErrItemTooLarge
	}

	var flags byte
	storedPayload := payload
	if meta.Priority == PriorityControl {
		flags |= zsb1FlagControl
	}
	if b.enableGzip {
		compressed, err := CompressGzip(payload)
		if err != nil {
			return fmt.Errorf("sitebuf: gzip compress: %w", err)
		}
		if len(compressed) < len(payload) {
			storedPayload = compressed
			flags |= zsb1FlagGzip
		}
	}

	now := time.Now().UTC()
	frame, err := encodeZSB1(meta, flags, now, storedPayload)
	if err != nil {
		return err
	}
	size := int64(len(frame))

	var events []LossEvent

	b.mu.Lock()
	if b.closed {
		b.mu.Unlock()
		return ErrBufferClosed
	}

	// Enforce per-tenant quota by evicting oldest bulk segments from the same tenant.
	if tenantCap := b.tenantQuotaLocked(meta.TenantID); tenantCap > 0 {
		for b.tenantBytes[meta.TenantID]+size > tenantCap {
			idx := b.findOldestVictimLocked(meta.TenantID, "", PriorityBulk)
			if idx < 0 {
				b.globalFullNoVictim++
				b.dropped++
				events = append(events, LossEvent{
					TenantID: meta.TenantID,
					SourceID: meta.SourceID,
					Bytes:    size,
					Reason:   "tenant_quota_no_victim",
					At:       now,
				})
				b.mu.Unlock()
				b.emitLossEvents(events)
				return ErrBufferFullNoVictim
			}
			ev, rErr := b.removeSegmentAtLocked(idx, "evicted_tenant_quota")
			if rErr != nil {
				b.mu.Unlock()
				b.emitLossEvents(events)
				return rErr
			}
			events = append(events, ev)
		}
	}

	// Enforce per-source quota by evicting oldest bulk segments from the same source.
	if b.maxSourceBytes > 0 {
		for b.sourceBytes[meta.SourceID]+size > b.maxSourceBytes {
			idx := b.findOldestVictimLocked("", meta.SourceID, PriorityBulk)
			if idx < 0 {
				b.globalFullNoVictim++
				b.dropped++
				events = append(events, LossEvent{
					TenantID: meta.TenantID,
					SourceID: meta.SourceID,
					Bytes:    size,
					Reason:   "source_quota_no_victim",
					At:       now,
				})
				b.mu.Unlock()
				b.emitLossEvents(events)
				return ErrBufferFullNoVictim
			}
			ev, rErr := b.removeSegmentAtLocked(idx, "evicted_source_quota")
			if rErr != nil {
				b.mu.Unlock()
				b.emitLossEvents(events)
				return rErr
			}
			events = append(events, ev)
		}
	}

	// Enforce global cap and control headroom reserve.
	// Bulk writes must leave ControlReserveRatio headroom available for control events
	// and may only evict bulk segments.
	globalLimit := b.maxBytes
	if meta.Priority != PriorityControl {
		reserve := int64(float64(b.maxBytes) * b.controlReserveRatio)
		if reserve > 0 && reserve < b.maxBytes {
			globalLimit = b.maxBytes - reserve
		}
	}

	for b.totalBytes+size > globalLimit {
		idx := b.findOldestVictimLocked("", "", PriorityBulk)
		if idx < 0 {
			b.globalFullNoVictim++
			b.dropped++
			events = append(events, LossEvent{
				TenantID: meta.TenantID,
				SourceID: meta.SourceID,
				Bytes:    size,
				Reason:   "global_full_no_victim",
				At:       now,
			})
			b.mu.Unlock()
			b.emitLossEvents(events)
			return ErrBufferFullNoVictim
		}
		ev, rErr := b.removeSegmentAtLocked(idx, "evicted_global")
		if rErr != nil {
			b.mu.Unlock()
			b.emitLossEvents(events)
			return rErr
		}
		events = append(events, ev)
	}

	seq := b.nextSeq
	id := formatSegmentID(seq)
	finalPath := filepath.Join(b.dir, id)

	if err := writeFileAtomic(b.dir, finalPath, frame); err != nil {
		b.mu.Unlock()
		b.emitLossEvents(events)
		return fmt.Errorf("sitebuf: write segment %s: %w", id, err)
	}

	b.segments = append(b.segments, segment{
		id:        id,
		seq:       seq,
		size:      size,
		tenantID:  meta.TenantID,
		sourceID:  meta.SourceID,
		priority:  meta.Priority,
		flags:     flags,
		createdAt: now,
	})
	b.totalBytes += size
	b.tenantBytes[meta.TenantID] += size
	b.sourceBytes[meta.SourceID] += size
	b.nextSeq++
	b.updateBackpressureLocked()
	b.mu.Unlock()

	b.emitLossEvents(events)
	return nil
}

// Peek returns the oldest unacknowledged record payload without removing it.
// ZSB1 headers are stripped and gzip payloads are decompressed (capped at MaxItemBytes)
// so downstream gRPC gzip transport never double-compresses.
func (b *DiskBuffer) Peek() (id string, payload []byte, ok bool, err error) {
	id, _, payload, ok, err = b.PeekWithMeta()
	return id, payload, ok, err
}

// PeekWithMeta returns the oldest unacknowledged segment ID, metadata, and
// decoded (decompressed) payload without removing it.
func (b *DiskBuffer) PeekWithMeta() (id string, meta RecordMeta, payload []byte, ok bool, err error) {
	b.mu.Lock()
	if b.closed {
		b.mu.Unlock()
		return "", RecordMeta{}, nil, false, ErrBufferClosed
	}
	if len(b.segments) == 0 {
		b.mu.Unlock()
		return "", RecordMeta{}, nil, false, nil
	}
	head := b.segments[0]
	path := filepath.Join(b.dir, head.id)
	maxItem := b.maxItemBytes
	b.mu.Unlock()

	data, err := os.ReadFile(path)
	if err != nil {
		return "", RecordMeta{}, nil, false, fmt.Errorf("sitebuf: read segment %s: %w", head.id, err)
	}

	meta, flags, _, rawPayload, err := decodeSegment(data)
	if err != nil {
		return head.id, RecordMeta{}, nil, true, fmt.Errorf("%w: %s: %v", ErrCorruptSegment, head.id, err)
	}

	if flags&zsb1FlagGzip != 0 {
		decompressed, err := DecompressGzip(rawPayload, maxItem)
		if err != nil {
			return head.id, meta, nil, true, fmt.Errorf("%w: %s: %v", ErrCorruptSegment, head.id, err)
		}
		rawPayload = decompressed
	}

	return head.id, meta, rawPayload, true, nil
}

// Ack deletes the acknowledged segment after the central gateway confirms receipt.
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
	b.subtractSegmentBytesLocked(seg)
	b.updateBackpressureLocked()
	return nil
}

// Flush drains records in FIFO order using send. Corrupt ZSB1 / poison-pill
// segments are quarantined/skipped with CorruptRecords++ so replay never stalls.
// Transient send errors stop cleanly and leave the failed item unacked on disk.
func (b *DiskBuffer) Flush(ctx context.Context, send func(context.Context, []byte) error) (sent int, err error) {
	if send == nil {
		return 0, ErrNilSendFunc
	}

	start := time.Now()
	defer func() {
		if sent > 0 {
			elapsed := time.Since(start).Seconds()
			if elapsed <= 0 {
				elapsed = 1e-6
			}
			b.mu.Lock()
			b.lastReplayRate = float64(sent) / elapsed
			b.mu.Unlock()
		}
	}()

	for {
		if err := ctx.Err(); err != nil {
			return sent, err
		}

		id, payload, ok, err := b.Peek()
		if err != nil {
			if errors.Is(err, ErrCorruptSegment) {
				b.skipCorruptSegment(id)
				continue
			}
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

// FlushWithRetry drains records using jittered exponential backoff (math/rand/v2)
// on transient send errors. Corrupt segments are skipped with CorruptRecords++.
func (b *DiskBuffer) FlushWithRetry(ctx context.Context, send func(context.Context, []byte) error, retry RetryConfig) (sent int, err error) {
	if send == nil {
		return 0, ErrNilSendFunc
	}

	base := retry.BaseBackoff
	if base <= 0 {
		base = DefaultBaseBackoff
	}
	maxBackoff := retry.MaxBackoff
	if maxBackoff <= 0 {
		maxBackoff = DefaultMaxBackoff
	}
	if maxBackoff < base {
		maxBackoff = base
	}
	maxAttempts := retry.MaxAttempts
	if maxAttempts <= 0 {
		maxAttempts = DefaultMaxAttempts
	}

	retryingSend := func(sendCtx context.Context, payload []byte) error {
		var lastErr error
		backoff := base
		for attempt := 1; attempt <= maxAttempts; attempt++ {
			if err := sendCtx.Err(); err != nil {
				return err
			}
			lastErr = send(sendCtx, payload)
			if lastErr == nil {
				return nil
			}
			if attempt == maxAttempts {
				break
			}
			// Equal jitter in [backoff/2, backoff].
			wait := backoff/2 + time.Duration(rand.Int64N(int64(backoff/2)+1))
			timer := time.NewTimer(wait)
			select {
			case <-sendCtx.Done():
				timer.Stop()
				return sendCtx.Err()
			case <-timer.C:
			}
			backoff *= 2
			if backoff > maxBackoff {
				backoff = maxBackoff
			}
		}
		return lastErr
	}

	return b.Flush(ctx, retryingSend)
}

// IsBackpressured reports whether the buffer is currently in backpressure state.
// Trips true at HighWaterRatio (default 0.80) and clears at LowWaterRatio (default 0.65).
func (b *DiskBuffer) IsBackpressured() bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.backpressured
}

// EvictedCount returns the cumulative number of records evicted since Open.
func (b *DiskBuffer) EvictedCount() uint64 {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.evicted
}

// Stats returns the current buffer depth, byte footprint, WAN telemetry, and loss counters.
func (b *DiskBuffer) Stats() BufferStats {
	b.mu.Lock()
	defer b.mu.Unlock()

	var oldestAge time.Duration
	if len(b.segments) > 0 && !b.segments[0].createdAt.IsZero() {
		oldestAge = time.Since(b.segments[0].createdAt)
		if oldestAge < 0 {
			oldestAge = 0
		}
	}

	tenantCopy := make(map[string]int64, len(b.tenantBytes))
	for k, v := range b.tenantBytes {
		tenantCopy[k] = v
	}
	sourceCopy := make(map[string]int64, len(b.sourceBytes))
	for k, v := range b.sourceBytes {
		sourceCopy[k] = v
	}

	return BufferStats{
		Depth:              len(b.segments),
		TotalBytes:         b.totalBytes,
		OldestRecordAge:    oldestAge,
		ReplayRate:         b.lastReplayRate,
		DroppedRecords:     b.dropped,
		EvictedCount:       b.evicted,
		GlobalFullNoVictim: b.globalFullNoVictim,
		CorruptRecords:     b.corrupt,
		Backpressured:      b.backpressured,
		TenantBytes:        tenantCopy,
		SourceBytes:        sourceCopy,
	}
}

// Close marks the buffer closed so subsequent operations fail fast.
func (b *DiskBuffer) Close() error {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.closed = true
	return nil
}

// CompressGzip compresses data using stdlib compress/gzip.
func CompressGzip(data []byte) ([]byte, error) {
	var buf bytes.Buffer
	gw := gzip.NewWriter(&buf)
	if _, err := gw.Write(data); err != nil {
		_ = gw.Close()
		return nil, err
	}
	if err := gw.Close(); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

// DecompressGzip decompresses gzip-encoded data with a hard upper bound of
// maxBytes (using io.LimitReader(gz, maxBytes+1)) to prevent zip-bomb OOMs.
func DecompressGzip(data []byte, maxBytes int64) ([]byte, error) {
	if maxBytes <= 0 {
		maxBytes = DefaultMaxItemBytes
	}
	gr, err := gzip.NewReader(bytes.NewReader(data))
	if err != nil {
		return nil, err
	}
	defer func() { _ = gr.Close() }()

	out, err := io.ReadAll(io.LimitReader(gr, maxBytes+1))
	if err != nil {
		return nil, err
	}
	if int64(len(out)) > maxBytes {
		return nil, ErrDecompressLimit
	}
	return out, nil
}

func (b *DiskBuffer) skipCorruptSegment(id string) {
	b.mu.Lock()
	idx := -1
	for i, seg := range b.segments {
		if seg.id == id {
			idx = i
			break
		}
	}
	var ev LossEvent
	if idx >= 0 {
		seg := b.segments[idx]
		_ = os.Remove(filepath.Join(b.dir, seg.id))
		b.segments = append(b.segments[:idx], b.segments[idx+1:]...)
		b.subtractSegmentBytesLocked(seg)
		b.corrupt++
		b.dropped++
		b.updateBackpressureLocked()
		ev = LossEvent{
			TenantID:  seg.tenantID,
			SourceID:  seg.sourceID,
			SegmentID: seg.id,
			Bytes:     seg.size,
			Reason:    "corrupt_segment",
			At:        time.Now().UTC(),
		}
	} else {
		b.corrupt++
	}
	b.mu.Unlock()

	if ev.SegmentID != "" {
		b.emitLossEvents([]LossEvent{ev})
	}
}

func (b *DiskBuffer) tenantQuotaLocked(tenantID string) int64 {
	if b.tenantQuotas != nil {
		if capBytes, ok := b.tenantQuotas[tenantID]; ok && capBytes > 0 {
			return capBytes
		}
	}
	return b.maxTenantBytes
}

func (b *DiskBuffer) findOldestVictimLocked(tenantID, sourceID, priority string) int {
	for i, seg := range b.segments {
		if tenantID != "" && seg.tenantID != tenantID {
			continue
		}
		if sourceID != "" && seg.sourceID != sourceID {
			continue
		}
		if priority != "" && seg.priority != priority {
			continue
		}
		return i
	}
	return -1
}

func (b *DiskBuffer) removeSegmentAtLocked(idx int, reason string) (LossEvent, error) {
	seg := b.segments[idx]
	path := filepath.Join(b.dir, seg.id)
	if err := os.Remove(path); err != nil && !errors.Is(err, os.ErrNotExist) {
		return LossEvent{}, fmt.Errorf("sitebuf: evict segment %s: %w", seg.id, err)
	}
	b.segments = append(b.segments[:idx], b.segments[idx+1:]...)
	b.subtractSegmentBytesLocked(seg)
	b.evicted++
	b.dropped++
	b.updateBackpressureLocked()
	return LossEvent{
		TenantID:  seg.tenantID,
		SourceID:  seg.sourceID,
		SegmentID: seg.id,
		Bytes:     seg.size,
		Reason:    reason,
		At:        time.Now().UTC(),
	}, nil
}

func (b *DiskBuffer) subtractSegmentBytesLocked(seg segment) {
	b.totalBytes -= seg.size
	if b.totalBytes < 0 {
		b.totalBytes = 0
	}
	if tb := b.tenantBytes[seg.tenantID] - seg.size; tb > 0 {
		b.tenantBytes[seg.tenantID] = tb
	} else {
		delete(b.tenantBytes, seg.tenantID)
	}
	if sb := b.sourceBytes[seg.sourceID] - seg.size; sb > 0 {
		b.sourceBytes[seg.sourceID] = sb
	} else {
		delete(b.sourceBytes, seg.sourceID)
	}
}

func (b *DiskBuffer) updateBackpressureLocked() {
	if b.maxBytes <= 0 {
		b.backpressured = false
		return
	}
	ratio := float64(b.totalBytes) / float64(b.maxBytes)
	if !b.backpressured && ratio >= b.highWaterRatio {
		b.backpressured = true
	} else if b.backpressured && ratio <= b.lowWaterRatio {
		b.backpressured = false
	}
}

func (b *DiskBuffer) emitLossEvents(events []LossEvent) {
	if b.onLossAudit == nil || len(events) == 0 {
		return
	}
	for _, ev := range events {
		b.onLossAudit(ev)
	}
}

func normalizeMeta(meta RecordMeta) RecordMeta {
	meta.TenantID = strings.TrimSpace(meta.TenantID)
	if meta.TenantID == "" {
		meta.TenantID = LegacyTenantID
	}
	meta.SourceID = strings.TrimSpace(meta.SourceID)
	if meta.SourceID == "" {
		meta.SourceID = DefaultSourceID
	}
	if strings.EqualFold(strings.TrimSpace(meta.Priority), PriorityControl) {
		meta.Priority = PriorityControl
	} else {
		meta.Priority = PriorityBulk
	}
	return meta
}

func encodeZSB1(meta RecordMeta, flags byte, ts time.Time, payload []byte) ([]byte, error) {
	if len(meta.TenantID) > zsb1MaxMetaLen || len(meta.SourceID) > zsb1MaxMetaLen {
		return nil, fmt.Errorf("sitebuf: metadata length exceeds %d bytes", zsb1MaxMetaLen)
	}
	totalLen := zsb1FixedPrefix + 2 + len(meta.TenantID) + 2 + len(meta.SourceID) + 4 + len(payload)
	out := make([]byte, totalLen)
	copy(out[0:4], zsb1Magic)
	out[4] = zsb1Version
	out[5] = flags
	// out[6:8] reserved = 0
	binary.BigEndian.PutUint64(out[8:16], uint64(ts.UnixNano()))

	off := zsb1FixedPrefix
	binary.BigEndian.PutUint16(out[off:off+2], uint16(len(meta.TenantID)))
	off += 2
	copy(out[off:off+len(meta.TenantID)], meta.TenantID)
	off += len(meta.TenantID)

	binary.BigEndian.PutUint16(out[off:off+2], uint16(len(meta.SourceID)))
	off += 2
	copy(out[off:off+len(meta.SourceID)], meta.SourceID)
	off += len(meta.SourceID)

	crc := crc32.ChecksumIEEE(payload)
	binary.BigEndian.PutUint32(out[off:off+4], crc)
	off += 4
	copy(out[off:], payload)
	return out, nil
}

func decodeSegment(data []byte) (meta RecordMeta, flags byte, ts time.Time, payload []byte, err error) {
	if len(data) < 4 || !bytes.Equal(data[0:4], zsb1Magic) {
		// Legacy headerless .rec fallback.
		return RecordMeta{
			TenantID: LegacyTenantID,
			SourceID: LegacySourceID,
			Priority: PriorityBulk,
		}, 0, time.Time{}, data, nil
	}

	if len(data) < zsb1FixedPrefix+8 {
		return RecordMeta{}, 0, time.Time{}, nil, errors.New("truncated ZSB1 header")
	}
	if data[4] != zsb1Version {
		return RecordMeta{}, 0, time.Time{}, nil, fmt.Errorf("unsupported ZSB1 version %d", data[4])
	}
	flags = data[5]
	unixNano := int64(binary.BigEndian.Uint64(data[8:16]))
	ts = time.Unix(0, unixNano).UTC()

	off := zsb1FixedPrefix
	if off+2 > len(data) {
		return RecordMeta{}, 0, time.Time{}, nil, errors.New("truncated tenant length")
	}
	tLen := int(binary.BigEndian.Uint16(data[off : off+2]))
	off += 2
	if off+tLen > len(data) {
		return RecordMeta{}, 0, time.Time{}, nil, errors.New("truncated tenant bytes")
	}
	tenantID := string(data[off : off+tLen])
	off += tLen

	if off+2 > len(data) {
		return RecordMeta{}, 0, time.Time{}, nil, errors.New("truncated source length")
	}
	sLen := int(binary.BigEndian.Uint16(data[off : off+2]))
	off += 2
	if off+sLen > len(data) {
		return RecordMeta{}, 0, time.Time{}, nil, errors.New("truncated source bytes")
	}
	sourceID := string(data[off : off+sLen])
	off += sLen

	if off+4 > len(data) {
		return RecordMeta{}, 0, time.Time{}, nil, errors.New("truncated payload crc32")
	}
	wantCRC := binary.BigEndian.Uint32(data[off : off+4])
	off += 4

	payload = data[off:]
	if gotCRC := crc32.ChecksumIEEE(payload); gotCRC != wantCRC {
		return RecordMeta{}, 0, time.Time{}, nil, fmt.Errorf("crc32 mismatch: got %08x want %08x", gotCRC, wantCRC)
	}

	priority := PriorityBulk
	if flags&zsb1FlagControl != 0 {
		priority = PriorityControl
	}
	return RecordMeta{
		TenantID: tenantID,
		SourceID: sourceID,
		Priority: priority,
	}, flags, ts, payload, nil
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

// writeFileAtomic writes data to a temporary file, calls tmp.Sync(), closes it,
// and atomically renames it into place. On Unix/Linux, a best-effort parent-dir
// fsync ensures directory entry durability across power loss.
// Note on mutex scope: callers hold DiskBuffer.mu across writeFileAtomic to
// serialize nextSeq assignment and FIFO eviction ordering; moving tmp.Sync()
// outside the lock would require reservation slots and two-phase visibility.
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
	if runtime.GOOS != "windows" {
		if d, err := os.Open(dir); err == nil {
			_ = d.Sync()
			_ = d.Close()
		}
	}
	cleanup = false
	return nil
}
