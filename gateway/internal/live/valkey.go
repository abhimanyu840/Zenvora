package live

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/url"
	"os"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/abhimanyu840/Zenvora/gateway/internal/sink"
	"github.com/abhimanyu840/Zenvora/storage/writer"
	ingestv1 "github.com/abhimanyu840/Zenvora/proto/gen/go/zenvora/ingest/v1"
)

const (
	// ValkeyChannelPrefix scopes live sample Pub/Sub messages strictly by tenant_id.
	ValkeyChannelPrefix = "zenvora:live:samples:"
	// ValkeyChannelPattern is the PSUBSCRIBE pattern used by profile=live pods.
	ValkeyChannelPattern = "zenvora:live:samples:*"
	// MaxValkeyFrameBytes caps both published JSON payloads and subscribed RESP2 lines/bulk strings.
	MaxValkeyFrameBytes = 64 << 10

	defaultValkeyQueueSize = 4096
	defaultValkeyPort      = "6379"
	defaultDialTimeout     = 3 * time.Second
	defaultIOTimeout       = 5 * time.Second
	minReconnectBackoff    = 250 * time.Millisecond
	maxReconnectBackoff    = 5 * time.Second
	maxRESP2Depth          = 4
	maxRESP2ArrayLen       = 16
)

// relaySampleMessage is the internal Valkey Pub/Sub wire payload.
// Unlike SampleEvent (which hides TenantID with json:"-" for UI SSE output),
// this carries tenant_id explicitly so subscribers can cross-check channel vs payload.
type relaySampleMessage struct {
	TenantID   string  `json:"tenant_id"`
	Timestamp  string  `json:"timestamp"`
	Value      float64 `json:"value"`
	HostID     string  `json:"host_id"`
	MetricName string  `json:"metric_name"`
	Unit       string  `json:"unit"`
}

type publishItem struct {
	channel string
	payload []byte
}

// ResolveValkeyAddrFromEnv returns the Valkey host:port from ZENVORA_VALKEY_ADDR,
// or parses ZENVORA_VALKEY_URL (redis:// or valkey://, default port 6379).
// Returns "" when unset so callers fall back to the in-process TapSink.
func ResolveValkeyAddrFromEnv() string {
	if addr := strings.TrimSpace(os.Getenv("ZENVORA_VALKEY_ADDR")); addr != "" {
		return addr
	}
	rawURL := strings.TrimSpace(os.Getenv("ZENVORA_VALKEY_URL"))
	if rawURL == "" {
		return ""
	}
	u, err := url.Parse(rawURL)
	if err != nil {
		return ""
	}
	scheme := strings.ToLower(u.Scheme)
	if scheme != "redis" && scheme != "valkey" {
		return ""
	}
	host := u.Hostname()
	if host == "" {
		return ""
	}
	port := u.Port()
	if port == "" {
		port = defaultValkeyPort
	}
	return net.JoinHostPort(host, port)
}

func isValidTenantChannelID(tenantID string) bool {
	if tenantID == "" {
		return false
	}
	return !strings.ContainsAny(tenantID, " \t\r\n*?[:]")
}

func writeRESP2Command(w io.Writer, args ...string) error {
	var b strings.Builder
	fmt.Fprintf(&b, "*%d\r\n", len(args))
	for _, arg := range args {
		fmt.Fprintf(&b, "$%d\r\n%s\r\n", len(arg), arg)
	}
	_, err := io.WriteString(w, b.String())
	return err
}

func readBoundedLine(r *bufio.Reader, maxLen int) (string, error) {
	buf := make([]byte, 0, 128)
	for {
		ch, err := r.ReadByte()
		if err != nil {
			return "", err
		}
		if ch == '\n' {
			if n := len(buf); n > 0 && buf[n-1] == '\r' {
				buf = buf[:n-1]
			}
			return string(buf), nil
		}
		if len(buf) >= maxLen {
			return "", fmt.Errorf("RESP2 line exceeds %d byte cap", maxLen)
		}
		buf = append(buf, ch)
	}
}

