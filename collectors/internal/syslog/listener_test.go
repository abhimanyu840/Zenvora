package syslog

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"errors"
	"math/big"
	"net"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/abhimanyu840/Zenvora/collectors/internal/sitebuf"
	ingestv1 "github.com/abhimanyu840/Zenvora/proto/gen/go/zenvora/ingest/v1"
)

func TestParse_RFC5424AndRFC3164AndOversize(t *testing.T) {
	// RFC 5424 with structured data
	raw5424 := `<165>1 2026-12-15T20:00:00Z core-sw-01 bgpd 1234 ID47 [exampleSDID@32473 iut="3" eventSource="Application"] BGP neighbor down`
	p5424, err := Parse([]byte(raw5424), DefaultMaxFrameBytes)
	if err != nil {
		t.Fatalf("parse rfc5424: %v", err)
	}
	if p5424.Format != "rfc5424" || p5424.Facility != 20 || p5424.Severity != "notice" ||
		p5424.Hostname != "core-sw-01" || p5424.AppName != "bgpd" || p5424.MsgID != "ID47" ||
		p5424.Message != "BGP neighbor down" {
		t.Errorf("unexpected rfc5424 parse result: %+v", p5424)
	}

	// RFC 3164
	raw3164 := `<34>Dec 15 20:00:00 edge-fw-01 sshd[999]: Failed password for root`
	p3164, err := Parse([]byte(raw3164), DefaultMaxFrameBytes)
	if err != nil {
		t.Fatalf("parse rfc3164: %v", err)
	}
	if p3164.Format != "rfc3164" || p3164.Priority != 34 || p3164.Severity != "critical" ||
		p3164.Hostname != "edge-fw-01" || p3164.AppName != "sshd" ||
		p3164.Message != "Failed password for root" {
		t.Errorf("unexpected rfc3164 parse result: %+v", p3164)
	}

	// Oversize frame
	oversize := make([]byte, 128)
	if _, err := Parse(oversize, 64); !errors.Is(err, ErrFrameTooLarge) {
		t.Errorf("expected ErrFrameTooLarge, got %v", err)
	}
}

func generateEphemeralTLSConfig(t *testing.T) (*tls.Config, *x509.CertPool) {
	t.Helper()
	priv, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatalf("generate key: %v", err)
	}
	tmpl := &x509.Certificate{
		SerialNumber: big.NewInt(1),
		Subject:      pkix.Name{CommonName: "127.0.0.1"},
		NotBefore:    time.Now().Add(-time.Hour),
		NotAfter:     time.Now().Add(time.Hour),
		KeyUsage:     x509.KeyUsageKeyEncipherment | x509.KeyUsageDigitalSignature,
		ExtKeyUsage:  []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
		IPAddresses:  []net.IP{net.ParseIP("127.0.0.1")},
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &priv.PublicKey, priv)
	if err != nil {
		t.Fatalf("create cert: %v", err)
	}
	cert, err := x509.ParseCertificate(der)
	if err != nil {
		t.Fatalf("parse cert: %v", err)
	}
	pool := x509.NewCertPool()
	pool.AddCert(cert)

	tlsCert := tls.Certificate{
		Certificate: [][]byte{der},
		PrivateKey:  priv,
	}
	return &tls.Config{
		Certificates: []tls.Certificate{tlsCert},
		MinVersion:   tls.VersionTLS12,
	}, pool
}

