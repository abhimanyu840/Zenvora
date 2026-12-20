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
