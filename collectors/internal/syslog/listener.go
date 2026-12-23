package syslog

import (
	"bufio"
	"bytes"
	"context"
	"crypto/tls"
	"errors"
	"io"
	"log"
	"net"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/abhimanyu840/Zenvora/collectors/internal/ratelimit"
	"github.com/abhimanyu840/Zenvora/collectors/internal/sitebuf"
	ingestv1 "github.com/abhimanyu840/Zenvora/proto/gen/go/zenvora/ingest/v1"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/timestamppb"
)

const (
	// DefaultMaxTCPConns caps concurrent TCP and TLS syslog connections.
	DefaultMaxTCPConns = 256
	// DefaultPerSourceRPS is the default per-source IP syslog rate limit.
	DefaultPerSourceRPS = 100.0
	// DefaultPerSourceBurst is the default per-source IP syslog burst capacity.
	DefaultPerSourceBurst = 200
	// DefaultQueueDepth is the default bounded internal syslog queue depth.
	DefaultQueueDepth = 2048
)

// [HUMAN REVIEW] Syslog listener security & resource bounds:
// 1. Frame size is hard-capped at MaxFrameBytes (default 64 KiB) for UDP, TCP, and TLS.
// 2. Concurrent TCP/TLS connections are bounded by a semaphore (MaxTCPConns, default 256).
// 3. TLS listener enforces MinVersion = tls.VersionTLS12.
// 4. Per-source IP token-bucket rate limiting (ratelimit.TargetLimiter) drops log storms.
// 5. TenantId is derived strictly from Config.TenantID (collector site identity),
//    never from untrusted syslog hostname, app-name, or structured data.

// Config configures bounded UDP, TCP, and TLS 1.2+ syslog listeners.
type Config struct {
	UDPAddr        string
	TCPAddr        string
	TLSAddr        string
	TLSConfig      *tls.Config
	TenantID       string
	SiteID         string
	MaxFrameBytes  int
	MaxTCPConns    int
	PerSourceRPS   float64
	PerSourceBurst int
	QueueDepth     int
	Buffer         *sitebuf.DiskBuffer
	OnEnvelope     func(*ingestv1.Envelope)
}

// Stats holds atomic self-observability counters for the syslog listener.
type Stats struct {
	Received         atomic.Uint64
	DroppedOversize  atomic.Uint64
	DroppedRateLimit atomic.Uint64
	DroppedMaxConns  atomic.Uint64
	DroppedQueue     atomic.Uint64
	EnqueueErrors    atomic.Uint64
	Enqueued         atomic.Uint64
}

type logItem struct {
	raw    []byte
	srcIP  string
	recvAt time.Time
}

// Listener receives syslog messages over UDP, TCP, and TLS 1.2+, parses RFC 3164/5424,
// and enqueues LogBatch envelopes into sitebuf.DiskBuffer.
type Listener struct {
	cfg     Config
	limiter *ratelimit.TargetLimiter
	connSem chan struct{}
	queue   chan logItem
	stats   Stats

	mu      sync.Mutex
	udpConn net.PacketConn
	tcpLn   net.Listener
	tlsLn   net.Listener
	started bool
	closed  bool
	wg      sync.WaitGroup
}

