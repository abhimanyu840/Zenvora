package auth

import (
	"context"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"encoding/hex"
	"errors"
	"math/big"
	"net/http"
	"net/http/httptest"
	"net/url"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/credentials"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/peer"
	"google.golang.org/grpc/status"
)

type mockTokenVerifier struct {
	tokens map[string]struct {
		tenantID  string
		expiresAt time.Time
	}
	err   error
	calls atomic.Int32
}

func (m *mockTokenVerifier) VerifyToken(_ context.Context, tokenHash string) (string, time.Time, bool, error) {
	m.calls.Add(1)
	if m.err != nil {
		return "", time.Time{}, false, m.err
	}
	entry, ok := m.tokens[tokenHash]
	if !ok {
		return "", time.Time{}, false, nil
	}
	return entry.tenantID, entry.expiresAt, true, nil
}

func sha256Hex(raw string) string {
	sum := sha256.Sum256([]byte(raw))
	return hex.EncodeToString(sum[:])
}

func makeTestCertWithSAN(t *testing.T, sanURI string) *x509.Certificate {
	t.Helper()
	priv, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatalf("generate rsa key: %v", err)
	}
	u, err := url.Parse(sanURI)
	if err != nil {
		t.Fatalf("parse san uri: %v", err)
	}
	tmpl := &x509.Certificate{
		SerialNumber: big.NewInt(1),
		NotBefore:    time.Now().Add(-time.Hour),
		NotAfter:     time.Now().Add(time.Hour),
		URIs:         []*url.URL{u},
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &priv.PublicKey, priv)
	if err != nil {
		t.Fatalf("create certificate: %v", err)
	}
	cert, err := x509.ParseCertificate(der)
	if err != nil {
		t.Fatalf("parse certificate: %v", err)
	}
	return cert
}

