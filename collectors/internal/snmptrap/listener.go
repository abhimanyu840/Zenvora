package snmptrap

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"log"
	"net"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/abhimanyu840/Zenvora/collectors/internal/ratelimit"
	"github.com/abhimanyu840/Zenvora/collectors/internal/sitebuf"
	"github.com/abhimanyu840/Zenvora/collectors/internal/universalpack"
	ingestv1 "github.com/abhimanyu840/Zenvora/proto/gen/go/zenvora/ingest/v1"
	"github.com/gosnmp/gosnmp"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/timestamppb"
)

const (
	// DefaultAddr is the standard privileged SNMP trap UDP port.
	DefaultAddr = ":162"
	// DefaultMaxPacketBytes caps accepted trap payload size (64 KiB - 1).
	DefaultMaxPacketBytes = 65535
	// DefaultPerSourceRPS is the default per-source IP trap rate limit.
	DefaultPerSourceRPS = 50.0
	// DefaultPerSourceBurst is the default per-source IP trap burst capacity.
	DefaultPerSourceBurst = 100
	// DefaultQueueDepth is the default bounded internal trap queue depth.
	DefaultQueueDepth = 1024
	// DefaultDedupWindow is the default window for aggregating repeated occurrences.
	DefaultDedupWindow = 60 * time.Second
	// DefaultTransportDupWindow is the default window for suppressing exact transport duplicates.
	DefaultTransportDupWindow = 2 * time.Second
	// DefaultDedupFlushInterval is the default periodic flush interval for pending dedup entries.
	DefaultDedupFlushInterval = 5 * time.Second
	// DefaultMaxDedupEntries hard-caps pending dedup and transport-dup table size.
	DefaultMaxDedupEntries = 10000

	snmpTrapOIDPrefix = "1.3.6.1.6.3.1.1.4.1.0"
	sysUpTimeOID      = "1.3.6.1.2.1.1.3.0"
)

// [HUMAN REVIEW] SNMP Trap listener security & resource bounds:
// 1. UDP packet size is hard-capped at MaxPacketBytes (default 65535).
// 2. Clear/recovery traps (l.clears[trapOID]) are checked BEFORE rate limiting so
//    recovery state transitions are never dropped by token buckets (D-55-05).
// 3. Per-source IP token-bucket rate limiting (ratelimit.TargetLimiter) drops
//    non-clear trap storms before queue/disk allocation.
// 4. Internal worker queue is bounded (QueueDepth) and dedup/transport-dup maps are
//    hard-capped (MaxDedupEntries); excess traps are dropped and counted (never OOM).
// 5. TenantId is derived strictly from Config.TenantID (collector site identity),
//    never from untrusted SNMP trap varbinds or community strings.

// Config configures a bounded SNMP Trap listener.
type Config struct {
	Addr               string
	TenantID           string
	SiteID             string
	MaxPacketBytes     int
	PerSourceRPS       float64
	PerSourceBurst     int
	QueueDepth         int
	DedupWindow        time.Duration
	TransportDupWindow time.Duration
	DedupFlushInterval time.Duration
	MaxDedupEntries    int
	Mappings           []universalpack.TrapMapping
	Buffer             *sitebuf.DiskBuffer
	OnEnvelope         func(*ingestv1.Envelope)
}

// Stats holds atomic self-observability counters for the trap listener.
type Stats struct {
	Received                      atomic.Uint64
	DroppedRateLimit              atomic.Uint64
	DroppedQueue                  atomic.Uint64
	DroppedOversize               atomic.Uint64
	Enqueued                      atomic.Uint64
	EnqueueErrors                 atomic.Uint64
	TransportDuplicatesSuppressed atomic.Uint64
	RepeatedOccurrencesAggregated atomic.Uint64
	ClearBypassed                 atomic.Uint64
	DedupFlushed                  atomic.Uint64
}

type trapItem struct {
	packet  *gosnmp.SnmpPacket
	addr    *net.UDPAddr
	recvAt  time.Time
	trapOID string
	isClear bool
}

type dedupEntry struct {
	dedupKey        string
	baseKey         string
	eventType       string
	severity        string
	trapOID         string
	src             string
	firstSeen       time.Time
	lastSeen        time.Time
	occurrenceCount uint64
}