// NewListener constructs a bounded syslog listener.
func NewListener(cfg Config) (*Listener, error) {
	if strings.TrimSpace(cfg.TenantID) == "" {
		return nil, errors.New("syslog: TenantID is required")
	}
	if cfg.MaxFrameBytes <= 0 {
		cfg.MaxFrameBytes = DefaultMaxFrameBytes
	}
	if cfg.MaxTCPConns <= 0 {
		cfg.MaxTCPConns = DefaultMaxTCPConns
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
	if cfg.TLSAddr != "" && cfg.TLSConfig == nil {
		return nil, errors.New("syslog: TLSConfig is required when TLSAddr is set")
	}
	if cfg.TLSConfig != nil {
		cloned := cfg.TLSConfig.Clone()
		if cloned.MinVersion < tls.VersionTLS12 {
			cloned.MinVersion = tls.VersionTLS12
		}
		cfg.TLSConfig = cloned
	}

	return &Listener{
		cfg:     cfg,
		limiter: ratelimit.NewTargetLimiter(cfg.PerSourceRPS, cfg.PerSourceBurst, 100*time.Millisecond, 5*time.Second),
		connSem: make(chan struct{}, cfg.MaxTCPConns),
		queue:   make(chan logItem, cfg.QueueDepth),
	}, nil
}

// Stats returns a pointer to the listener's atomic counters.
func (l *Listener) Stats() *Stats {
	return &l.stats
}

// BoundUDPAddr returns the bound UDP address if active.
func (l *Listener) BoundUDPAddr() string {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.udpConn != nil {
		return l.udpConn.LocalAddr().String()
	}
	return ""
}

// BoundTCPAddr returns the bound TCP address if active.
func (l *Listener) BoundTCPAddr() string {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.tcpLn != nil {
		return l.tcpLn.Addr().String()
	}
	return ""
}

// BoundTLSAddr returns the bound TLS address if active.
func (l *Listener) BoundTLSAddr() string {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.tlsLn != nil {
		return l.tlsLn.Addr().String()
	}
	return ""
}

// Start binds configured UDP/TCP/TLS listeners and processes syslog frames until ctx is canceled.
func (l *Listener) Start(ctx context.Context) error {
	l.mu.Lock()
	if l.closed {
		l.mu.Unlock()
		return errors.New("syslog: listener is closed")
	}
	if l.started {
		l.mu.Unlock()
		return errors.New("syslog: listener already started")
	}
	l.started = true

	if l.cfg.UDPAddr != "" {
		pc, err := net.ListenPacket("udp", l.cfg.UDPAddr)
		if err != nil {
			l.mu.Unlock()
			return err
		}
		l.udpConn = pc
	}
	if l.cfg.TCPAddr != "" {
		ln, err := net.Listen("tcp", l.cfg.TCPAddr)
		if err != nil {
			if l.udpConn != nil {
				_ = l.udpConn.Close()
			}
			l.mu.Unlock()
			return err
		}
		l.tcpLn = ln
	}
	if l.cfg.TLSAddr != "" {
		ln, err := tls.Listen("tcp", l.cfg.TLSAddr, l.cfg.TLSConfig)
		if err != nil {
			if l.udpConn != nil {
				_ = l.udpConn.Close()
			}
			if l.tcpLn != nil {
				_ = l.tcpLn.Close()
			}
			l.mu.Unlock()
			return err
		}
		l.tlsLn = ln
	}
	l.mu.Unlock()

	l.wg.Add(1)
	go func() {
		defer l.wg.Done()
		l.worker(ctx)
	}()

	if l.udpConn != nil {
		l.wg.Add(1)
		go func() {
			defer l.wg.Done()
			l.serveUDP()
		}()
	}
	if l.tcpLn != nil {
		l.wg.Add(1)
		go func() {
			defer l.wg.Done()
			l.serveStream(l.tcpLn)
		}()
	}
	if l.tlsLn != nil {
		l.wg.Add(1)
		go func() {
			defer l.wg.Done()
			l.serveStream(l.tlsLn)
		}()
	}

	<-ctx.Done()
	_ = l.Close()
	return ctx.Err()
}

// Close shuts down all active listeners and waits for workers to exit.
func (l *Listener) Close() error {
	l.mu.Lock()
	if l.closed {
		l.mu.Unlock()
		return nil
	}
	l.closed = true
	udpConn := l.udpConn
	tcpLn := l.tcpLn
	tlsLn := l.tlsLn
	l.mu.Unlock()

	if udpConn != nil {
		_ = udpConn.Close()
	}
	if tcpLn != nil {
		_ = tcpLn.Close()
	}
	if tlsLn != nil {
		_ = tlsLn.Close()
	}
	close(l.queue)
	l.wg.Wait()
	return nil
}

func (l *Listener) serveUDP() {
	// Allocate +1 byte so we can detect frames exceeding MaxFrameBytes.
	buf := make([]byte, l.cfg.MaxFrameBytes+1)
	for {
		n, addr, err := l.udpConn.ReadFrom(buf)
		if err != nil {
			return
		}
		l.stats.Received.Add(1)
		if n > l.cfg.MaxFrameBytes {
			l.stats.DroppedOversize.Add(1)
			continue
		}
		srcIP := "unknown"
		if udpAddr, ok := addr.(*net.UDPAddr); ok && udpAddr.IP != nil {
			srcIP = udpAddr.IP.String()
		}
		cp := make([]byte, n)
		copy(cp, buf[:n])
		l.enqueueFrame(cp, srcIP)
	}
}

func (l *Listener) serveStream(ln net.Listener) {
	for {
		conn, err := ln.Accept()
		if err != nil {
			return
		}
		select {
		case l.connSem <- struct{}{}:
			l.wg.Add(1)
			go func(c net.Conn) {
				defer l.wg.Done()
				defer func() { <-l.connSem }()
				defer c.Close()
				l.handleStreamConn(c)
			}(conn)
		default:
			l.stats.DroppedMaxConns.Add(1)
			_ = conn.Close()
		}
	}
}

func (l *Listener) handleStreamConn(conn net.Conn) {
	srcIP := "unknown"
	if tcpAddr, ok := conn.RemoteAddr().(*net.TCPAddr); ok && tcpAddr.IP != nil {
		srcIP = tcpAddr.IP.String()
	}

	reader := bufio.NewReaderSize(conn, l.cfg.MaxFrameBytes+64)
	for {
		_ = conn.SetReadDeadline(time.Now().Add(30 * time.Second))
		line, err := reader.ReadBytes('\n')
		if len(line) > 0 {
			l.stats.Received.Add(1)
			trimmed := bytes.TrimRight(line, "\r\n")
			// Support RFC 6587 octet-counting if frame starts with "<len> "
			if frame, ok := tryOctetCount(trimmed, reader, l.cfg.MaxFrameBytes); ok {
				if frame == nil {
					l.stats.DroppedOversize.Add(1)
					return
				}
				l.enqueueFrame(frame, srcIP)
			} else if len(trimmed) > l.cfg.MaxFrameBytes {
				l.stats.DroppedOversize.Add(1)
			} else if len(trimmed) > 0 {
				l.enqueueFrame(trimmed, srcIP)
			}
		}
		if err != nil {
			if !errors.Is(err, io.EOF) {
				return
			}
			return
		}
	}
}

func tryOctetCount(prefix []byte, r *bufio.Reader, maxBytes int) ([]byte, bool) {
	// Only treat as octet-counted if prefix is digits followed by space, e.g. "123 <PRI>..."
	spaceIdx := bytes.IndexByte(prefix, ' ')
	if spaceIdx <= 0 {
		return nil, false
	}
	for i := 0; i < spaceIdx; i++ {
		if prefix[i] < '0' || prefix[i] > '9' {
			return nil, false
		}
	}
	msgLen, err := strconv.Atoi(string(prefix[:spaceIdx]))
	if err != nil || msgLen <= 0 {
		return nil, false
	}
	if msgLen > maxBytes {
		return nil, true
	}
	rest := prefix[spaceIdx+1:]
	if len(rest) >= msgLen {
		return rest[:msgLen], true
	}
	out := make([]byte, msgLen)
	copy(out, rest)
	if _, err := io.ReadFull(r, out[len(rest):]); err != nil {
		return nil, true
	}
	return out, true
}

func (l *Listener) enqueueFrame(raw []byte, srcIP string) {
	if !l.limiter.Allow(srcIP) {
		l.stats.DroppedRateLimit.Add(1)
		return
	}
	select {
	case l.queue <- logItem{raw: raw, srcIP: srcIP, recvAt: time.Now().UTC()}:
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
			l.processLog(item)
		}
	}
}

