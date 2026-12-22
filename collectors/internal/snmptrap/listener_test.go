package snmptrap

import (
	"context"
	"net"
	"sync"
	"testing"
	"time"

	"github.com/abhimanyu840/Zenvora/collectors/internal/sitebuf"
	"github.com/abhimanyu840/Zenvora/collectors/internal/universalpack"
	ingestv1 "github.com/abhimanyu840/Zenvora/proto/gen/go/zenvora/ingest/v1"
	"github.com/gosnmp/gosnmp"
)

func freeUDPAddr(t *testing.T) string {
	t.Helper()
	pc, err := net.ListenPacket("udp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen udp: %v", err)
	}
	addr := pc.LocalAddr().String()
	_ = pc.Close()
	return addr
}

func sendTestTrap(t *testing.T, target string, trapOID string) {
	t.Helper()
	host, portStr, err := net.SplitHostPort(target)
	if err != nil {
		t.Fatalf("split host port: %v", err)
	}
	port, err := net.LookupPort("udp", portStr)
	if err != nil {
		t.Fatalf("lookup port: %v", err)
	}

	client := &gosnmp.GoSNMP{
		Target:    host,
		Port:      uint16(port),
		Community: "public",
		Version:   gosnmp.Version2c,
		Timeout:   2 * time.Second,
	}
	if err := client.Connect(); err != nil {
		t.Fatalf("connect: %v", err)
	}
	defer client.Conn.Close()

	trap := gosnmp.SnmpTrap{
		Variables: []gosnmp.SnmpPDU{
			{
				Name:  ".1.3.6.1.6.3.1.1.4.1.0",
				Type:  gosnmp.ObjectIdentifier,
				Value: trapOID,
			},
		},
	}
	if _, err := client.SendTrap(trap); err != nil {
		t.Fatalf("send trap: %v", err)
	}
}

func TestListener_TrapMappingAndClearOID(t *testing.T) {
	buf, err := sitebuf.Open(sitebuf.Config{Dir: t.TempDir()})
	if err != nil {
		t.Fatalf("open sitebuf: %v", err)
	}
	defer buf.Close()

	addr := freeUDPAddr(t)

	var mu sync.Mutex
	var got []*ingestv1.Envelope

	l, err := NewListener(Config{
		Addr:           addr,
		TenantID:       "tenant-site-a",
		SiteID:         "site-a",
		PerSourceRPS:   100,
		PerSourceBurst: 100,
		Mappings: []universalpack.TrapMapping{
			{
				TrapOID:   "1.3.6.1.4.1.9999.1.1",
				EventType: "link_down",
				Severity:  "critical",
				ClearOID:  "1.3.6.1.4.1.9999.1.2",
			},
		},
		Buffer: buf,
		OnEnvelope: func(env *ingestv1.Envelope) {
			mu.Lock()
			got = append(got, env)
			mu.Unlock()
		},
	})
	if err != nil {
		t.Fatalf("new listener: %v", err)
	}

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go func() { _ = l.Start(ctx) }()
	time.Sleep(100 * time.Millisecond)

	sendTestTrap(t, addr, ".1.3.6.1.4.1.9999.1.1")
	sendTestTrap(t, addr, ".1.3.6.1.4.1.9999.1.2")

	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		mu.Lock()
		n := len(got)
		mu.Unlock()
		if n >= 2 {
			break
		}
		time.Sleep(25 * time.Millisecond)
	}

	mu.Lock()
	defer mu.Unlock()
	if len(got) != 2 {
		t.Fatalf("expected 2 envelopes, got %d", len(got))
	}

	if got[0].GetTenantId() != "tenant-site-a" {
		t.Errorf("expected tenant-site-a, got %q", got[0].GetTenantId())
	}
	ev0 := got[0].GetEvents().GetEvents()[0]
	if ev0.GetEventType() != "link_down" || ev0.GetSeverity() != "critical" {
		t.Errorf("unexpected first event: type=%q severity=%q", ev0.GetEventType(), ev0.GetSeverity())
	}

	ev1 := got[1].GetEvents().GetEvents()[0]
	if ev1.GetEventType() != "link_down" || ev1.GetSeverity() != "cleared" {
		t.Errorf("unexpected clear event: type=%q severity=%q", ev1.GetEventType(), ev1.GetSeverity())
	}

	if buf.Stats().Depth < 2 {
		t.Errorf("expected >=2 buffered records in sitebuf, got %d", buf.Stats().Depth)
	}
}