type resp2Value struct {
	kind  byte
	str   string
	num   int64
	array []resp2Value
}

func readBoundedRESP2Value(r *bufio.Reader, maxBytes int, depth int) (resp2Value, error) {
	if depth > maxRESP2Depth {
		return resp2Value{}, errors.New("RESP2 nesting depth exceeded")
	}
	line, err := readBoundedLine(r, maxBytes)
	if err != nil {
		return resp2Value{}, err
	}
	if len(line) == 0 {
		return resp2Value{}, errors.New("empty RESP2 frame")
	}
	prefix := line[0]
	rest := line[1:]
	switch prefix {
	case '+', '-':
		return resp2Value{kind: prefix, str: rest}, nil
	case ':':
		n, err := strconv.ParseInt(rest, 10, 64)
		if err != nil {
			return resp2Value{}, fmt.Errorf("invalid RESP2 integer: %w", err)
		}
		return resp2Value{kind: ':', num: n}, nil
	case '$':
		sz, err := strconv.Atoi(rest)
		if err != nil {
			return resp2Value{}, fmt.Errorf("invalid RESP2 bulk length: %w", err)
		}
		if sz == -1 {
			return resp2Value{kind: '$'}, nil
		}
		if sz < 0 || sz > maxBytes {
			return resp2Value{}, fmt.Errorf("RESP2 bulk string length %d exceeds %d byte cap", sz, maxBytes)
		}
		buf := make([]byte, sz+2)
		if _, err := io.ReadFull(r, buf); err != nil {
			return resp2Value{}, err
		}
		if buf[sz] != '\r' || buf[sz+1] != '\n' {
			return resp2Value{}, errors.New("invalid RESP2 bulk string terminator")
		}
		return resp2Value{kind: '$', str: string(buf[:sz])}, nil
	case '*':
		count, err := strconv.Atoi(rest)
		if err != nil {
			return resp2Value{}, fmt.Errorf("invalid RESP2 array length: %w", err)
		}
		if count < 0 || count > maxRESP2ArrayLen {
			return resp2Value{}, fmt.Errorf("RESP2 array length %d out of bounds", count)
		}
		elems := make([]resp2Value, 0, count)
		for i := 0; i < count; i++ {
			elem, err := readBoundedRESP2Value(r, maxBytes, depth+1)
			if err != nil {
				return resp2Value{}, err
			}
			elems = append(elems, elem)
		}
		return resp2Value{kind: '*', array: elems}, nil
	default:
		return resp2Value{}, fmt.Errorf("unsupported RESP2 type prefix %q", prefix)
	}
}

func dialAndAuthValkey(ctx context.Context, addr, password string) (net.Conn, *bufio.Reader, error) {
	dialer := net.Dialer{Timeout: defaultDialTimeout}
	conn, err := dialer.DialContext(ctx, "tcp", addr)
	if err != nil {
		return nil, nil, err
	}
	reader := bufio.NewReaderSize(conn, 8192)
	if password != "" {
		_ = conn.SetDeadline(time.Now().Add(defaultIOTimeout))
		if err := writeRESP2Command(conn, "AUTH", password); err != nil {
			_ = conn.Close()
			return nil, nil, fmt.Errorf("valkey AUTH write failed: %w", err)
		}
		reply, err := readBoundedRESP2Value(reader, MaxValkeyFrameBytes, 0)
		if err != nil {
			_ = conn.Close()
			return nil, nil, fmt.Errorf("valkey AUTH reply failed: %w", err)
		}
		if reply.kind == '-' {
			_ = conn.Close()
			return nil, nil, errors.New("valkey AUTH rejected")
		}
	}
	_ = conn.SetDeadline(time.Time{})
	return conn, reader, nil
}