func TestDualAuthenticatorHTTP(t *testing.T) {
	tenantA := uuid.New().String()
	validToken := "hb_live_test_token_123"
	expiredToken := "hb_live_expired_token"

	verifier := &mockTokenVerifier{
		tokens: map[string]struct {
			tenantID  string
			expiresAt time.Time
		}{
			sha256Hex(validToken): {
				tenantID:  tenantA,
				expiresAt: time.Now().Add(time.Hour),
			},
			sha256Hex(expiredToken): {
				tenantID:  tenantA,
				expiresAt: time.Now().Add(-time.Minute),
			},
		},
	}

	auth := NewDualAuthenticator(verifier, WithCacheConfig(60*time.Second, 2))

	t.Run("accepts valid mTLS SPIFFE SAN without Bearer", func(t *testing.T) {
		cert := makeTestCertWithSAN(t, "spiffe://zenvora/tenant/"+tenantA+"/host/web-01")
		req := httptest.NewRequest(http.MethodPost, "/v1/metrics", nil)
		req.TLS = &tls.ConnectionState{
			VerifiedChains: [][]*x509.Certificate{{cert}},
		}

		id, err := auth.AuthenticateHTTP(req)
		if err != nil {
			t.Fatalf("expected nil error, got %v", err)
		}
		if id.TenantID != tenantA || id.HostID != "web-01" || id.Method != "mtls" {
			t.Fatalf("unexpected identity: %+v", id)
		}
	})

	t.Run("accepts valid Bearer token and caches hit", func(t *testing.T) {
		before := verifier.calls.Load()
		req1 := httptest.NewRequest(http.MethodPost, "/v1/metrics", nil)
		req1.Header.Set("Authorization", "Bearer "+validToken)
		req1.Header.Set("X-Tenant-ID", uuid.New().String()) // must be ignored

		id1, err := auth.AuthenticateHTTP(req1)
		if err != nil {
			t.Fatalf("expected nil error, got %v", err)
		}
		if id1.TenantID != tenantA || id1.Method != "bearer" {
			t.Fatalf("unexpected identity: %+v", id1)
		}

		req2 := httptest.NewRequest(http.MethodPost, "/v1/metrics", nil)
		req2.Header.Set("Authorization", "Bearer "+validToken)
		id2, err := auth.AuthenticateHTTP(req2)
		if err != nil {
			t.Fatalf("expected nil error on cached call, got %v", err)
		}
		if id2.TenantID != tenantA {
			t.Fatalf("unexpected cached tenant: %s", id2.TenantID)
		}
		if got := verifier.calls.Load() - before; got != 1 {
			t.Fatalf("expected 1 verifier call due to cache hit, got %d", got)
		}
	})

	t.Run("rejects X-Tenant-ID only and missing/expired tokens", func(t *testing.T) {
		cases := []struct {
			name   string
			header string
		}{
			{name: "no auth header", header: ""},
			{name: "unknown token", header: "Bearer does-not-exist"},
			{name: "expired token", header: "Bearer " + expiredToken},
			{name: "non-bearer scheme", header: "Basic dXNlcjpwYXNz"},
		}
		for _, tc := range cases {
			t.Run(tc.name, func(t *testing.T) {
				req := httptest.NewRequest(http.MethodPost, "/v1/metrics", nil)
				req.Header.Set("X-Tenant-ID", tenantA)
				if tc.header != "" {
					req.Header.Set("Authorization", tc.header)
				}
				_, err := auth.AuthenticateHTTP(req)
				if !errors.Is(err, ErrUnauthenticated) {
					t.Fatalf("expected ErrUnauthenticated, got %v", err)
				}
			})
		}
	})

	t.Run("bounded cache evicts oldest when full", func(t *testing.T) {
		t1 := "tok-1"
		t2 := "tok-2"
		t3 := "tok-3"
		verifier.tokens[sha256Hex(t1)] = struct {
			tenantID  string
			expiresAt time.Time
		}{tenantID: tenantA, expiresAt: time.Now().Add(time.Hour)}
		verifier.tokens[sha256Hex(t2)] = struct {
			tenantID  string
			expiresAt time.Time
		}{tenantID: tenantA, expiresAt: time.Now().Add(time.Hour)}
		verifier.tokens[sha256Hex(t3)] = struct {
			tenantID  string
			expiresAt time.Time
		}{tenantID: tenantA, expiresAt: time.Now().Add(time.Hour)}

		boundedAuth := NewDualAuthenticator(verifier, WithCacheConfig(60*time.Second, 2))
		for _, tok := range []string{t1, t2, t3} {
			req := httptest.NewRequest(http.MethodPost, "/v1/metrics", nil)
			req.Header.Set("Authorization", "Bearer "+tok)
			if _, err := boundedAuth.AuthenticateHTTP(req); err != nil {
				t.Fatalf("auth failed for %s: %v", tok, err)
			}
		}
		if got := boundedAuth.cacheLen(); got != 2 {
			t.Fatalf("expected cache size capped at 2, got %d", got)
		}
	})
}

func TestDualAuthenticatorGRPC(t *testing.T) {
	tenantA := uuid.New().String()
	validToken := "hb_grpc_token"

	verifier := &mockTokenVerifier{
		tokens: map[string]struct {
			tenantID  string
			expiresAt time.Time
		}{
			sha256Hex(validToken): {
				tenantID:  tenantA,
				expiresAt: time.Now().Add(time.Hour),
			},
		},
	}
	auth := NewDualAuthenticator(verifier)

	t.Run("accepts mTLS peer in gRPC context", func(t *testing.T) {
		cert := makeTestCertWithSAN(t, "spiffe://zenvora/tenant/"+tenantA+"/host/db-01")
		ctx := peer.NewContext(context.Background(), &peer.Peer{
			AuthInfo: credentials.TLSInfo{
				State: tls.ConnectionState{
					VerifiedChains: [][]*x509.Certificate{{cert}},
				},
			},
		})
		id, err := auth.AuthenticateGRPC(ctx)
		if err != nil {
			t.Fatalf("expected nil error, got %v", err)
		}
		if id.TenantID != tenantA || id.HostID != "db-01" || id.Method != "mtls" {
			t.Fatalf("unexpected identity: %+v", id)
		}
	})

	t.Run("accepts Bearer metadata in gRPC context", func(t *testing.T) {
		ctx := metadata.NewIncomingContext(context.Background(), metadata.Pairs(
			"authorization", "Bearer "+validToken,
			"x-tenant-id", uuid.New().String(),
		))
		id, err := auth.AuthenticateGRPC(ctx)
		if err != nil {
			t.Fatalf("expected nil error, got %v", err)
		}
		if id.TenantID != tenantA || id.Method != "bearer" {
			t.Fatalf("unexpected identity: %+v", id)
		}
	})

	t.Run("rejects unauthenticated gRPC context with Unauthenticated", func(t *testing.T) {
		ctx := metadata.NewIncomingContext(context.Background(), metadata.Pairs("x-tenant-id", tenantA))
		_, err := auth.AuthenticateGRPC(ctx)
		if status.Code(err) != codes.Unauthenticated {
			t.Fatalf("expected codes.Unauthenticated, got %v", err)
		}
	})
}