// Listener receives unsolicited SNMP traps, maps OIDs via universalpack.TrapMapping,
// separates transport duplicates from repeated occurrences, bypasses suppression for
// clear/recovery transitions, and enqueues EventBatch envelopes into sitebuf.DiskBuffer.
type Listener struct {
	cfg      Config
	limiter  *ratelimit.TargetLimiter
	mappings map[string]universalpack.TrapMapping
	clears   map[string]universalpack.TrapMapping
	queue    chan trapItem
	stats    Stats
	eventSeq atomic.Uint64

	dedupMu       sync.Mutex
	dedup         map[string]*dedupEntry
	transportSeen map[string]time.Time

	mu      sync.Mutex
	tl      *gosnmp.TrapListener
	started bool
	closed  bool
	wg      sync.WaitGroup
}

// NewListener constructs a bounded SNMP Trap listener.
func NewListener(cfg Config) (*Listener, error) {
	if strings.TrimSpace(cfg.Addr) == "" {
		cfg.Addr = DefaultAddr
	}
	if strings.TrimSpace(cfg.TenantID) == "" {
		return nil, errors.New("snmptrap: TenantID is required")
	}
	if cfg.MaxPacketBytes <= 0 {
		cfg.MaxPacketBytes = DefaultMaxPacketBytes
	}
	if cfg.PerSourceRPS <= 0 {
		cfg.PerSourceRPS = DefaultPerSourceRPS
	}
	if cfg.PerSourceBurst <= 0 {
		cfg.PerSourceBurst = DefaultPerSourceBurst
	}
	if cfg.QueueDepth <= 0 {
		cfg.QueueDepth = DefaultQueueDepth
	}
	if cfg.DedupWindow <= 0 {
		cfg.DedupWindow = DefaultDedupWindow
	}
	if cfg.TransportDupWindow <= 0 {
		cfg.TransportDupWindow = DefaultTransportDupWindow
	}
	if cfg.DedupFlushInterval <= 0 {
		cfg.DedupFlushInterval = DefaultDedupFlushInterval
	}
	if cfg.MaxDedupEntries <= 0 {
		cfg.MaxDedupEntries = DefaultMaxDedupEntries
	}

	mappings := make(map[string]universalpack.TrapMapping, len(cfg.Mappings))
	clears := make(map[string]universalpack.TrapMapping, len(cfg.Mappings))
	for _, m := range cfg.Mappings {
		if m.TrapOID != "" {
			mappings[strings.TrimPrefix(m.TrapOID, ".")] = m
		}
		if m.ClearOID != "" {
			clears[strings.TrimPrefix(m.ClearOID, ".")] = m
		}
	}

	return &Listener{
		cfg:           cfg,
		limiter:       ratelimit.NewTargetLimiter(cfg.PerSourceRPS, cfg.PerSourceBurst, 100*time.Millisecond, 5*time.Second),
		mappings:      mappings,
		clears:        clears,
		queue:         make(chan trapItem, cfg.QueueDepth),
		dedup:         make(map[string]*dedupEntry),
		transportSeen: make(map[string]time.Time),
	}, nil
}

// Stats returns a pointer to the listener's atomic counters.
func (l *Listener) Stats() *Stats {
	return &l.stats
}

// Start begins listening for SNMP traps and processing them until ctx is canceled or Close is called.
func (l *Listener) Start(ctx context.Context) error {
	l.mu.Lock()
	if l.closed {
		l.mu.Unlock()
		return errors.New("snmptrap: listener is closed")
	}
	if l.started {
		l.mu.Unlock()
		return errors.New("snmptrap: listener already started")
	}
	l.started = true

	tl := gosnmp.NewTrapListener()
	tl.OnNewTrap = l.handleTrap
	tl.Params = gosnmp.Default
	l.tl = tl
	l.mu.Unlock()

	l.wg.Add(1)
	go func() {
		defer l.wg.Done()
		l.worker(ctx)
	}()

	errCh := make(chan error, 1)
	go func() {
		errCh <- tl.Listen(l.cfg.Addr)
	}()

	select {
	case <-ctx.Done():
		_ = l.Close()
		return ctx.Err()
	case err := <-errCh:
		_ = l.Close()
		return err
	}
}

// Close stops the trap listener and waits for the worker goroutine to drain and flush pending dedup entries.
func (l *Listener) Close() error {
	l.mu.Lock()
	if l.closed {
		l.mu.Unlock()
		return nil
	}
	l.closed = true
	tl := l.tl
	l.mu.Unlock()

	if tl != nil {
		tl.Close()
	}
	close(l.queue)
	l.wg.Wait()
	return nil
}

