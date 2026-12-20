package live

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/abhimanyu840/Zenvora/storage/writer"
	ingestv1 "github.com/abhimanyu840/Zenvora/proto/gen/go/zenvora/ingest/v1"
	"google.golang.org/protobuf/types/known/timestamppb"
)

// mockRESP2Server is a minimal in-process RESP2 Pub/Sub broker for unit tests.
type mockRESP2Server struct {
	ln           net.Listener
	mu           sync.Mutex
	subs         map[net.Conn]string // conn -> pattern
	conns        map[net.Conn]struct{}
	authPass     string
	authCalls    atomic.Int32
	connCount    atomic.Int32
	stallPublish atomic.Bool
	publishCh    chan struct{}
	closed       atomic.Bool
}

func newMockRESP2Server(t *testing.T, authPass string) *mockRESP2Server {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen mock RESP2: %v", err)
	}
	s := &mockRESP2Server{
		ln:        ln,
		subs:      make(map[net.Conn]string),
		conns:     make(map[net.Conn]struct{}),
		authPass:  authPass,
		publishCh: make(chan struct{}, 64),
	}
	go s.acceptLoop()
	t.Cleanup(s.close)
	return s
}

func (s *mockRESP2Server) addr() string {
	return s.ln.Addr().String()
}

func (s *mockRESP2Server) close() {
	if s.closed.Swap(true) {
		return
	}
	_ = s.ln.Close()
	s.mu.Lock()
	for c := range s.conns {
		_ = c.Close()
	}
	s.mu.Unlock()
}

func (s *mockRESP2Server) disconnectSubscribers() {
	s.mu.Lock()
	defer s.mu.Unlock()
	for c := range s.subs {
		_ = c.Close()
		delete(s.subs, c)
		delete(s.conns, c)
	}
}

func (s *mockRESP2Server) broadcastRaw(raw string) {
	s.mu.Lock()
	targets := make([]net.Conn, 0, len(s.subs))
	for c := range s.subs {
		targets = append(targets, c)
	}
	s.mu.Unlock()
	for _, c := range targets {
		_, _ = io.WriteString(c, raw)
	}
}

func (s *mockRESP2Server) broadcastPMessage(pattern, channel, payload string) {
	frame := fmt.Sprintf(
		"*4\r\n$8\r\npmessage\r\n$%d\r\n%s\r\n$%d\r\n%s\r\n$%d\r\n%s\r\n",
		len(pattern), pattern,
		len(channel), channel,
		len(payload), payload,
	)
	s.broadcastRaw(frame)
}

func (s *mockRESP2Server) acceptLoop() {
	for {
		c, err := s.ln.Accept()
		if err != nil {
			return
		}
		s.connCount.Add(1)
		s.mu.Lock()
		s.conns[c] = struct{}{}
		s.mu.Unlock()
		go s.handleConn(c)
	}
}

func (s *mockRESP2Server) handleConn(c net.Conn) {
	defer func() {
		s.mu.Lock()
		delete(s.subs, c)
		delete(s.conns, c)
		s.mu.Unlock()
		_ = c.Close()
	}()
	r := bufio.NewReader(c)
	authed := s.authPass == ""
	for {
		args, err := readMockRESP2Command(r)
		if err != nil || len(args) == 0 {
			return
		}
		cmd := strings.ToUpper(args[0])
		switch cmd {
		case "AUTH":
			s.authCalls.Add(1)
			if len(args) >= 2 && args[len(args)-1] == s.authPass {
				authed = true
				_, _ = io.WriteString(c, "+OK\r\n")
			} else {
				_, _ = io.WriteString(c, "-ERR invalid password\r\n")
			}
		case "PING":
			if !authed {
				_, _ = io.WriteString(c, "-NOAUTH Authentication required.\r\n")
				continue
			}
			_, _ = io.WriteString(c, "+PONG\r\n")
		case "PSUBSCRIBE":
			if !authed {
				_, _ = io.WriteString(c, "-NOAUTH Authentication required.\r\n")
				continue
			}
			if len(args) < 2 {
				_, _ = io.WriteString(c, "-ERR wrong number of arguments\r\n")
				continue
			}
			pattern := args[1]
			s.mu.Lock()
			s.subs[c] = pattern
			s.mu.Unlock()
			_, _ = fmt.Fprintf(c, "*3\r\n$10\r\npsubscribe\r\n$%d\r\n%s\r\n:1\r\n", len(pattern), pattern)
		case "PUBLISH":
			if !authed {
				_, _ = io.WriteString(c, "-NOAUTH Authentication required.\r\n")
				continue
			}
			if s.stallPublish.Load() {
				time.Sleep(500 * time.Millisecond)
			}
			if len(args) < 3 {
				_, _ = io.WriteString(c, "-ERR wrong number of arguments\r\n")
				continue
			}
			select {
			case s.publishCh <- struct{}{}:
			default:
			}
			s.broadcastPMessage(ValkeyChannelPattern, args[1], args[2])
			_, _ = io.WriteString(c, ":1\r\n")
		default:
			_, _ = io.WriteString(c, "-ERR unknown command\r\n")
		}
	}
}