func TestListener_RateLimit(t *testing.T) {
	addr := freeUDPAddr(t)
	l, err := NewListener(Config{
		Addr:           addr,
		TenantID:       "tenant-rl",
		PerSourceRPS:   1,
		PerSourceBurst: 1,
	})
	if err != nil {
		t.Fatalf("new listener: %v", err)
	}

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go func() { _ = l.Start(ctx) }()
	time.Sleep(100 * time.Millisecond)

	for i := 0; i < 5; i++ {
		sendTestTrap(t, addr, ".1.3.6.1.4.1.9999.1.1")
	}

	time.Sleep(150 * time.Millisecond)
	if l.Stats().DroppedRateLimit.Load() == 0 {
		t.Errorf("expected DroppedRateLimit > 0, got 0")
	}
}

func makeTrapPacket(trapOID string, requestID uint32, sysUpTime uint32, extraVars ...gosnmp.SnmpPDU) *gosnmp.SnmpPacket {
	vars := []gosnmp.SnmpPDU{
		{Name: "." + sysUpTimeOID, Type: gosnmp.TimeTicks, Value: sysUpTime},
		{Name: "." + snmpTrapOIDPrefix, Type: gosnmp.ObjectIdentifier, Value: trapOID},
	}
	vars = append(vars, extraVars...)
	return &gosnmp.SnmpPacket{
		Version:   gosnmp.Version2c,
		RequestID: requestID,
		Variables: vars,
	}
}

