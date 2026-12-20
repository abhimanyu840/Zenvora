package restapi

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/json"
	"errors"
	"fmt"
	"math/big"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/abhimanyu840/Zenvora/collectors/internal/vault"
	"github.com/abhimanyu840/Zenvora/mapper"
)

func TestSingleFlightLoginDedup(t *testing.T) {
	for _, method := range []string{http.MethodPost, http.MethodGet} {
		t.Run(method, func(t *testing.T) {
			var loginCalls atomic.Int32
			srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path == "/auth/login" && r.Method == method {
					loginCalls.Add(1)
					time.Sleep(40 * time.Millisecond)
					_ = json.NewEncoder(w).Encode(map[string]any{
						"token":      "sf-token-12345",
						"expires_in": 300,
					})
					return
				}
				http.Error(w, "unexpected", http.StatusNotFound)
			}))
			defer srv.Close()

			pool := x509.NewCertPool()
			pool.AddCert(srv.Certificate())
			creds := vault.NewStaticDevProvider(map[string]map[string]string{
				"tenants/t1/arr-1": {"username": "monitor", "password": "VerySecretPassword!"},
			})
			mgr := NewAuthManager(creds)
			target := Target{
				TenantID:             "t1",
				SiteID:               "dc1",
				TargetID:             "sf-" + method,
				BaseURL:              srv.URL,
				SecretRef:            "arr-1",
				AllowLoopbackForTest: true,
				RootCAs:              pool,
				Profile: mapper.Profile{
					AuthConfig: mapper.AuthConfig{
						Type:           "session_login",
						LoginPath:      "/auth/login",
						TokenGJSONPath: "token",
					},
				},
			}
			opts := AuthOptions{LoginMethod: method, TokenFrom: "body"}
			client := NewSSRFClient(target.ssrfPolicy())

			const workers = 16
			start := make(chan struct{})
			var wg sync.WaitGroup
			errs := make([]error, workers)
			authHeaders := make([]string, workers)

			for i := 0; i < workers; i++ {
				wg.Add(1)
				go func(idx int) {
					defer wg.Done()
					<-start
					req, _ := http.NewRequest(http.MethodGet, srv.URL+"/api/metrics", nil)
					errs[idx] = mgr.ApplyWithOptions(context.Background(), client, req, target, opts)
					authHeaders[idx] = req.Header.Get("Authorization")
				}(i)
			}
			close(start)
			wg.Wait()

			if got := loginCalls.Load(); got != 1 {
				t.Fatalf("expected exactly 1 single-flight %s login call, got %d", method, got)
			}
			for i := 0; i < workers; i++ {
				if errs[i] != nil {
					t.Fatalf("worker %d failed: %v", i, errs[i])
				}
				if authHeaders[i] != "Bearer sf-token-12345" {
					t.Fatalf("worker %d got unexpected Authorization header %q", i, authHeaders[i])
				}
			}
		})
	}
}

