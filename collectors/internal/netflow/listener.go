package netflow

import (
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"net"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/abhimanyu840/Zenvora/collectors/internal/ratelimit"
)

const (
	// DefaultAddr is the standard NetFlow/IPFIX UDP port.
	DefaultAddr = ":2055"
	// DefaultMaxPacketBytes caps accepted UDP payload size (64 KiB - 1).
	DefaultMaxPacketBytes = 65535
	// DefaultQueueDepth is the bounded internal packet queue depth.
	DefaultQueueDepth = 4096
	// DefaultPerSourceRPS is the default per-exporter IP rate limit.
	DefaultPerSourceRPS = 1000.0
	// DefaultPerSourceBurst is the default per-exporter IP burst capacity.
	DefaultPerSourceBurst = 2000
)

// [HUMAN REVIEW] NetFlow/IPFIX/sFlow listener security & resource bounds:
// 1. UDP packet size is hard-capped at MaxPacketBytes (default 65535).
// 2. Per-exporter IP token-bucket rate limiting (ratelimit.TargetLimiter) drops
//    packet floods before queue/decoder allocation.
// 3. Internal worker queue is bounded (QueueDepth = 4096); excess packets are
//    dropped (drop-newest) and counted in Stats.DroppedQueue (never OOM).
// 4. TenantID and SiteID are derived strictly from Config.TenantID / Config.SiteID,
//    never from untrusted packet payloads.

// Config configures a bounded passive NetFlow/IPFIX/sFlow UDP listener.
type Config struct {
	Addr                    string
	TenantID                string
	SiteID                  string
	MaxPacketBytes          int
	PerSourceRPS            float64
	PerSourceBurst          int
	QueueDepth              int
	MaxTemplates            int
	TemplateTTL             time.Duration
	Aggregator              AggregatorConfig
	RawMode                 RawFlowMode
	RawSampleRate           uint64
	MaxOverflowRawPerWindow uint64
	LateTolerance           time.Duration
	OnRawFlow               func(FlowRecord)
	OnFlush                 func([]AggregatedFlow)
}

// Stats holds atomic self-observability counters for the flow listener.
type Stats struct {
	Received         atomic.Uint64
	DroppedRateLimit atomic.Uint64
	DroppedQueue     atomic.Uint64
	DroppedOversize  atomic.Uint64
	DecodeErrors     atomic.Uint64
	Enqueued         atomic.Uint64
}

type packetItem struct {
	payload    []byte
	exporterIP string
	recvAt     time.Time
}

// Listener receives NetFlow v5/v9, IPFIX, and sFlow v5 UDP packets, decodes them
// using bounded template caches, and aggregates them in flowagg.
type Listener struct {
	cfg     Config
	limiter *ratelimit.TargetLimiter
	cache   *TemplateCache
	agg     *Aggregator
	queue   chan packetItem
	stats   Stats

	mu      sync.Mutex
	conn    net.PacketConn
	started bool
	closed  bool
	cancel  context.CancelFunc
	wg      sync.WaitGroup
}