func (l *Listener) handleTrap(packet *gosnmp.SnmpPacket, addr *net.UDPAddr) {
	l.stats.Received.Add(1)
	if packet == nil {
		return
	}

	// Approximate packet size check via varbind count/values to guard against oversized payloads.
	approxBytes := 64
	for _, v := range packet.Variables {
		approxBytes += len(v.Name) + 16
		if b, ok := v.Value.([]byte); ok {
			approxBytes += len(b)
		} else if s, ok := v.Value.(string); ok {
			approxBytes += len(s)
		}
	}
	if approxBytes > l.cfg.MaxPacketBytes {
		l.stats.DroppedOversize.Add(1)
		return
	}

	srcIP := "unknown"
	if addr != nil && addr.IP != nil {
		srcIP = addr.IP.String()
	}

	// [HUMAN REVIEW] Check clear/recovery OIDs BEFORE rate limiting so recovery transitions
	// are never dropped by per-source token buckets during trap storms (D-55-05).
	trapOID := extractTrapOID(packet)
	_, isClear := l.clears[trapOID]
	if !isClear && !l.limiter.Allow(srcIP) {
		l.stats.DroppedRateLimit.Add(1)
		return
	}

	select {
	case l.queue <- trapItem{packet: packet, addr: addr, recvAt: time.Now().UTC(), trapOID: trapOID, isClear: isClear}:
	default:
		l.stats.DroppedQueue.Add(1)
	}
}

func (l *Listener) worker(ctx context.Context) {
	ticker := time.NewTicker(l.cfg.DedupFlushInterval)
	defer ticker.Stop()

	for {
		select {
		case <-ctx.Done():
			l.flushDedup(time.Now().UTC(), true)
			return
		case <-ticker.C:
			l.flushDedup(time.Now().UTC(), false)
		case item, ok := <-l.queue:
			if !ok {
				l.flushDedup(time.Now().UTC(), true)
				return
			}
			l.processTrap(item)
		}
	}
}

func (l *Listener) processTrap(item trapItem) {
	trapOID := item.trapOID
	if trapOID == "" {
		trapOID = extractTrapOID(item.packet)
	}
	eventType := "snmp_trap"
	severity := "info"
	isClear := item.isClear

	if m, ok := l.clears[trapOID]; ok {
		eventType = m.EventType
		severity = "cleared"
		isClear = true
	} else if m, ok := l.mappings[trapOID]; ok {
		eventType = m.EventType
		if m.Severity != "" {
			severity = m.Severity
		}
	}

	src := "unknown"
	if item.addr != nil && item.addr.IP != nil {
		src = item.addr.IP.String()
	}

	normVars := normalizeVarbinds(item.packet.Variables)
	baseKey := buildBaseKey(l.cfg.TenantID, src, eventType, normVars)
	dedupKey := buildDedupKey(l.cfg.TenantID, src, trapOID, severity, normVars)

	// Clear/recovery traps bypass transport-dup suppression and aggregation completely:
	// immediately flush any pending entry matching this source+eventType, then emit clear now.
	if isClear {
		pending := l.drainMatchingLocked(func(e *dedupEntry) bool {
			return e.src == src && e.eventType == eventType
		})
		for _, p := range pending {
			l.emitEntry(p)
		}
		l.stats.ClearBypassed.Add(1)
		l.emitEntry(&dedupEntry{
			dedupKey:        dedupKey,
			baseKey:         baseKey,
			eventType:       eventType,
			severity:        severity,
			trapOID:         trapOID,
			src:             src,
			firstSeen:       item.recvAt,
			lastSeen:        item.recvAt,
			occurrenceCount: 1,
		})
		return
	}

	fp := transportFingerprint(src, item.packet, normVars)
	var toFlush []*dedupEntry

	l.dedupMu.Lock()

	// Transport-duplicate detection within TransportDupWindow (does not inflate occurrence_count).
	l.pruneTransportSeenLocked(item.recvAt)
	if lastAt, exists := l.transportSeen[fp]; exists && item.recvAt.Sub(lastAt) <= l.cfg.TransportDupWindow {
		l.dedupMu.Unlock()
		l.stats.TransportDuplicatesSuppressed.Add(1)
		return
	}
	if len(l.transportSeen) >= l.cfg.MaxDedupEntries {
		l.evictOldestTransportLocked()
	}
	l.transportSeen[fp] = item.recvAt

	// Check for severity transition on same (tenant, source, eventType, normalized varbinds).
	for k, e := range l.dedup {
		if e.baseKey == baseKey && e.severity != severity {
			toFlush = append(toFlush, e)
			delete(l.dedup, k)
		}
	}

	if existing, ok := l.dedup[dedupKey]; ok && item.recvAt.Sub(existing.firstSeen) <= l.cfg.DedupWindow {
		existing.occurrenceCount++
		if item.recvAt.After(existing.lastSeen) {
			existing.lastSeen = item.recvAt
		}
		if item.recvAt.Before(existing.firstSeen) {
			existing.firstSeen = item.recvAt
		}
		l.dedupMu.Unlock()
		l.stats.RepeatedOccurrencesAggregated.Add(1)
		for _, p := range toFlush {
			l.emitEntry(p)
		}
		return
	}

	if old, ok := l.dedup[dedupKey]; ok {
		toFlush = append(toFlush, old)
		delete(l.dedup, dedupKey)
	}

	// Enforce bounded dedup map by flushing the oldest entry before eviction.
	if len(l.dedup) >= l.cfg.MaxDedupEntries {
		var oldestKey string
		var oldest *dedupEntry
		for k, e := range l.dedup {
			if oldest == nil || e.lastSeen.Before(oldest.lastSeen) {
				oldestKey = k
				oldest = e
			}
		}
		if oldest != nil {
			delete(l.dedup, oldestKey)
			toFlush = append(toFlush, oldest)
		}
	}

	l.dedup[dedupKey] = &dedupEntry{
		dedupKey:        dedupKey,
		baseKey:         baseKey,
		eventType:       eventType,
		severity:        severity,
		trapOID:         trapOID,
		src:             src,
		firstSeen:       item.recvAt,
		lastSeen:        item.recvAt,
		occurrenceCount: 1,
	}
	l.dedupMu.Unlock()

	for _, p := range toFlush {
		l.emitEntry(p)
	}
}