func TestLockoutProtection(t *testing.T) {
	var loginCalls atomic.Int32
	var shouldFail atomic.Bool
	shouldFail.Store(true)

	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/auth/login" {
			loginCalls.Add(1)
			if shouldFail.Load() {
				http.Error(w, "invalid credentials", http.StatusUnauthorized)
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"token": "recovered-tok-99", "expires_in": 300})
			return
		}
		http.Error(w, "unexpected", http.StatusNotFound)
	}))
	defer srv.Close()

	pool := x509.NewCertPool()
	pool.AddCert(srv.Certificate())
	creds := vault.NewStaticDevProvider(map[string]map[string]string{
		"tenants/t1/arr-lock": {"username": "monitor", "password": "BadPassword1234"},
	})

	now := time.Date(2026, 12, 13, 12, 0, 0, 0, time.UTC)
	mgr := NewAuthManager(creds)
	mgr.now = func() time.Time { return now }

	target := Target{
		TenantID:             "t1",
		SiteID:               "dc1",
		TargetID:             "lock-1",
		BaseURL:              srv.URL,
		SecretRef:            "arr-lock",
		AllowLoopbackForTest: true,
		RootCAs:              pool,
		Profile: mapper.Profile{
			AuthConfig: mapper.AuthConfig{
				Type:           "session_login",
				LoginPath:      "/auth/login",
				TokenGJSONPath: "token",
			},
		},
	}
	client := NewSSRFClient(target.ssrfPolicy())
	doApply := func() error {
		req, _ := http.NewRequest(http.MethodGet, srv.URL+"/api/metrics", nil)
		return mgr.ApplyWithOptions(context.Background(), client, req, target, AuthOptions{})
	}

	// Failure 1 -> sets 5m backoff floor.
	if err := doApply(); err == nil || errors.Is(err, ErrCredentialError) {
		t.Fatalf("expected non-lockout error on failure 1, got %v", err)
	}
	if loginCalls.Load() != 1 {
		t.Fatalf("expected 1 login call, got %d", loginCalls.Load())
	}

	// Before 5m elapsed -> suppressed by backoff, server NOT hit.
	now = now.Add(4 * time.Minute)
	if err := doApply(); !errors.Is(err, ErrAuthBackoff) {
		t.Fatalf("expected ErrAuthBackoff before 5m, got %v", err)
	}
	if loginCalls.Load() != 1 {
		t.Fatalf("expected server not hit during backoff, got %d calls", loginCalls.Load())
	}

	// Failure 2 -> after 5m, sets 15m backoff floor.
	now = now.Add(1 * time.Minute)
	if err := doApply(); err == nil || errors.Is(err, ErrCredentialError) {
		t.Fatalf("expected non-lockout error on failure 2, got %v", err)
	}
	if loginCalls.Load() != 2 {
		t.Fatalf("expected 2 login calls, got %d", loginCalls.Load())
	}

	// Before 15m elapsed -> suppressed.
	now = now.Add(14 * time.Minute)
	if err := doApply(); !errors.Is(err, ErrAuthBackoff) {
		t.Fatalf("expected ErrAuthBackoff before 15m, got %v", err)
	}
	if loginCalls.Load() != 2 {
		t.Fatalf("expected server not hit during 15m backoff, got %d calls", loginCalls.Load())
	}

	// Failure 3 -> enters ErrCredentialError hard stop.
	now = now.Add(1 * time.Minute)
	if err := doApply(); !errors.Is(err, ErrCredentialError) {
		t.Fatalf("expected ErrCredentialError on failure 3, got %v", err)
	}
	if loginCalls.Load() != 3 {
		t.Fatalf("expected 3 login calls, got %d", loginCalls.Load())
	}

	// 4th call (even hours later) must NOT hit the server.
	now = now.Add(24 * time.Hour)
	if err := doApply(); !errors.Is(err, ErrCredentialError) {
		t.Fatalf("expected ErrCredentialError on 4th call, got %v", err)
	}
	if loginCalls.Load() != 3 {
		t.Fatalf("expected server NOT hit after lockout, got %d calls", loginCalls.Load())
	}

	// ResetLockout restores login capability.
	shouldFail.Store(false)
	mgr.ResetLockout(target)
	if err := doApply(); err != nil {
		t.Fatalf("expected login success after ResetLockout, got %v", err)
	}
	if loginCalls.Load() != 4 {
		t.Fatalf("expected 4 login calls after reset + login, got %d", loginCalls.Load())
	}
}

func TestCookieAndCSRFHeaderEcho(t *testing.T) {
	var logoutSawToken string
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/rest/login_session":
			if r.Method != http.MethodGet {
				http.Error(w, "expected GET", http.StatusMethodNotAllowed)
				return
			}
			http.SetCookie(w, &http.Cookie{
				Name:  "auth_cookie",
				Value: "sess-cookie-xyz987",
				Path:  "/",
			})
			w.Header().Set("DELL-EMC-TOKEN", "csrf-token-abc123")
			w.WriteHeader(http.StatusOK)
		case "/api/rest/metrics":
			c, err := r.Cookie("auth_cookie")
			if err != nil || c.Value != "sess-cookie-xyz987" {
				http.Error(w, "missing cookie", http.StatusUnauthorized)
				return
			}
			if r.Header.Get("DELL-EMC-TOKEN") != "csrf-token-abc123" {
				http.Error(w, "missing csrf header", http.StatusForbidden)
				return
			}
			w.WriteHeader(http.StatusOK)
		case "/api/rest/logout":
			logoutSawToken = r.Header.Get("DELL-EMC-TOKEN")
			w.WriteHeader(http.StatusNoContent)
		default:
			http.Error(w, "not found", http.StatusNotFound)
		}
	}))
	defer srv.Close()

	pool := x509.NewCertPool()
	pool.AddCert(srv.Certificate())
	creds := vault.NewStaticDevProvider(map[string]map[string]string{
		"tenants/t1/pstore-1": {"username": "admin", "password": "PowerStorePassword!"},
	})
	mgr := NewAuthManager(creds)
	target := Target{
		TenantID:             "t1",
		SiteID:               "dc1",
		TargetID:             "pstore-1",
		BaseURL:              srv.URL,
		SecretRef:            "pstore-1",
		AllowLoopbackForTest: true,
		RootCAs:              pool,
		Profile: mapper.Profile{
			AuthConfig: mapper.AuthConfig{
				Type:      "session_login",
				LoginPath: "/api/rest/login_session",
			},
		},
	}
	opts := AuthOptions{
		LoginMethod:   http.MethodGet,
		UseCookieJar:  true,
		CaptureHeader: "DELL-EMC-TOKEN",
		EchoHeader:    "DELL-EMC-TOKEN",
		LogoutPath:    "/api/rest/logout",
	}

	client := NewSSRFClient(target.ssrfPolicy())
	client.Jar = mgr.JarFor(target)

	req, _ := http.NewRequest(http.MethodGet, srv.URL+"/api/rest/metrics", nil)
	if err := mgr.ApplyWithOptions(context.Background(), client, req, target, opts); err != nil {
		t.Fatalf("ApplyWithOptions failed: %v", err)
	}
	if req.Header.Get("DELL-EMC-TOKEN") != "csrf-token-abc123" {
		t.Fatalf("expected DELL-EMC-TOKEN echoed, got %q", req.Header.Get("DELL-EMC-TOKEN"))
	}
	resp, err := client.Do(req)
	if err != nil {
		t.Fatalf("metrics request failed: %v", err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 OK with cookie+CSRF, got %d", resp.StatusCode)
	}

	if err := mgr.Logout(context.Background(), client, target); err != nil {
		t.Fatalf("Logout failed: %v", err)
	}
	if logoutSawToken != "csrf-token-abc123" {
		t.Fatalf("expected logout to carry DELL-EMC-TOKEN, got %q", logoutSawToken)
	}
}