func TestListener_UDPTCPTLSAndBounds(t *testing.T) {
	buf, err := sitebuf.Open(sitebuf.Config{Dir: t.TempDir()})
	if err != nil {
		t.Fatalf("open sitebuf: %v", err)
	}
	defer buf.Close()

	srvTLS, pool := generateEphemeralTLSConfig(t)

	var mu sync.Mutex
	var got []*ingestv1.Envelope

	l, err := NewListener(Config{
		UDPAddr:        "127.0.0.1:0",
		TCPAddr:        "127.0.0.1:0",
		TLSAddr:        "127.0.0.1:0",
		TLSConfig:      srvTLS,
		TenantID:       "tenant-syslog-site",
		SiteID:         "site-1",
		MaxFrameBytes:  512,
		PerSourceRPS:   100,
		PerSourceBurst: 100,
		Buffer:         buf,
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

	// Wait for all 3 listeners to bind
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if l.BoundUDPAddr() != "" && l.BoundTCPAddr() != "" && l.BoundTLSAddr() != "" {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}

	// 1. Send UDP
	udpConn, err := net.Dial("udp", l.BoundUDPAddr())
	if err != nil {
		t.Fatalf("dial udp: %v", err)
	}
	_, _ = udpConn.Write([]byte("<14>1 2026-12-15T20:00:00Z host1 app1 - - - udp message"))
	_ = udpConn.Close()

	// 2. Send TCP (valid + oversized)
	tcpConn, err := net.Dial("tcp", l.BoundTCPAddr())
	if err != nil {
		t.Fatalf("dial tcp: %v", err)
	}
	_, _ = tcpConn.Write([]byte("<14>1 2026-12-15T20:00:00Z host2 app2 - - - tcp message\n"))
	_, _ = tcpConn.Write([]byte(strings.Repeat("A", 600) + "\n"))
	_ = tcpConn.Close()

	// 3. Send TLS 1.2+
	tlsConn, err := tls.Dial("tcp", l.BoundTLSAddr(), &tls.Config{
		RootCAs:    pool,
		MinVersion: tls.VersionTLS12,
	})
	if err != nil {
		t.Fatalf("dial tls: %v", err)
	}
	_, _ = tlsConn.Write([]byte("<14>1 2026-12-15T20:00:00Z host3 app3 - - - tls message\n"))
	_ = tlsConn.Close()

	// 4. Plaintext to TLS port should fail handshake
	plainConn, err := net.Dial("tcp", l.BoundTLSAddr())
	if err == nil {
		_, _ = plainConn.Write([]byte("<14>plaintext\n"))
		_ = plainConn.Close()
	}

	deadline = time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		mu.Lock()
		n := len(got)
		mu.Unlock()
		if n >= 3 && l.Stats().DroppedOversize.Load() >= 1 {
			break
		}
		time.Sleep(25 * time.Millisecond)
	}

	mu.Lock()
	defer mu.Unlock()
	if len(got) != 3 {
		t.Fatalf("expected 3 valid envelopes (UDP, TCP, TLS), got %d", len(got))
	}
	for i, env := range got {
		if env.GetTenantId() != "tenant-syslog-site" {
			t.Errorf("env[%d] expected tenant-syslog-site, got %q", i, env.GetTenantId())
		}
	}
	if l.Stats().DroppedOversize.Load() < 1 {
		t.Errorf("expected DroppedOversize >= 1, got %d", l.Stats().DroppedOversize.Load())
	}
	if buf.Stats().Depth < 3 {
		t.Errorf("expected >= 3 records in sitebuf, got %d", buf.Stats().Depth)
	}
}

func TestListener_RateLimit(t *testing.T) {
	l, err := NewListener(Config{
		UDPAddr:        "127.0.0.1:0",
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

	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) && l.BoundUDPAddr() == "" {
		time.Sleep(10 * time.Millisecond)
	}

	conn, err := net.Dial("udp", l.BoundUDPAddr())
	if err != nil {
		t.Fatalf("dial udp: %v", err)
	}
	defer conn.Close()

	for i := 0; i < 10; i++ {
		_, _ = conn.Write([]byte("<14>1 2026-12-15T20:00:00Z h a - - - burst"))
	}

	time.Sleep(150 * time.Millisecond)
	if l.Stats().DroppedRateLimit.Load() == 0 {
		t.Errorf("expected DroppedRateLimit > 0, got 0")
	}
}
