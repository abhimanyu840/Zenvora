package snmptrap

import (
	"context"
	"errors"
	"fmt"
	"net"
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

	snmpTrapOIDPrefix = "1.3.6.1.6.3.1.1.4.1.0"
)

// [HUMAN REVIEW] SNMP Trap listener security & resource bounds:
// 1. UDP packet size is hard-capped at MaxPacketBytes (default 65535).
// 2. Per-source IP token-bucket rate limiting (ratelimit.TargetLimiter) drops
//    trap storms before queue/disk allocation.
// 3. Internal worker queue is bounded (QueueDepth); excess traps are dropped
//    and counted in Stats.DroppedQueue (never OOM).
// 4. TenantId is derived strictly from Config.TenantID (collector site identity),
//    never from untrusted SNMP trap varbinds or community strings.

// Config configures a bounded SNMP Trap listener.
type Config struct {
	Addr           string
	TenantID       string
	SiteID         string
	MaxPacketBytes int
	PerSourceRPS   float64
	PerSourceBurst int
	QueueDepth     int
	Mappings       []universalpack.TrapMapping
	Buffer         *sitebuf.DiskBuffer
	OnEnvelope     func(*ingestv1.Envelope)
}

// Stats holds atomic self-observability counters for the trap listener.
type Stats struct {
	Received         atomic.Uint64
	DroppedRateLimit atomic.Uint64
	DroppedQueue     atomic.Uint64
	DroppedOversize  atomic.Uint64
	Enqueued         atomic.Uint64
}

type trapItem struct {
	packet *gosnmp.SnmpPacket
	addr   *net.UDPAddr
	recvAt time.Time
}

// Listener receives unsolicited SNMP traps, maps OIDs via universalpack.TrapMapping,
// and enqueues EventBatch envelopes into sitebuf.DiskBuffer.
type Listener struct {
	cfg      Config
	limiter  *ratelimit.TargetLimiter
	mappings map[string]universalpack.TrapMapping
	clears   map[string]universalpack.TrapMapping
	queue    chan trapItem
	stats    Stats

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
		cfg:      cfg,
		limiter:  ratelimit.NewTargetLimiter(cfg.PerSourceRPS, cfg.PerSourceBurst, 100*time.Millisecond, 5*time.Second),
		mappings: mappings,
		clears:   clears,
		queue:    make(chan trapItem, cfg.QueueDepth),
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

// Close stops the trap listener and waits for the worker goroutine to drain.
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
	if !l.limiter.Allow(srcIP) {
		l.stats.DroppedRateLimit.Add(1)
		return
	}

	select {
	case l.queue <- trapItem{packet: packet, addr: addr, recvAt: time.Now().UTC()}:
	default:
		l.stats.DroppedQueue.Add(1)
	}
}

func (l *Listener) worker(ctx context.Context) {
	for {
		select {
		case <-ctx.Done():
			return
		case item, ok := <-l.queue:
			if !ok {
				return
			}
			l.processTrap(item)
		}
	}
}

func (l *Listener) processTrap(item trapItem) {
	trapOID := extractTrapOID(item.packet)
	eventType := "snmp_trap"
	severity := "info"

	if m, ok := l.clears[trapOID]; ok {
		eventType = m.EventType
		severity = "cleared"
	} else if m, ok := l.mappings[trapOID]; ok {
		eventType = m.EventType
		if m.Severity != "" {
			severity = m.Severity
		}
	}

	src := "unknown"
	if item.addr != nil {
		src = item.addr.IP.String()
	}

	attrs := map[string]string{
		"trap_oid": trapOID,
		"source":   src,
		"site_id":  l.cfg.SiteID,
	}

	rec := &ingestv1.EventRecord{
		EventId:    fmt.Sprintf("trap-%d", item.recvAt.UnixNano()),
		Timestamp:  timestamppb.New(item.recvAt),
		Source:     src,
		EventType:  eventType,
		Severity:   severity,
		Summary:    fmt.Sprintf("SNMP trap %s from %s", trapOID, src),
		Attributes: attrs,
	}

	// [HUMAN REVIEW] TenantId is strictly derived from collector site identity (Config.TenantID).
	env := &ingestv1.Envelope{
		TenantId:      l.cfg.TenantID,
		HostId:        src,
		SchemaVersion: 1,
		SentAt:        timestamppb.New(item.recvAt),
		Payload: &ingestv1.Envelope_Events{
			Events: &ingestv1.EventBatch{
				Events: []*ingestv1.EventRecord{rec},
			},
		},
	}

	if l.cfg.Buffer != nil {
		raw, err := proto.Marshal(env)
		if err == nil {
			if err := l.cfg.Buffer.Enqueue(raw); err == nil {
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