func (l *Listener) processLog(item logItem) {
	parsed, err := Parse(item.raw, l.cfg.MaxFrameBytes)
	if err != nil {
		if errors.Is(err, ErrFrameTooLarge) {
			l.stats.DroppedOversize.Add(1)
		}
		return
	}

	attrs := map[string]string{
		"format":  parsed.Format,
		"source":  item.srcIP,
		"site_id": l.cfg.SiteID,
	}
	if parsed.Hostname != "" {
		attrs["hostname"] = parsed.Hostname
	}
	if parsed.AppName != "" {
		attrs["app_name"] = parsed.AppName
	}
	if parsed.MsgID != "" {
		attrs["msg_id"] = parsed.MsgID
	}

	rec := &ingestv1.LogRecord{
		Timestamp:  timestamppb.New(parsed.Timestamp),
		Severity:   mapLogSeverity(parsed.Severity),
		Source:     item.srcIP,
		Body:       parsed.Message,
		Attributes: attrs,
	}

	// [HUMAN REVIEW] TenantId is strictly derived from collector site identity (Config.TenantID).
	env := &ingestv1.Envelope{
		TenantId:      l.cfg.TenantID,
		HostId:        item.srcIP,
		SchemaVersion: 1,
		SentAt:        timestamppb.New(item.recvAt),
		Payload: &ingestv1.Envelope_Logs{
			Logs: &ingestv1.LogBatch{
				Records: []*ingestv1.LogRecord{rec},
			},
		},
	}

	if l.cfg.Buffer != nil {
		raw, err := proto.Marshal(env)
		if err == nil {
			meta := sitebuf.RecordMeta{
				TenantID: l.cfg.TenantID,
				SourceID: item.srcIP,
				Priority: sitebuf.PriorityBulk,
			}
			if err := l.cfg.Buffer.EnqueueWithMeta(meta, raw); err != nil {
				l.stats.EnqueueErrors.Add(1)
				log.Printf("syslog: sitebuf enqueue error from %s: %v", item.srcIP, err)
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

func mapLogSeverity(sev string) ingestv1.LogSeverity {
	switch sev {
	case "emergency", "alert", "critical":
		return ingestv1.LogSeverity_LOG_SEVERITY_FATAL
	case "error":
		return ingestv1.LogSeverity_LOG_SEVERITY_ERROR
	case "warning", "notice":
		return ingestv1.LogSeverity_LOG_SEVERITY_WARN
	case "debug":
		return ingestv1.LogSeverity_LOG_SEVERITY_DEBUG
	default:
		return ingestv1.LogSeverity_LOG_SEVERITY_INFO
	}
}