func TestListener_TransportDupVsRepeatedOccurrenceAndSysUpTime(t *testing.T) {
	var mu sync.Mutex
	var got []*ingestv1.Envelope

	l, err := NewListener(Config{
		TenantID:           "tenant-dedup",
		SiteID:             "site-1",
		DedupWindow:        10 * time.Second,
		TransportDupWindow: 2 * time.Second,
		DedupFlushInterval: 10 * time.Second,
		Mappings: []universalpack.TrapMapping{
			{TrapOID: "1.3.6.1.4.1.9999.1.1", EventType: "link_down", Severity: "critical", ClearOID: "1.3.6.1.4.1.9999.1.2"},
		},
		OnEnvelope: func(env *ingestv1.Envelope) {
			mu.Lock()
			got = append(got, env)
			mu.Unlock()
		},
	})
	if err != nil {
		t.Fatalf("new listener: %v", err)
	}

	addr := &net.UDPAddr{IP: net.ParseIP("192.0.2.10"), Port: 1620}
	t0 := time.Unix(1700000000, 0).UTC()

	// Exact transport duplicate (same RequestID=101, same varbinds) -> suppressed.
	p1 := makeTrapPacket(".1.3.6.1.4.1.9999.1.1", 101, 1000,
		gosnmp.SnmpPDU{Name: "1.3.6.1.2.1.2.2.1.1.1", Type: gosnmp.Integer, Value: 7},
		gosnmp.SnmpPDU{Name: "1.3.6.1.2.1.2.2.1.2.1", Type: gosnmp.OctetString, Value: "eth0"},
	)
	p1Dup := makeTrapPacket(".1.3.6.1.4.1.9999.1.1", 101, 1005, // volatile sysUpTime changed
		gosnmp.SnmpPDU{Name: "1.3.6.1.2.1.2.2.1.2.1", Type: gosnmp.OctetString, Value: "eth0"},
		gosnmp.SnmpPDU{Name: "1.3.6.1.2.1.2.2.1.1.1", Type: gosnmp.Integer, Value: 7},
	)
	// Repeated occurrence (different RequestID=102, different sysUpTime, reordered varbinds) -> aggregated.
	p2 := makeTrapPacket(".1.3.6.1.4.1.9999.1.1", 102, 2000,
		gosnmp.SnmpPDU{Name: "1.3.6.1.2.1.2.2.1.2.1", Type: gosnmp.OctetString, Value: "eth0"},
		gosnmp.SnmpPDU{Name: "1.3.6.1.2.1.2.2.1.1.1", Type: gosnmp.Integer, Value: 7},
	)
	p3 := makeTrapPacket(".1.3.6.1.4.1.9999.1.1", 103, 3000,
		gosnmp.SnmpPDU{Name: "1.3.6.1.2.1.2.2.1.1.1", Type: gosnmp.Integer, Value: 7},
		gosnmp.SnmpPDU{Name: "1.3.6.1.2.1.2.2.1.2.1", Type: gosnmp.OctetString, Value: "eth0"},
	)

	l.processTrap(trapItem{packet: p1, addr: addr, recvAt: t0})
	l.processTrap(trapItem{packet: p1Dup, addr: addr, recvAt: t0.Add(500 * time.Millisecond)})
	l.processTrap(trapItem{packet: p2, addr: addr, recvAt: t0.Add(1 * time.Second)})
	l.processTrap(trapItem{packet: p3, addr: addr, recvAt: t0.Add(2 * time.Second)})

	if got := l.Stats().TransportDuplicatesSuppressed.Load(); got != 1 {
		t.Fatalf("expected TransportDuplicatesSuppressed=1, got %d", got)
	}
	if got := l.Stats().RepeatedOccurrencesAggregated.Load(); got != 2 {
		t.Fatalf("expected RepeatedOccurrencesAggregated=2, got %d", got)
	}

	// Flush summary.
	l.flushDedup(t0.Add(15*time.Second), false)

	mu.Lock()
	defer mu.Unlock()
	if len(got) != 1 {
		t.Fatalf("expected 1 flushed summary envelope, got %d", len(got))
	}
	ev := got[0].GetEvents().GetEvents()[0]
	attrs := ev.GetAttributes()
	if attrs["occurrence_count"] != "3" {
		t.Errorf("expected occurrence_count=3, got %q", attrs["occurrence_count"])
	}
	if attrs["first_seen"] != t0.Format(time.RFC3339Nano) {
		t.Errorf("expected first_seen=%s, got %s", t0.Format(time.RFC3339Nano), attrs["first_seen"])
	}
	if attrs["last_seen"] != t0.Add(2*time.Second).Format(time.RFC3339Nano) {
		t.Errorf("expected last_seen=%s, got %s", t0.Add(2*time.Second).Format(time.RFC3339Nano), attrs["last_seen"])
	}
	if attrs["dedup_key"] == "" {
		t.Errorf("expected non-empty dedup_key")
	}
}