func readMockRESP2Command(r *bufio.Reader) ([]string, error) {
	line, err := r.ReadString('\n')
	if err != nil {
		return nil, err
	}
	line = strings.TrimSuffix(strings.TrimSuffix(line, "\n"), "\r")
	if !strings.HasPrefix(line, "*") {
		return nil, fmt.Errorf("expected array header, got %q", line)
	}
	n, err := strconv.Atoi(line[1:])
	if err != nil || n < 0 {
		return nil, fmt.Errorf("invalid array length: %q", line)
	}
	out := make([]string, 0, n)
	for i := 0; i < n; i++ {
		bl, err := r.ReadString('\n')
		if err != nil {
			return nil, err
		}
		bl = strings.TrimSuffix(strings.TrimSuffix(bl, "\n"), "\r")
		if !strings.HasPrefix(bl, "$") {
			return nil, fmt.Errorf("expected bulk header, got %q", bl)
		}
		sz, err := strconv.Atoi(bl[1:])
		if err != nil || sz < 0 {
			return nil, fmt.Errorf("invalid bulk length: %q", bl)
		}
		buf := make([]byte, sz+2)
		if _, err := io.ReadFull(r, buf); err != nil {
			return nil, err
		}
		out = append(out, string(buf[:sz]))
	}
	return out, nil
}

func TestValkeyRelay_PublishAndSubscribeRoundTrip(t *testing.T) {
	srv := newMockRESP2Server(t, "")
	hub := NewHubWithInternalKey("relay-secret")
	mux := http.NewServeMux()
	hub.RegisterHTTP(mux, nil)
	httpSrv := httptest.NewServer(mux)
	defer httpSrv.Close()

	// Connect an SSE subscriber to hub for tenant t-1.
	sseCtx, sseCancel := context.WithCancel(context.Background())
	defer sseCancel()
	req, _ := http.NewRequestWithContext(sseCtx, http.MethodGet, httpSrv.URL+"/v1/live/stream?tenant_id=t-1", nil)
	req.Header.Set("X-Internal-Live-Key", "relay-secret")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("SSE connect: %v", err)
	}
	defer resp.Body.Close()
	sseReader := bufio.NewReader(resp.Body)
	if line, err := sseReader.ReadString('\n'); err != nil || !strings.HasPrefix(line, ": connected") {
		t.Fatalf("expected : connected, got %q (err=%v)", line, err)
	}
	_, _ = sseReader.ReadString('\n')

	// Start subscriber forwarding validated SampleEvents into hub via minimal envelope.
	subCtx, subCancel := context.WithCancel(context.Background())
	defer subCancel()
	sub := NewValkeySubscriber(srv.addr(), "", func(evt SampleEvent) {
		ts, parseErr := time.Parse(time.RFC3339Nano, evt.Timestamp)
		if parseErr != nil {
			ts = time.Now().UTC()
		}
		hub.PublishEnvelope(&ingestv1.Envelope{
			TenantId: evt.TenantID,
			HostId:   evt.HostID,
			Payload: &ingestv1.Envelope_Metrics{
				Metrics: &ingestv1.MetricBatch{
					Samples: []*ingestv1.MetricSample{{
						MetricName: evt.MetricName,
						Unit:       evt.Unit,
						Value:      evt.Value,
						Timestamp:  timestamppb.New(ts),
					}},
				},
			},
		})
	})
	sub.Start(subCtx)
	waitFor(t, 2*time.Second, sub.Connected, "subscriber connected")

	pub := NewValkeyPublisher(srv.addr(), "")
	defer func() { _ = pub.Close() }()

	inner := &stubSink{}
	relaySink := NewRelayTapSink(inner, pub)
	err = relaySink.Publish(context.Background(), &ingestv1.Envelope{
		TenantId: "t-1",
		HostId:   "host-a",
		Payload: &ingestv1.Envelope_Metrics{
			Metrics: &ingestv1.MetricBatch{
				Samples: []*ingestv1.MetricSample{{
					MetricName: "system.cpu.utilization",
					Unit:       "percent",
					Value:      73.5,
					Timestamp:  timestamppb.New(time.Unix(1_700_000_010, 0)),
				}},
			},
		},
	})
	if err != nil {
		t.Fatalf("relaySink.Publish: %v", err)
	}
	if inner.published != 1 {
		t.Fatalf("expected inner sink published=1, got %d", inner.published)
	}

	var dataLine string
	for i := 0; i < 6; i++ {
		l, readErr := sseReader.ReadString('\n')
		if readErr != nil {
			t.Fatalf("read SSE line: %v", readErr)
		}
		if strings.HasPrefix(l, "data: ") {
			dataLine = strings.TrimPrefix(l, "data: ")
			break
		}
	}
	if strings.Contains(dataLine, "tenant_id") {
		t.Fatalf("SSE JSON must not leak tenant_id field, got: %s", dataLine)
	}
	var got SampleEvent
	if err := json.Unmarshal([]byte(dataLine), &got); err != nil {
		t.Fatalf("unmarshal SSE JSON %q: %v", dataLine, err)
	}
	if got.HostID != "host-a" || got.MetricName != "system.cpu.utilization" || got.Value != 73.5 || got.Unit != "percent" {
		t.Fatalf("unexpected SSE SampleEvent: %+v", got)
	}
}