// NewListener constructs a bounded passive flow listener.
func NewListener(cfg Config) (*Listener, error) {
	if strings.TrimSpace(cfg.Addr) == "" {
		cfg.Addr = DefaultAddr
	}
	if strings.TrimSpace(cfg.TenantID) == "" {
		return nil, errors.New("netflow: TenantID is required")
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

	aggCfg := cfg.Aggregator
	if aggCfg.RawMode == "" && cfg.RawMode != "" {
		aggCfg.RawMode = cfg.RawMode
	}
	if aggCfg.RawSampleRate == 0 && cfg.RawSampleRate > 0 {
		aggCfg.RawSampleRate = cfg.RawSampleRate
	}
	if aggCfg.MaxOverflowRawPerWindow == 0 && cfg.MaxOverflowRawPerWindow > 0 {
		aggCfg.MaxOverflowRawPerWindow = cfg.MaxOverflowRawPerWindow
	}
	if aggCfg.LateTolerance <= 0 && cfg.LateTolerance > 0 {
		aggCfg.LateTolerance = cfg.LateTolerance
	}
	if aggCfg.OnRawFlow == nil && cfg.OnRawFlow != nil {
		aggCfg.OnRawFlow = cfg.OnRawFlow
	}

	return &Listener{
		cfg:     cfg,
		limiter: ratelimit.NewTargetLimiter(cfg.PerSourceRPS, cfg.PerSourceBurst, 100*time.Millisecond, 5*time.Second),
		cache:   NewTemplateCache(cfg.MaxTemplates, cfg.TemplateTTL),
		agg:     NewAggregator(aggCfg),
		queue:   make(chan packetItem, cfg.QueueDepth),
	}, nil
}

// Start binds the UDP socket and begins reading, decoding, and flushing flows.
func (l *Listener) Start(ctx context.Context) error {
	l.mu.Lock()
	if l.closed {
		l.mu.Unlock()
		return errors.New("netflow: listener is closed")
	}
	if l.started {
		l.mu.Unlock()
		return errors.New("netflow: listener already started")
	}

	pc, err := net.ListenPacket("udp", l.cfg.Addr)
	if err != nil {
		l.mu.Unlock()
		return fmt.Errorf("netflow: listen %s: %w", l.cfg.Addr, err)
	}
	l.conn = pc
	l.started = true
	runCtx, cancel := context.WithCancel(ctx)
	l.cancel = cancel
	l.mu.Unlock()

	l.wg.Add(3)
	go l.readLoop(runCtx, pc)
	go l.workerLoop(runCtx)
	go l.flushLoop(runCtx)

	return nil
}

// Addr returns the bound local address, or empty string if not started.
func (l *Listener) Addr() string {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.conn == nil {
		return ""
	}
	return l.conn.LocalAddr().String()
}

// Close stops the listener and waits for worker goroutines to drain.
func (l *Listener) Close() error {
	l.mu.Lock()
	if l.closed {
		l.mu.Unlock()
		return nil
	}
	l.closed = true
	if l.cancel != nil {
		l.cancel()
	}
	var err error
	if l.conn != nil {
		err = l.conn.Close()
	}
	l.mu.Unlock()

	l.wg.Wait()
	return err
}

func (l *Listener) readLoop(ctx context.Context, pc net.PacketConn) {
	defer l.wg.Done()
	buf := make([]byte, l.cfg.MaxPacketBytes+1)
	for {
		n, addr, err := pc.ReadFrom(buf)
		if err != nil {
			if ctx.Err() != nil || errors.Is(err, net.ErrClosed) {
				return
			}
			continue
		}
		l.stats.Received.Add(1)
		if n > l.cfg.MaxPacketBytes {
			l.stats.DroppedOversize.Add(1)
			continue
		}
		exporterIP := ""
		if udpAddr, ok := addr.(*net.UDPAddr); ok && udpAddr.IP != nil {
			exporterIP = udpAddr.IP.String()
		} else if addr != nil {
			exporterIP = addr.String()
		}
		if !l.limiter.Allow(exporterIP) {
			l.stats.DroppedRateLimit.Add(1)
			continue
		}
		pktCopy := make([]byte, n)
		copy(pktCopy, buf[:n])
		select {
		case l.queue <- packetItem{payload: pktCopy, exporterIP: exporterIP, recvAt: time.Now().UTC()}:
			l.stats.Enqueued.Add(1)
		default:
			l.stats.DroppedQueue.Add(1)
		}
	}
}

func (l *Listener) workerLoop(ctx context.Context) {
	defer l.wg.Done()
	for {
		select {
		case <-ctx.Done():
			return
		case item := <-l.queue:
			l.HandlePacket(item.payload, item.exporterIP, item.recvAt)
		}
	}
}

func (l *Listener) flushLoop(ctx context.Context) {
	defer l.wg.Done()
	ticker := time.NewTicker(l.agg.cfg.FlushInterval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			if l.cfg.OnFlush != nil {
				if flushed := l.agg.Flush(); len(flushed) > 0 {
					l.cfg.OnFlush(flushed)
				}
			}
			return
		case <-ticker.C:
			if l.cfg.OnFlush != nil {
				if flushed := l.agg.Flush(); len(flushed) > 0 {
					l.cfg.OnFlush(flushed)
				}
			}
		}
	}
}

// HandlePacket decodes a single flow datagram and adds resulting FlowRecords to flowagg.
func (l *Listener) HandlePacket(payload []byte, exporterIP string, now time.Time) {
	if len(payload) < 4 {
		l.stats.DecodeErrors.Add(1)
		return
	}
	var (
		recs []FlowRecord
		err  error
	)
	v16 := binary.BigEndian.Uint16(payload[0:2])
	switch v16 {
	case 5:
		recs, err = DecodeV5(payload, exporterIP, l.cfg.TenantID, l.cfg.SiteID, now)
	case 9:
		recs, err = DecodeV9(payload, exporterIP, l.cfg.TenantID, l.cfg.SiteID, l.cache, now)
	case 10:
		recs, err = DecodeIPFIX(payload, exporterIP, l.cfg.TenantID, l.cfg.SiteID, l.cache, now)
	default:
		v32 := binary.BigEndian.Uint32(payload[0:4])
		if v32 == 5 {
			recs, err = DecodeSFlowV5(payload, exporterIP, l.cfg.TenantID, l.cfg.SiteID, now)
		} else {
			err = fmt.Errorf("%w: unknown version %d/%d", ErrInvalidVersion, v16, v32)
		}
	}
	if err != nil {
		l.stats.DecodeErrors.Add(1)
		return
	}
	for _, r := range recs {
		l.agg.Add(r)
	}
}

// Stats returns the listener's atomic stats.
func (l *Listener) Stats() *Stats {
	return &l.stats
}

// Aggregator returns the listener's flowagg.Aggregator.
func (l *Listener) Aggregator() *Aggregator {
	return l.agg
}

// TemplateCache returns the listener's bounded TemplateCache.
func (l *Listener) TemplateCache() *TemplateCache {
	return l.cache
}