func TestListener_ClearBypassBeforeRateLimit(t *testing.T) {
	var mu sync.Mutex
	var got []*ingestv1.Envelope

	l, err := NewListener(Config{
		TenantID:           "tenant-clear",
		SiteID:             "site-1",
		PerSourceRPS:       0.1,
		PerSourceBurst:     1,
		DedupWindow:        60 * time.Second,
		DedupFlushInterval: 60 * time.Second,
		Mappings: []universalpack.TrapMapping{
			{TrapOID: "1.3.6.1.4.1.9999.1.1", EventType: "link_down", Severity: "critical", ClearOID: "1.3.6.1.4.1.9999.1.2"},
		},
		OnEnvelope: func(env *ingestv1.Envelope) {
			mu.Lock()
			got = append(got, env)
			mu.Unlock()
		},
	})
	if err != nil {
		t.Fatalf("new listener: %v", err)
	}

	addr := &net.UDPAddr{IP: net.ParseIP("192.0.2.20"), Port: 1620}

	// Exhaust burst with non-clear traps.
	l.handleTrap(makeTrapPacket(".1.3.6.1.4.1.9999.1.1", 1, 100), addr)
	l.handleTrap(makeTrapPacket(".1.3.6.1.4.1.9999.1.1", 2, 101), addr)
	if l.Stats().DroppedRateLimit.Load() == 0 {
		t.Fatalf("expected non-clear trap to hit rate limit")
	}

	// Clear trap must bypass rate limiting completely.
	l.handleTrap(makeTrapPacket(".1.3.6.1.4.1.9999.1.2", 3, 102), addr)
	if len(l.queue) != 2 {
		t.Fatalf("expected 2 queued items (1 initial + 1 clear bypass), got %d", len(l.queue))
	}

	// Process both queued items synchronously.
	l.processTrap(<-l.queue)
	l.processTrap(<-l.queue)

	if l.Stats().ClearBypassed.Load() != 1 {
		t.Fatalf("expected ClearBypassed=1, got %d", l.Stats().ClearBypassed.Load())
	}

	mu.Lock()
	defer mu.Unlock()
	if len(got) != 2 {
		t.Fatalf("expected 2 envelopes (flushed pending + immediate clear), got %d", len(got))
	}
	if got[0].GetEvents().GetEvents()[0].GetSeverity() != "critical" {
		t.Errorf("expected first event critical, got %s", got[0].GetEvents().GetEvents()[0].GetSeverity())
	}
	if got[1].GetEvents().GetEvents()[0].GetSeverity() != "cleared" {
		t.Errorf("expected second event cleared, got %s", got[1].GetEvents().GetEvents()[0].GetSeverity())
	}
}

func TestListener_EnqueueErrorAndUniqueEventID(t *testing.T) {
	buf, err := sitebuf.Open(sitebuf.Config{Dir: t.TempDir()})
	if err != nil {
		t.Fatalf("open sitebuf: %v", err)
	}
	// Close buffer immediately so EnqueueWithMeta returns ErrBufferClosed.
	_ = buf.Close()

	var mu sync.Mutex
	var ids []string
	l, err := NewListener(Config{
		TenantID: "tenant-err",
		SiteID:   "site-1",
		Buffer:   buf,
		Mappings: []universalpack.TrapMapping{
			{TrapOID: "1.3.6.1.4.1.9999.1.1", EventType: "link_down", Severity: "critical", ClearOID: "1.3.6.1.4.1.9999.1.2"},
		},
		OnEnvelope: func(env *ingestv1.Envelope) {
			mu.Lock()
			ids = append(ids, env.GetEvents().GetEvents()[0].GetEventId())
			mu.Unlock()
		},
	})
	if err != nil {
		t.Fatalf("new listener: %v", err)
	}

	sameTime := time.Unix(1700000000, 123456).UTC()
	addr := &net.UDPAddr{IP: net.ParseIP("192.0.2.30"), Port: 1620}
	l.processTrap(trapItem{packet: makeTrapPacket(".1.3.6.1.4.1.9999.1.2", 1, 100), addr: addr, recvAt: sameTime, isClear: true})
	l.processTrap(trapItem{packet: makeTrapPacket(".1.3.6.1.4.1.9999.1.2", 2, 101), addr: addr, recvAt: sameTime, isClear: true})

	if l.Stats().EnqueueErrors.Load() != 2 {
		t.Fatalf("expected EnqueueErrors=2, got %d", l.Stats().EnqueueErrors.Load())
	}
	mu.Lock()
	defer mu.Unlock()
	if len(ids) != 2 || ids[0] == ids[1] {
		t.Fatalf("expected 2 unique EventIds for identical timestamp, got %v", ids)
	}
}