func TestValkeyRelay_RejectsTenantMismatchAndEmptyTenant(t *testing.T) {
	srv := newMockRESP2Server(t, "")
	var mu sync.Mutex
	var got []SampleEvent

	subCtx, subCancel := context.WithCancel(context.Background())
	defer subCancel()
	sub := NewValkeySubscriber(srv.addr(), "", func(evt SampleEvent) {
		mu.Lock()
		got = append(got, evt)
		mu.Unlock()
	})
	sub.Start(subCtx)
	waitFor(t, 2*time.Second, sub.Connected, "subscriber connected")

	// Empty tenant in channel and payload -> drop.
	srv.broadcastPMessage(ValkeyChannelPattern, ValkeyChannelPrefix, `{"tenant_id":"","host_id":"h1","metric_name":"m","value":1}`)
	// Mismatched tenant -> drop.
	srv.broadcastPMessage(ValkeyChannelPattern, ValkeyChannelPrefix+"tenant-a", `{"tenant_id":"tenant-b","host_id":"h1","metric_name":"m","value":2}`)
	// Wrong channel prefix -> drop.
	srv.broadcastPMessage(ValkeyChannelPattern, "other:tenant-a", `{"tenant_id":"tenant-a","host_id":"h1","metric_name":"m","value":3}`)
	// Valid matching tenant -> deliver.
	srv.broadcastPMessage(ValkeyChannelPattern, ValkeyChannelPrefix+"tenant-a", `{"tenant_id":"tenant-a","host_id":"h1","metric_name":"m","value":4,"timestamp":"2026-12-20T00:00:00Z","unit":"count"}`)

	waitFor(t, 2*time.Second, func() bool {
		mu.Lock()
		defer mu.Unlock()
		return len(got) >= 1
	}, "valid message delivered")
	time.Sleep(50 * time.Millisecond)

	mu.Lock()
	defer mu.Unlock()
	if len(got) != 1 || got[0].TenantID != "tenant-a" || got[0].Value != 4 {
		t.Fatalf("expected exactly 1 valid tenant-a event with value 4, got: %+v", got)
	}
	if sub.Dropped() < 3 {
		t.Fatalf("expected at least 3 dropped invalid frames, got %d", sub.Dropped())
	}

	// Publisher must reject empty tenant_id and injection chars.
	pub := NewValkeyPublisher(srv.addr(), "")
	defer func() { _ = pub.Close() }()
	if pub.PublishSample(relaySampleMessage{TenantID: "", MetricName: "m"}) {
		t.Fatalf("expected empty tenant_id publish to be rejected")
	}
	if pub.PublishSample(relaySampleMessage{TenantID: "t-1*", MetricName: "m"}) {
		t.Fatalf("expected wildcard tenant_id publish to be rejected")
	}
}