func (l *Listener) drainMatchingLocked(match func(*dedupEntry) bool) []*dedupEntry {
	l.dedupMu.Lock()
	defer l.dedupMu.Unlock()
	var out []*dedupEntry
	for k, e := range l.dedup {
		if match(e) {
			out = append(out, e)
			delete(l.dedup, k)
		}
	}
	return out
}

func (l *Listener) flushDedup(now time.Time, forceAll bool) {
	l.dedupMu.Lock()
	var out []*dedupEntry
	for k, e := range l.dedup {
		if forceAll || now.Sub(e.firstSeen) >= l.cfg.DedupWindow || now.Sub(e.lastSeen) >= l.cfg.DedupFlushInterval {
			out = append(out, e)
			delete(l.dedup, k)
		}
	}
	l.pruneTransportSeenLocked(now)
	l.dedupMu.Unlock()

	for _, e := range out {
		l.emitEntry(e)
	}
}

func (l *Listener) pruneTransportSeenLocked(now time.Time) {
	for k, ts := range l.transportSeen {
		if now.Sub(ts) > l.cfg.TransportDupWindow {
			delete(l.transportSeen, k)
		}
	}
}

func (l *Listener) evictOldestTransportLocked() {
	var oldestKey string
	var oldestTS time.Time
	first := true
	for k, ts := range l.transportSeen {
		if first || ts.Before(oldestTS) {
			oldestKey = k
			oldestTS = ts
			first = false
		}
	}
	if !first {
		delete(l.transportSeen, oldestKey)
	}
}