// PingValkey performs a bounded RESP2 PING probe (with optional AUTH).
func PingValkey(ctx context.Context, addr, password string) error {
	if addr == "" {
		return errors.New("valkey address is empty")
	}
	conn, reader, err := dialAndAuthValkey(ctx, addr, password)
	if err != nil {
		return err
	}
	defer func() { _ = conn.Close() }()

	_ = conn.SetDeadline(time.Now().Add(defaultIOTimeout))
	if err := writeRESP2Command(conn, "PING"); err != nil {
		return err
	}
	reply, err := readBoundedRESP2Value(reader, MaxValkeyFrameBytes, 0)
	if err != nil {
		return err
	}
	if reply.kind != '+' || !strings.EqualFold(reply.str, "PONG") {
		return fmt.Errorf("unexpected valkey PING reply: %q", reply.str)
	}
	return nil
}

func nextBackoff(cur time.Duration) time.Duration {
	if cur <= 0 {
		return minReconnectBackoff
	}
	next := cur * 2
	if next > maxReconnectBackoff {
		return maxReconnectBackoff
	}
	return next
}

func sleepWithContext(ctx context.Context, d time.Duration) bool {
	timer := time.NewTimer(d)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return false
	case <-timer.C:
		return true
	}
}

// ValkeyPublisher publishes live sample frames to Valkey Pub/Sub via a bounded
// non-blocking queue so a Valkey outage or stall never blocks telemetry ingest.
type ValkeyPublisher struct {
	addr     string
	password string
	queue    chan publishItem
	dropped  atomic.Uint64

	ctx       context.Context
	cancel    context.CancelFunc
	wg        sync.WaitGroup
	closeOnce sync.Once
}

// NewValkeyPublisher creates and starts a background RESP2 publisher worker.
func NewValkeyPublisher(addr, password string) *ValkeyPublisher {
	ctx, cancel := context.WithCancel(context.Background())
	p := &ValkeyPublisher{
		addr:     strings.TrimSpace(addr),
		password: password,
		queue:    make(chan publishItem, defaultValkeyQueueSize),
		ctx:      ctx,
		cancel:   cancel,
	}
	p.wg.Add(1)
	go p.run()
	return p
}

// PublishSample validates and enqueues a sample without blocking.
// Returns false if rejected (invalid tenant_id / > 64 KiB) or dropped due to full queue.
func (p *ValkeyPublisher) PublishSample(msg relaySampleMessage) bool {
	if p == nil || !isValidTenantChannelID(msg.TenantID) {
		if p != nil {
			p.dropped.Add(1)
		}
		return false
	}
	payload, err := json.Marshal(msg)
	if err != nil || len(payload) > MaxValkeyFrameBytes {
		p.dropped.Add(1)
		return false
	}
	item := publishItem{
		channel: ValkeyChannelPrefix + msg.TenantID,
		payload: payload,
	}
	select {
	case p.queue <- item:
		return true
	default:
		p.dropped.Add(1)
		return false
	}
}

// PublishEnvelope extracts metric samples from env and enqueues them non-blockingly.
func (p *ValkeyPublisher) PublishEnvelope(env *ingestv1.Envelope) {
	if p == nil || env == nil {
		return
	}
	mb := env.GetMetrics()
	if mb == nil || len(mb.GetSamples()) == 0 {
		return
	}
	tenantID := strings.TrimSpace(env.GetTenantId())
	if !isValidTenantChannelID(tenantID) {
		p.dropped.Add(uint64(len(mb.GetSamples())))
		return
	}
	sentFallback := time.Now().UTC()
	if ts := env.GetSentAt(); ts != nil {
		sentFallback = ts.AsTime().UTC()
	}
	for _, sample := range mb.GetSamples() {
		ts := sentFallback
		if st := sample.GetTimestamp(); st != nil {
			ts = st.AsTime().UTC()
		}
		p.PublishSample(relaySampleMessage{
			TenantID:   tenantID,
			Timestamp:  ts.Format(time.RFC3339Nano),
			Value:      sample.GetValue(),
			HostID:     env.GetHostId(),
			MetricName: sample.GetMetricName(),
			Unit:       sample.GetUnit(),
		})
	}
}

// Dropped returns the total number of rejected or queue-overflow dropped samples.
func (p *ValkeyPublisher) Dropped() uint64 {
	if p == nil {
		return 0
	}
	return p.dropped.Load()
}