func TestWithCacheTTLFromEnv(t *testing.T) {
	cases := []struct {
		name string
		raw  string
		want time.Duration
	}{
		{"unset defaults to 60s", "", 60 * time.Second},
		{"whitespace defaults to 60s", "   ", 60 * time.Second},
		{"invalid defaults to 60s", "notanint", 60 * time.Second},
		{"below min clamps to 1s", "0", 1 * time.Second},
		{"negative clamps to 1s", "-5", 1 * time.Second},
		{"valid 5s", "5", 5 * time.Second},
		{"valid 120s", "120", 120 * time.Second},
		{"above max clamps to 300s", "999", 300 * time.Second},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Setenv(tokenCacheTTLEnvVar, tc.raw)
			a := NewDualAuthenticator(nil, WithCacheTTLFromEnv())
			if a.ttl != tc.want {
				t.Fatalf("got ttl=%v, want %v", a.ttl, tc.want)
			}
		})
	}
}

func TestAuthenticateHTTPNoCache_BypassesPositiveCacheAndEvicts(t *testing.T) {
	tenantA := uuid.New().String()
	tok := "hb_live_revoke_me"
	tokHash := sha256Hex(tok)

	verifier := &mockTokenVerifier{
		tokens: map[string]struct {
			tenantID  string
			expiresAt time.Time
		}{
			tokHash: {
				tenantID:  tenantA,
				expiresAt: time.Now().Add(time.Hour),
			},
		},
	}
	a := NewDualAuthenticator(verifier, WithCacheConfig(60*time.Second, 16))

	// Populate positive cache via AuthenticateHTTP.
	req := httptest.NewRequest(http.MethodGet, "/v1/live/stream", nil)
	req.Header.Set("Authorization", "Bearer "+tok)
	id, err := a.AuthenticateHTTP(req)
	if err != nil {
		t.Fatalf("initial AuthenticateHTTP failed: %v", err)
	}
	if id.TenantID != tenantA || id.Method != "bearer" {
		t.Fatalf("unexpected identity: %+v", id)
	}
	if got := a.cacheLen(); got != 1 {
		t.Fatalf("expected cacheLen=1 after AuthenticateHTTP, got %d", got)
	}
	if got := verifier.calls.Load(); got != 1 {
		t.Fatalf("expected 1 verifier call, got %d", got)
	}

	// Revoke token in backing store.
	delete(verifier.tokens, tokHash)

	// Cached AuthenticateHTTP still hits cache before NoCache check.
	if _, err := a.AuthenticateHTTP(req); err != nil {
		t.Fatalf("expected cached hit before eviction, got %v", err)
	}
	if got := verifier.calls.Load(); got != 1 {
		t.Fatalf("expected cached hit not to call verifier, got %d calls", got)
	}

	// AuthenticateHTTPNoCache must bypass cache, fail closed, and evict entry.
	if _, err := a.AuthenticateHTTPNoCache(req); !errors.Is(err, ErrUnauthenticated) {
		t.Fatalf("expected ErrUnauthenticated from AuthenticateHTTPNoCache, got %v", err)
	}
	if got := verifier.calls.Load(); got != 2 {
		t.Fatalf("expected AuthenticateHTTPNoCache to hit verifier (calls=2), got %d", got)
	}
	if got := a.cacheLen(); got != 0 {
		t.Fatalf("expected revoked token evicted (cacheLen=0), got %d", got)
	}

	// Subsequent AuthenticateHTTP must now also fail closed.
	if _, err := a.AuthenticateHTTP(req); !errors.Is(err, ErrUnauthenticated) {
		t.Fatalf("expected ErrUnauthenticated after eviction, got %v", err)
	}
	if got := verifier.calls.Load(); got != 3 {
		t.Fatalf("expected 3rd verifier call after eviction, got %d", got)
	}

	// Also verify expired-on-recheck evicts and fails closed.
	verifier.tokens[tokHash] = struct {
		tenantID  string
		expiresAt time.Time
	}{
		tenantID:  tenantA,
		expiresAt: time.Now().Add(time.Hour),
	}
	if _, err := a.AuthenticateHTTP(req); err != nil {
		t.Fatalf("re-populate cache failed: %v", err)
	}
	if got := a.cacheLen(); got != 1 {
		t.Fatalf("expected cacheLen=1 after re-populate, got %d", got)
	}
	verifier.tokens[tokHash] = struct {
		tenantID  string
		expiresAt time.Time
	}{
		tenantID:  tenantA,
		expiresAt: time.Now().Add(-time.Second),
	}
	if _, err := a.AuthenticateHTTPNoCache(req); !errors.Is(err, ErrUnauthenticated) {
		t.Fatalf("expected ErrUnauthenticated for expired token on recheck, got %v", err)
	}
	if got := a.cacheLen(); got != 0 {
		t.Fatalf("expected expired token evicted (cacheLen=0), got %d", got)
	}
}