func (l *Listener) emitEntry(e *dedupEntry) {
	l.stats.DedupFlushed.Add(1)
	seq := l.eventSeq.Add(1)

	attrs := map[string]string{
		"trap_oid":         e.trapOID,
		"source":           e.src,
		"site_id":          l.cfg.SiteID,
		"dedup_key":        e.dedupKey,
		"occurrence_count": strconv.FormatUint(e.occurrenceCount, 10),
		"first_seen":       e.firstSeen.UTC().Format(time.RFC3339Nano),
		"last_seen":        e.lastSeen.UTC().Format(time.RFC3339Nano),
	}

	rec := &ingestv1.EventRecord{
		EventId:    fmt.Sprintf("trap-%s-%d", shortHash(e.dedupKey), seq),
		Timestamp:  timestamppb.New(e.lastSeen),
		Source:     e.src,
		EventType:  e.eventType,
		Severity:   e.severity,
		Summary:    fmt.Sprintf("SNMP trap %s from %s", e.trapOID, e.src),
		Attributes: attrs,
	}

	// [HUMAN REVIEW] TenantId is strictly derived from collector site identity (Config.TenantID).
	env := &ingestv1.Envelope{
		TenantId:      l.cfg.TenantID,
		HostId:        e.src,
		SchemaVersion: 1,
		SentAt:        timestamppb.New(e.lastSeen),
		Payload: &ingestv1.Envelope_Events{
			Events: &ingestv1.EventBatch{
				Events: []*ingestv1.EventRecord{rec},
			},
		},
	}

	if l.cfg.Buffer != nil {
		raw, err := proto.Marshal(env)
		if err != nil {
			log.Printf("snmptrap: marshal envelope failed for %s: %v", e.trapOID, err)
			l.stats.EnqueueErrors.Add(1)
		} else {
			meta := sitebuf.RecordMeta{
				TenantID: l.cfg.TenantID,
				SourceID: e.src,
				Priority: sitebuf.PriorityControl,
			}
			if err := l.cfg.Buffer.EnqueueWithMeta(meta, raw); err != nil {
				log.Printf("snmptrap: sitebuf EnqueueWithMeta failed for %s (source=%s): %v", e.trapOID, e.src, err)
				l.stats.EnqueueErrors.Add(1)
			} else {
				l.stats.Enqueued.Add(1)
			}
		}
	} else {
		l.stats.Enqueued.Add(1)
	}

	if l.cfg.OnEnvelope != nil {
		l.cfg.OnEnvelope(env)
	}
}

func normalizeVarbinds(vars []gosnmp.SnmpPDU) string {
	if len(vars) == 0 {
		return ""
	}
	parts := make([]string, 0, len(vars))
	for _, v := range vars {
		oid := strings.TrimPrefix(v.Name, ".")
		// Exclude volatile sysUpTime and snmpTrapOID from normalized varbinds.
		if oid == sysUpTimeOID || oid == snmpTrapOIDPrefix {
			continue
		}
		parts = append(parts, fmt.Sprintf("%s=%s", oid, formatPDUValue(v.Value)))
	}
	sort.Strings(parts)
	return strings.Join(parts, "|")
}

func formatPDUValue(val any) string {
	switch v := val.(type) {
	case nil:
		return ""
	case string:
		return v
	case []byte:
		return string(v)
	default:
		return fmt.Sprintf("%v", v)
	}
}

func buildBaseKey(tenantID, srcIP, eventType, normVars string) string {
	raw := tenantID + "\x00" + srcIP + "\x00" + eventType + "\x00" + normVars
	return shortHash(raw)
}

func buildDedupKey(tenantID, srcIP, trapOID, severity, normVars string) string {
	raw := tenantID + "\x00" + srcIP + "\x00" + trapOID + "\x00" + severity + "\x00" + normVars
	return shortHash(raw)
}

// transportFingerprint computes a SHA-256 fingerprint from normalized packet fields
// (srcIP, version, requestID, and canonical sorted varbinds), since *gosnmp.SnmpPacket
// does not expose raw UDP bytes.
func transportFingerprint(srcIP string, packet *gosnmp.SnmpPacket, normVars string) string {
	h := sha256.New()
	_, _ = h.Write([]byte(srcIP))
	_, _ = h.Write([]byte{0})
	_, _ = h.Write([]byte(strconv.Itoa(int(packet.Version))))
	_, _ = h.Write([]byte{0})
	_, _ = h.Write([]byte(strconv.FormatUint(uint64(packet.RequestID), 10)))
	_, _ = h.Write([]byte{0})
	_, _ = h.Write([]byte(normVars))
	return hex.EncodeToString(h.Sum(nil))
}

func shortHash(s string) string {
	sum := sha256.Sum256([]byte(s))
	return hex.EncodeToString(sum[:8])
}

func extractTrapOID(packet *gosnmp.SnmpPacket) string {
	for _, v := range packet.Variables {
		name := strings.TrimPrefix(v.Name, ".")
		if name == snmpTrapOIDPrefix {
			switch val := v.Value.(type) {
			case string:
				return strings.TrimPrefix(val, ".")
			case []byte:
				return strings.TrimPrefix(string(val), ".")
			}
		}
	}
	if packet.Enterprise != "" {
		return strings.TrimPrefix(packet.Enterprise, ".")
	}
	return "unknown"
}