// Close stops the publisher worker cleanly without blocking on an unreachable Valkey.
func (p *ValkeyPublisher) Close() error {
	if p == nil {
		return nil
	}
	p.closeOnce.Do(func() {
		p.cancel()
	})
	p.wg.Wait()
	return nil
}

func (p *ValkeyPublisher) run() {
	defer p.wg.Done()
	var (
		conn    net.Conn
		reader  *bufio.Reader
		backoff = minReconnectBackoff
	)
	closeConn := func() {
		if conn != nil {
			_ = conn.Close()
			conn = nil
			reader = nil
		}
	}
	defer closeConn()

	for {
		select {
		case <-p.ctx.Done():
			return
		case item := <-p.queue:
			if conn == nil {
				c, r, err := dialAndAuthValkey(p.ctx, p.addr, p.password)
				if err != nil {
					p.dropped.Add(1)
					if !sleepWithContext(p.ctx, backoff) {
						return
					}
					backoff = nextBackoff(backoff)
					continue
				}
				conn = c
				reader = r
				backoff = minReconnectBackoff
			}
			_ = conn.SetDeadline(time.Now().Add(defaultIOTimeout))
			if err := writeRESP2Command(conn, "PUBLISH", item.channel, string(item.payload)); err != nil {
				p.dropped.Add(1)
				closeConn()
				if !sleepWithContext(p.ctx, backoff) {
					return
				}
				backoff = nextBackoff(backoff)
				continue
			}
			reply, err := readBoundedRESP2Value(reader, MaxValkeyFrameBytes, 0)
			if err != nil || reply.kind == '-' {
				p.dropped.Add(1)
				closeConn()
				if !sleepWithContext(p.ctx, backoff) {
					return
				}
				backoff = nextBackoff(backoff)
				continue
			}
		}
	}
}

// ValkeySubscriber listens on PSUBSCRIBE zenvora:live:samples:*, enforces
// channel/payload tenant_id equality and the 64 KiB frame cap, and dispatches
// validated SampleEvents to handler.
type ValkeySubscriber struct {
	addr      string
	password  string
	handler   func(SampleEvent)
	connected atomic.Bool
	dropped   atomic.Uint64
	wg        sync.WaitGroup
	startOnce sync.Once
}

// NewValkeySubscriber constructs a subscriber for zenvora:live:samples:*.
func NewValkeySubscriber(addr, password string, handler func(SampleEvent)) *ValkeySubscriber {
	return &ValkeySubscriber{
		addr:     strings.TrimSpace(addr),
		password: password,
		handler:  handler,
	}
}

// Start launches the reconnecting subscribe loop until ctx is canceled.
func (s *ValkeySubscriber) Start(ctx context.Context) {
	if s == nil {
		return
	}
	s.startOnce.Do(func() {
		s.wg.Add(1)
		go s.run(ctx)
	})
}

// Wait blocks until the subscriber goroutine exits after ctx cancellation.
func (s *ValkeySubscriber) Wait() {
	if s == nil {
		return
	}
	s.wg.Wait()
}

// Connected reports whether the subscriber currently holds an active PSUBSCRIBE session.
func (s *ValkeySubscriber) Connected() bool {
	if s == nil {
		return false
	}
	return s.connected.Load()
}

// Dropped reports the number of invalid or tenant-mismatched frames discarded.
func (s *ValkeySubscriber) Dropped() uint64 {
	if s == nil {
		return 0
	}
	return s.dropped.Load()
}

func (s *ValkeySubscriber) run(ctx context.Context) {
	defer s.wg.Done()
	defer s.connected.Store(false)

	backoff := minReconnectBackoff
	for {
		if ctx.Err() != nil {
			return
		}
		err := s.subscribeOnce(ctx)
		s.connected.Store(false)
		if ctx.Err() != nil {
			return
		}
		if err != nil {
			log.Printf("valkey live subscriber disconnected (retrying in %s): %v", backoff, err)
		}
		if !sleepWithContext(ctx, backoff) {
			return
		}
		backoff = nextBackoff(backoff)
	}
}