func TestValkeyRelay_Enforces64KiBFrameCap(t *testing.T) {
	srv := newMockRESP2Server(t, "")
	pub := NewValkeyPublisher(srv.addr(), "")
	defer func() { _ = pub.Close() }()

	oversized := relaySampleMessage{
		TenantID:   "t-1",
		HostID:     "h-1",
		MetricName: strings.Repeat("x", MaxValkeyFrameBytes+1024),
		Value:      1,
	}
	if pub.PublishSample(oversized) {
		t.Fatalf("expected oversized publish frame (> 64 KiB) to be rejected")
	}
	if pub.Dropped() == 0 {
		t.Fatalf("expected dropped counter incremented for oversized publish frame")
	}

	var received atomic.Int32
	subCtx, subCancel := context.WithCancel(context.Background())
	defer subCancel()
	sub := NewValkeySubscriber(srv.addr(), "", func(_ SampleEvent) {
		received.Add(1)
	})
	sub.Start(subCtx)
	waitFor(t, 2*time.Second, sub.Connected, "subscriber connected")

	// Inject an oversized bulk frame header (> MaxValkeyFrameBytes) and verify subscriber stays alive and reconnects.
	beforeConns := srv.connCount.Load()
	srv.broadcastRaw(fmt.Sprintf("*4\r\n$8\r\npmessage\r\n$%d\r\n%s\r\n$%d\r\n%s\r\n$%d\r\n",
		len(ValkeyChannelPattern), ValkeyChannelPattern,
		len(ValkeyChannelPrefix+"t-1"), ValkeyChannelPrefix+"t-1",
		MaxValkeyFrameBytes+100))

	waitFor(t, 3*time.Second, func() bool {
		return srv.connCount.Load() > beforeConns && sub.Connected()
	}, "subscriber reconnect after oversized frame")

	if received.Load() != 0 {
		t.Fatalf("expected 0 events delivered from oversized frame, got %d", received.Load())
	}
}

func TestValkeyRelay_NonBlockingOnStallAndReconnect(t *testing.T) {
	srv := newMockRESP2Server(t, "")
	srv.stallPublish.Store(true)

	pub := NewValkeyPublisher(srv.addr(), "")
	defer func() { _ = pub.Close() }()

	start := time.Now()
	for i := 0; i < defaultValkeyQueueSize+500; i++ {
		pub.PublishSample(relaySampleMessage{
			TenantID:   "t-1",
			HostID:     "h-1",
			MetricName: "cpu",
			Value:      float64(i),
			Timestamp:  "2026-12-20T00:00:00Z",
		})
	}
	if elapsed := time.Since(start); elapsed > 2*time.Second {
		t.Fatalf("PublishSample blocked on stalled server for %v", elapsed)
	}
	if pub.Dropped() == 0 {
		t.Fatalf("expected drops when publish queue fills during Valkey stall")
	}

	// Verify subscriber reconnects after forced disconnect.
	srv.stallPublish.Store(false)
	var got atomic.Int32
	subCtx, subCancel := context.WithCancel(context.Background())
	defer subCancel()
	sub := NewValkeySubscriber(srv.addr(), "", func(_ SampleEvent) {
		got.Add(1)
	})
	sub.Start(subCtx)
	waitFor(t, 2*time.Second, sub.Connected, "subscriber initial connect")

	beforeConns := srv.connCount.Load()
	srv.disconnectSubscribers()
	waitFor(t, 3*time.Second, func() bool {
		return srv.connCount.Load() > beforeConns && sub.Connected()
	}, "subscriber reconnect after disconnect")

	srv.broadcastPMessage(ValkeyChannelPattern, ValkeyChannelPrefix+"t-1", `{"tenant_id":"t-1","host_id":"h1","metric_name":"cpu","value":12,"timestamp":"2026-12-20T00:00:00Z"}`)
	waitFor(t, 2*time.Second, func() bool { return got.Load() >= 1 }, "sample after reconnect")
}