func TestExpiryRefresh80Percent(t *testing.T) {
	var loginCalls atomic.Int32
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		n := loginCalls.Add(1)
		_ = json.NewEncoder(w).Encode(map[string]any{
			"access_token": fmt.Sprintf("exp-tok-%d", n),
			"expires_in":   100,
		})
	}))
	defer srv.Close()

	pool := x509.NewCertPool()
	pool.AddCert(srv.Certificate())
	creds := vault.NewStaticDevProvider(map[string]map[string]string{
		"tenants/t1/oauth-1": {"client_id": "cid", "client_secret": "SuperSecretClient!"},
	})

	now := time.Date(2026, 12, 13, 12, 0, 0, 0, time.UTC)
	mgr := NewAuthManager(creds)
	mgr.now = func() time.Time { return now }

	target := Target{
		TenantID:             "t1",
		SiteID:               "dc1",
		TargetID:             "oauth-1",
		BaseURL:              srv.URL,
		SecretRef:            "oauth-1",
		AllowLoopbackForTest: true,
		RootCAs:              pool,
		Profile: mapper.Profile{
			AuthConfig: mapper.AuthConfig{
				Type:           "oauth2_client_credentials",
				LoginPath:      "/oauth/token",
				TokenGJSONPath: "access_token",
			},
		},
	}
	client := NewSSRFClient(target.ssrfPolicy())

	// Initial login at t=0.
	req1, _ := http.NewRequest(http.MethodGet, srv.URL+"/api/data", nil)
	if err := mgr.ApplyWithOptions(context.Background(), client, req1, target, AuthOptions{}); err != nil {
		t.Fatalf("Apply 1: %v", err)
	}
	if req1.Header.Get("Authorization") != "Bearer exp-tok-1" || loginCalls.Load() != 1 {
		t.Fatalf("unexpected initial auth: header=%q calls=%d", req1.Header.Get("Authorization"), loginCalls.Load())
	}

	// t=79s -> still reused (< 80%).
	now = now.Add(79 * time.Second)
	req2, _ := http.NewRequest(http.MethodGet, srv.URL+"/api/data", nil)
	if err := mgr.ApplyWithOptions(context.Background(), client, req2, target, AuthOptions{}); err != nil {
		t.Fatalf("Apply 2: %v", err)
	}
	if req2.Header.Get("Authorization") != "Bearer exp-tok-1" || loginCalls.Load() != 1 {
		t.Fatalf("expected cached token at 79s: header=%q calls=%d", req2.Header.Get("Authorization"), loginCalls.Load())
	}

	// t=80s -> refreshed (>= 80%).
	now = now.Add(1 * time.Second)
	req3, _ := http.NewRequest(http.MethodGet, srv.URL+"/api/data", nil)
	if err := mgr.ApplyWithOptions(context.Background(), client, req3, target, AuthOptions{}); err != nil {
		t.Fatalf("Apply 3: %v", err)
	}
	if req3.Header.Get("Authorization") != "Bearer exp-tok-2" || loginCalls.Load() != 2 {
		t.Fatalf("expected refreshed token at 80s: header=%q calls=%d", req3.Header.Get("Authorization"), loginCalls.Load())
	}
}