func TestAuthenticateHTTPNoCache_BackendErrorFailsClosedAndEvicts(t *testing.T) {
	tenantA := uuid.New().String()
	tok := "hb_live_backend_err"
	tokHash := sha256Hex(tok)

	verifier := &mockTokenVerifier{
		tokens: map[string]struct {
			tenantID  string
			expiresAt time.Time
		}{
			tokHash: {
				tenantID:  tenantA,
				expiresAt: time.Now().Add(time.Hour),
			},
		},
	}
	a := NewDualAuthenticator(verifier, WithCacheConfig(60*time.Second, 16))

	req := httptest.NewRequest(http.MethodGet, "/v1/live/stream", nil)
	req.Header.Set("Authorization", "Bearer "+tok)
	if _, err := a.AuthenticateHTTP(req); err != nil {
		t.Fatalf("initial auth failed: %v", err)
	}
	if got := a.cacheLen(); got != 1 {
		t.Fatalf("expected cacheLen=1, got %d", got)
	}

	verifier.err = errors.New("postgres unreachable")
	if _, err := a.AuthenticateHTTPNoCache(req); !errors.Is(err, ErrAuthBackend) {
		t.Fatalf("expected ErrAuthBackend, got %v", err)
	}
	if got := a.cacheLen(); got != 0 {
		t.Fatalf("expected cache entry evicted on backend error, got %d", got)
	}

	// Nil verifier + bypassCache must also evict and fail closed.
	a.verifier = nil
	a.putCache(tokHash, tenantA, time.Now().Add(time.Hour), time.Now())
	if _, err := a.AuthenticateHTTPNoCache(req); !errors.Is(err, ErrUnauthenticated) {
		t.Fatalf("expected ErrUnauthenticated with nil verifier, got %v", err)
	}
	if got := a.cacheLen(); got != 0 {
		t.Fatalf("expected cache entry evicted with nil verifier, got %d", got)
	}
}

func TestAuthenticateHTTPNoCache_PreservesMTLSSpiffe(t *testing.T) {
	tenantA := uuid.New().String()
	verifier := &mockTokenVerifier{}
	a := NewDualAuthenticator(verifier)

	cert := makeTestCertWithSAN(t, "spiffe://zenvora/tenant/"+tenantA+"/host/web-02")
	req := httptest.NewRequest(http.MethodGet, "/v1/live/stream", nil)
	req.TLS = &tls.ConnectionState{
		VerifiedChains: [][]*x509.Certificate{{cert}},
	}

	id, err := a.AuthenticateHTTPNoCache(req)
	if err != nil {
		t.Fatalf("expected nil error for valid mTLS SAN, got %v", err)
	}
	if id.TenantID != tenantA || id.HostID != "web-02" || id.Method != "mtls" {
		t.Fatalf("unexpected identity: %+v", id)
	}
	if got := verifier.calls.Load(); got != 0 {
		t.Fatalf("expected 0 token verifier calls for mTLS, got %d", got)
	}
}