func (s *ValkeySubscriber) subscribeOnce(ctx context.Context) error {
	conn, reader, err := dialAndAuthValkey(ctx, s.addr, s.password)
	if err != nil {
		return err
	}
	defer func() { _ = conn.Close() }()

	// Close the socket immediately when ctx is canceled so Read unblocks.
	stopWatch := make(chan struct{})
	defer close(stopWatch)
	go func() {
		select {
		case <-ctx.Done():
			_ = conn.Close()
		case <-stopWatch:
		}
	}()

	_ = conn.SetDeadline(time.Now().Add(defaultIOTimeout))
	if err := writeRESP2Command(conn, "PSUBSCRIBE", ValkeyChannelPattern); err != nil {
		return err
	}
	ack, err := readBoundedRESP2Value(reader, MaxValkeyFrameBytes, 0)
	if err != nil {
		return err
	}
	if ack.kind != '*' || len(ack.array) < 3 || !strings.EqualFold(ack.array[0].str, "psubscribe") {
		return errors.New("unexpected PSUBSCRIBE acknowledgment")
	}
	_ = conn.SetDeadline(time.Time{})
	s.connected.Store(true)

	for {
		msg, err := readBoundedRESP2Value(reader, MaxValkeyFrameBytes, 0)
		if err != nil {
			return err
		}
		if msg.kind != '*' || len(msg.array) != 4 || !strings.EqualFold(msg.array[0].str, "pmessage") {
			continue
		}
		channel := msg.array[2].str
		payload := msg.array[3].str
		evt, ok := decodeAndVerifyRelayMessage(channel, payload)
		if !ok {
			s.dropped.Add(1)
			continue
		}
		if s.handler != nil {
			s.handler(evt)
		}
	}
}

func decodeAndVerifyRelayMessage(channel, payload string) (SampleEvent, bool) {
	if !strings.HasPrefix(channel, ValkeyChannelPrefix) {
		return SampleEvent{}, false
	}
	channelTenant := strings.TrimPrefix(channel, ValkeyChannelPrefix)
	if !isValidTenantChannelID(channelTenant) {
		return SampleEvent{}, false
	}
	if len(payload) == 0 || len(payload) > MaxValkeyFrameBytes {
		return SampleEvent{}, false
	}
	var msg relaySampleMessage
	if err := json.Unmarshal([]byte(payload), &msg); err != nil {
		return SampleEvent{}, false
	}
	if msg.TenantID == "" || msg.TenantID != channelTenant {
		return SampleEvent{}, false
	}
	return SampleEvent{
		TenantID:   msg.TenantID,
		Timestamp:  msg.Timestamp,
		Value:      msg.Value,
		HostID:     msg.HostID,
		MetricName: msg.MetricName,
		Unit:       msg.Unit,
	}, true
}

// RelayTapSink wraps a sink.Sink and forwards published envelopes to ValkeyPublisher
// without blocking telemetry ingest when running split gateway profiles.
type RelayTapSink struct {
	inner sink.Sink
	pub   *ValkeyPublisher
}

// NewRelayTapSink wraps inner so every published envelope is also enqueued to pub.
func NewRelayTapSink(inner sink.Sink, pub *ValkeyPublisher) *RelayTapSink {
	return &RelayTapSink{inner: inner, pub: pub}
}

func (r *RelayTapSink) Publish(ctx context.Context, env *ingestv1.Envelope) error {
	r.pub.PublishEnvelope(env)
	return r.inner.Publish(ctx, env)
}

// PublishSpans delegates spans to inner when it implements sink.TracesSink
// without publishing trace payloads to the Valkey metric relay channel.
func (r *RelayTapSink) PublishSpans(ctx context.Context, spans []writer.SpanRecord) error {
	ts, ok := r.inner.(sink.TracesSink)
	if !ok {
		return fmt.Errorf("inner sink %T does not support traces", r.inner)
	}
	return ts.PublishSpans(ctx, spans)
}

func (r *RelayTapSink) Close() error {
	return r.inner.Close()
}