func TestClientCertMTLS(t *testing.T) {
	caCert, caKey := mustGenerateCA(t)
	serverTLSCert := mustIssueCert(t, caCert, caKey, "127.0.0.1", true)
	clientTLSCert := mustIssueCert(t, caCert, caKey, "zenvora-collector", false)

	caPool := x509.NewCertPool()
	caPool.AddCert(caCert)

	srv := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))
	srv.TLS = &tls.Config{
		MinVersion:   tls.VersionTLS12,
		Certificates: []tls.Certificate{serverTLSCert},
		ClientAuth:   tls.RequireAndVerifyClientCert,
		ClientCAs:    caPool,
	}
	srv.StartTLS()
	defer srv.Close()

	// Without ClientCert, mTLS handshake must fail.
	noCertClient := NewSSRFClient(SSRFPolicy{
		AllowLoopbackForTest: true,
		RootCAs:              caPool,
	})
	if _, err := noCertClient.Get(srv.URL); err == nil {
		t.Fatalf("expected mTLS request without client cert to fail")
	}

	// With ClientCert, mTLS handshake must succeed while keeping MinVersion TLS 1.2.
	mtlsClient := NewSSRFClient(SSRFPolicy{
		AllowLoopbackForTest: true,
		RootCAs:              caPool,
		ClientCert:           &clientTLSCert,
	})
	tr, ok := mtlsClient.Transport.(*http.Transport)
	if !ok || tr.TLSClientConfig.MinVersion != tls.VersionTLS12 {
		t.Fatalf("expected Transport TLSClientConfig.MinVersion == TLS 1.2")
	}
	resp, err := mtlsClient.Get(srv.URL)
	if err != nil {
		t.Fatalf("mTLS request with client cert failed: %v", err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 OK over mTLS, got %d", resp.StatusCode)
	}
}

func TestAuthLifecycleSecretRedaction(t *testing.T) {
	secrets := map[string]string{
		"password":      "TopSecretArrayPassword!",
		"client_secret": "OAuthSuperSecretValue99",
	}
	capturedToken := "eyJhbGciOiJIUzI1NiJ9.secret-payload"
	capturedCookie := "session_id=ultra-secret-cookie"

	rawErr := fmt.Errorf("%w: failed password=%s secret=%s token=%s cookie=%s",
		ErrSSRFBlocked, secrets["password"], secrets["client_secret"], capturedToken, capturedCookie)
	redacted := redactSensitiveErr(rawErr, secrets, capturedToken, capturedCookie)
	if !errors.Is(redacted, ErrSSRFBlocked) {
		t.Fatalf("expected ErrSSRFBlocked to remain detectable via errors.Is, got %v", redacted)
	}
	msg := redacted.Error()
	for _, leak := range []string{secrets["password"], secrets["client_secret"], capturedToken, capturedCookie} {
		if strings.Contains(msg, leak) {
			t.Fatalf("sensitive value %q leaked in error: %s", leak, msg)
		}
	}
}

func mustGenerateCA(t *testing.T) (*x509.Certificate, *ecdsa.PrivateKey) {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatalf("generate ca key: %v", err)
	}
	tmpl := &x509.Certificate{
		SerialNumber:          big.NewInt(1),
		Subject:               pkix.Name{CommonName: "test-ca"},
		NotBefore:             time.Now().Add(-time.Hour),
		NotAfter:              time.Now().Add(24 * time.Hour),
		KeyUsage:              x509.KeyUsageCertSign | x509.KeyUsageCRLSign,
		BasicConstraintsValid: true,
		IsCA:                  true,
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &key.PublicKey, key)
	if err != nil {
		t.Fatalf("create ca cert: %v", err)
	}
	cert, err := x509.ParseCertificate(der)
	if err != nil {
		t.Fatalf("parse ca cert: %v", err)
	}
	return cert, key
}

func mustIssueCert(t *testing.T, ca *x509.Certificate, caKey *ecdsa.PrivateKey, cn string, isServer bool) tls.Certificate {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatalf("generate cert key: %v", err)
	}
	tmpl := &x509.Certificate{
		SerialNumber: big.NewInt(time.Now().UnixNano()),
		Subject:      pkix.Name{CommonName: cn},
		NotBefore:    time.Now().Add(-time.Hour),
		NotAfter:     time.Now().Add(24 * time.Hour),
		KeyUsage:     x509.KeyUsageDigitalSignature,
	}
	if isServer {
		tmpl.ExtKeyUsage = []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth}
		tmpl.IPAddresses = []net.IP{net.ParseIP("127.0.0.1")}
	} else {
		tmpl.ExtKeyUsage = []x509.ExtKeyUsage{x509.ExtKeyUsageClientAuth}
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, ca, &key.PublicKey, caKey)
	if err != nil {
		t.Fatalf("issue cert: %v", err)
	}
	return tls.Certificate{
		Certificate: [][]byte{der},
		PrivateKey:  key,
	}
}
