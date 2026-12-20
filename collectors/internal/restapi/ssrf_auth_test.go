package restapi

import (
	"context"
	"crypto/x509"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/abhimanyu840/Zenvora/collectors/internal/vault"
	"github.com/abhimanyu840/Zenvora/mapper"
)

func TestConnectTimeSSRFDefense(t *testing.T) {
	ctx := context.Background()

	// 1. Metadata IP 169.254.169.254 must be blocked even when AllowPrivate=true.
	_, _, err := ValidateAndResolveURL(ctx, "https://169.254.169.254/latest/meta-data", SSRFPolicy{
		AllowPrivate:         true,
		AllowLoopbackForTest: true,
	})
	if !errors.Is(err, ErrSSRFBlocked) {
		t.Fatalf("expected ErrSSRFBlocked for metadata IP, got %v", err)
	}

	// 2. Loopback blocked by default even when AllowPrivate=true.
	_, _, err = ValidateAndResolveURL(ctx, "https://127.0.0.1:8443/redfish/v1", SSRFPolicy{
		AllowPrivate: true,
	})
	if !errors.Is(err, ErrSSRFBlocked) {
		t.Fatalf("expected ErrSSRFBlocked for loopback, got %v", err)
	}

	// 3. Plain http:// blocked unless AllowHTTP=true.
	_, _, err = ValidateAndResolveURL(ctx, "http://10.1.2.3/metrics", SSRFPolicy{
		AllowPrivate: true,
		AllowHTTP:    false,
	})
	if !errors.Is(err, ErrSSRFBlocked) {
		t.Fatalf("expected ErrSSRFBlocked for http scheme, got %v", err)
	}

	// 4. Private RFC1918 allowed only when AllowPrivate=true.
	_, _, err = ValidateAndResolveURL(ctx, "https://10.1.2.3/redfish/v1", SSRFPolicy{AllowPrivate: false})
	if !errors.Is(err, ErrSSRFBlocked) {
		t.Fatalf("expected ErrSSRFBlocked for private IP with AllowPrivate=false, got %v", err)
	}
	if _, ips, err := ValidateAndResolveURL(ctx, "https://10.1.2.3/redfish/v1", SSRFPolicy{AllowPrivate: true}); err != nil || len(ips) != 1 {
		t.Fatalf("expected private IP allowed when AllowPrivate=true, got err=%v ips=%v", err, ips)
	}

	// 5. Redirect to 169.254.169.254 must be blocked in CheckRedirect.
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, "https://169.254.169.254/latest/meta-data", http.StatusFound)
	}))
	defer srv.Close()

	pool := x509.NewCertPool()
	pool.AddCert(srv.Certificate())
	client := NewSSRFClient(SSRFPolicy{
		AllowLoopbackForTest: true,
		RootCAs:              pool,
	})
	if _, err := client.Get(srv.URL); !errors.Is(err, ErrSSRFBlocked) {
		t.Fatalf("expected redirect to metadata IP blocked with ErrSSRFBlocked, got %v", err)
	}

	// 6. IPv6 loopback and IPv4-mapped IPv6 metadata address must be blocked.
	if _, _, err := ValidateAndResolveURL(ctx, "https://[::1]:8443/redfish/v1", SSRFPolicy{
		AllowPrivate: true,
	}); !errors.Is(err, ErrSSRFBlocked) {
		t.Fatalf("expected IPv6 loopback blocked, got %v", err)
	}
	if _, _, err := ValidateAndResolveURL(ctx, "https://[::ffff:169.254.169.254]/latest/meta-data", SSRFPolicy{
		AllowPrivate:         true,
		AllowLoopbackForTest: true,
	}); !errors.Is(err, ErrSSRFBlocked) {
		t.Fatalf("expected IPv4-mapped IPv6 metadata IP blocked, got %v", err)
	}

	// 7. Redirect chain exceeding MaxRedirects must be blocked.
	var hops atomic.Int32
	loopSrv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		n := hops.Add(1)
		http.Redirect(w, r, "/hop-"+string(rune('0'+n)), http.StatusFound)
	}))
	defer loopSrv.Close()
	loopPool := x509.NewCertPool()
	loopPool.AddCert(loopSrv.Certificate())
	loopClient := NewSSRFClient(SSRFPolicy{
		AllowLoopbackForTest: true,
		MaxRedirects:         2,
		RootCAs:              loopPool,
	})
	if _, err := loopClient.Get(loopSrv.URL); !errors.Is(err, ErrSSRFBlocked) {
		t.Fatalf("expected redirect limit exceeded with ErrSSRFBlocked, got %v", err)
	}
}

func TestSessionLoginCacheAndRedaction(t *testing.T) {
	var loginCalls atomic.Int32
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/Baseurl/security/v1/sessions" {
			n := loginCalls.Add(1)
			_ = json.NewEncoder(w).Encode(map[string]string{"token": "tok-" + string(rune('0'+n))})
			return
		}
		http.Error(w, "unexpected path", http.StatusNotFound)
	}))
	defer srv.Close()

	pool := x509.NewCertPool()
	pool.AddCert(srv.Certificate())

	creds := vault.NewStaticDevProvider(map[string]map[string]string{
		"tenants/t1/hitachi-1": {"username": "sysadmin", "password": "SuperSecretPassword123"},
	})
	mgr := NewAuthManager(creds)

	target := Target{
		TenantID:             "t1",
		SiteID:               "dc1",
		TargetID:             "vsp-1",
		BaseURL:              srv.URL,
		SecretRef:            "hitachi-1",
		AllowLoopbackForTest: true,
		RootCAs:              pool,
		Profile: mapper.Profile{
			AuthConfig: mapper.AuthConfig{
				Type:           "session_login",
				LoginPath:      "/Baseurl/security/v1/sessions",
				TokenGJSONPath: "token",
				HeaderName:     "Authorization",
				HeaderPrefix:   "Bearer ",
			},
		},
	}

	client := NewSSRFClient(target.ssrfPolicy())
	req1, _ := http.NewRequest(http.MethodGet, srv.URL+"/Analyzer/v1/metrics", nil)
	if err := mgr.Apply(context.Background(), client, req1, target); err != nil {
		t.Fatalf("Apply 1: %v", err)
	}
	req2, _ := http.NewRequest(http.MethodGet, srv.URL+"/Analyzer/v1/metrics", nil)
	if err := mgr.Apply(context.Background(), client, req2, target); err != nil {
		t.Fatalf("Apply 2: %v", err)
	}
	if loginCalls.Load() != 1 {
		t.Fatalf("expected 1 cached session login, got %d", loginCalls.Load())
	}

	mgr.Invalidate(target)
	req3, _ := http.NewRequest(http.MethodGet, srv.URL+"/Analyzer/v1/metrics", nil)
	if err := mgr.Apply(context.Background(), client, req3, target); err != nil {
		t.Fatalf("Apply 3 after invalidate: %v", err)
	}
	if loginCalls.Load() != 2 {
		t.Fatalf("expected 2 session logins after invalidate, got %d", loginCalls.Load())
	}

	redacted := redactSecretErr(errors.New("failed with SuperSecretPassword123"), map[string]string{"password": "SuperSecretPassword123"})
	if strings.Contains(redacted.Error(), "SuperSecretPassword123") {
		t.Fatalf("secret leaked in error: %v", redacted)
	}
}