func TestValkeyRelay_OptionalAuthAndURLParse(t *testing.T) {
	t.Setenv("ZENVORA_VALKEY_ADDR", "")
	t.Setenv("ZENVORA_VALKEY_URL", "")
	if got := ResolveValkeyAddrFromEnv(); got != "" {
		t.Fatalf("expected empty addr when unset, got %q", got)
	}

	t.Setenv("ZENVORA_VALKEY_URL", "redis://valkey.internal:6380/0")
	if got := ResolveValkeyAddrFromEnv(); got != "valkey.internal:6380" {
		t.Fatalf("expected valkey.internal:6380, got %q", got)
	}

	t.Setenv("ZENVORA_VALKEY_URL", "valkey://valkey-default")
	if got := ResolveValkeyAddrFromEnv(); got != "valkey-default:6379" {
		t.Fatalf("expected valkey-default:6379, got %q", got)
	}

	t.Setenv("ZENVORA_VALKEY_ADDR", "127.0.0.1:6399")
	if got := ResolveValkeyAddrFromEnv(); got != "127.0.0.1:6399" {
		t.Fatalf("expected explicit ZENVORA_VALKEY_ADDR to win, got %q", got)
	}

	// Verify AUTH is sent by PingValkey, ValkeyPublisher, and ValkeySubscriber.
	srv := newMockRESP2Server(t, "top-secret-pw")
	if err := PingValkey(context.Background(), srv.addr(), "wrong-pw"); err == nil {
		t.Fatalf("expected PingValkey with wrong password to fail")
	}
	if err := PingValkey(context.Background(), srv.addr(), "top-secret-pw"); err != nil {
		t.Fatalf("expected PingValkey with valid password to succeed: %v", err)
	}

	var got atomic.Int32
	subCtx, subCancel := context.WithCancel(context.Background())
	defer subCancel()
	sub := NewValkeySubscriber(srv.addr(), "top-secret-pw", func(_ SampleEvent) {
		got.Add(1)
	})
	sub.Start(subCtx)
	waitFor(t, 2*time.Second, sub.Connected, "authed subscriber connected")

	pub := NewValkeyPublisher(srv.addr(), "top-secret-pw")
	defer func() { _ = pub.Close() }()
	pub.PublishSample(relaySampleMessage{
		TenantID:   "t-auth",
		HostID:     "h1",
		MetricName: "mem",
		Value:      55,
		Timestamp:  "2026-12-20T00:00:00Z",
	})
	waitFor(t, 2*time.Second, func() bool { return got.Load() >= 1 }, "authed round-trip")
	if srv.authCalls.Load() < 3 {
		t.Fatalf("expected AUTH sent by ping/sub/pub, got %d calls", srv.authCalls.Load())
	}
}

func waitFor(t *testing.T, timeout time.Duration, cond func() bool, label string) {
	t.Helper()
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		if cond() {
			return
		}
		time.Sleep(15 * time.Millisecond)
	}
	t.Fatalf("timed out after %v waiting for: %s", timeout, label)
}

type traceCapableStubSink struct {
	stubSink
	spans []writer.SpanRecord
}

func (t *traceCapableStubSink) PublishSpans(_ context.Context, spans []writer.SpanRecord) error {
	t.spans = append(t.spans, spans...)
	return nil
}

func TestRelayTapSink_PublishSpansPassthrough(t *testing.T) {
	srv := newMockRESP2Server(t, "")
	pub := NewValkeyPublisher(srv.addr(), "")
	defer func() { _ = pub.Close() }()

	spans := []writer.SpanRecord{
		{
			TenantID:    "11111111-1111-1111-1111-111111111111",
			TraceID:     "0123456789abcdef0123456789abcdef",
			SpanID:      "0123456789abcdef",
			ServiceName: "api",
			SpanName:    "GET /health",
		},
	}

	t.Run("delegates to inner TracesSink without publishing to Valkey", func(t *testing.T) {
		inner := &traceCapableStubSink{}
		relay := NewRelayTapSink(inner, pub)
		if err := relay.PublishSpans(context.Background(), spans); err != nil {
			t.Fatalf("RelayTapSink.PublishSpans failed: %v", err)
		}
		if len(inner.spans) != 1 || inner.spans[0].TraceID != spans[0].TraceID {
			t.Fatalf("expected 1 delegated span, got %+v", inner.spans)
		}
		select {
		case <-srv.publishCh:
			t.Fatalf("RelayTapSink.PublishSpans must not publish spans to Valkey metric channel")
		case <-time.After(100 * time.Millisecond):
		}
	})

	t.Run("returns explicit error when inner lacks TracesSink", func(t *testing.T) {
		relay := NewRelayTapSink(&stubSink{}, pub)
		if err := relay.PublishSpans(context.Background(), spans); err == nil {
			t.Fatalf("expected explicit error when inner sink does not implement TracesSink")
		}
	})

	t.Run("TapSink delegates and rejects unsupported inner without SSE spam", func(t *testing.T) {
		hub := NewHubWithInternalKey("sec")
		inner := &traceCapableStubSink{}
		tap := NewTapSink(inner, hub)
		if err := tap.PublishSpans(context.Background(), spans); err != nil {
			t.Fatalf("TapSink.PublishSpans failed: %v", err)
		}
		if len(inner.spans) != 1 {
			t.Fatalf("expected 1 delegated span, got %+v", inner.spans)
		}
		unsupported := NewTapSink(&stubSink{}, hub)
		if err := unsupported.PublishSpans(context.Background(), spans); err == nil {
			t.Fatalf("expected explicit error from TapSink when inner lacks TracesSink")
		}
	})
}
