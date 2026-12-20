package auth

import (
	"container/list"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"net/http"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/credentials"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/peer"
	"google.golang.org/grpc/status"
)

const (
	defaultTokenCacheTTL        = 60 * time.Second
	minTokenCacheTTL            = 1 * time.Second
	maxTokenCacheTTL            = 300 * time.Second
	defaultTokenCacheMaxEntries = 10_000
	tokenCacheTTLEnvVar         = "ZENVORA_TOKEN_CACHE_TTL_SECONDS"
)

var (
	// ErrUnauthenticated indicates missing, malformed, unknown, or expired credentials.
	ErrUnauthenticated = errors.New("unauthenticated")
	// ErrAuthBackend indicates an internal failure querying the token verification store.
	ErrAuthBackend = errors.New("authentication backend error")
)

// Identity represents the verified tenant (and optional host) extracted from
// either an mTLS SPIFFE SAN certificate or a Bearer API token.
type Identity struct {
	TenantID string
	HostID   string
	Method   string // "mtls" or "bearer"
}

// TokenVerifier resolves a SHA-256 hex token digest to a tenant ID and expiry.
type TokenVerifier interface {
	VerifyToken(ctx context.Context, tokenHash string) (tenantID string, expiresAt time.Time, ok bool, err error)
}

// PostgresTokenVerifier verifies Bearer tokens via Postgres resolve_api_token($1).
type PostgresTokenVerifier struct {
	pool *pgxpool.Pool
}

// NewPostgresTokenVerifier constructs a TokenVerifier backed by pgxpool.
func NewPostgresTokenVerifier(pool *pgxpool.Pool) *PostgresTokenVerifier {
	return &PostgresTokenVerifier{pool: pool}
}

func (p *PostgresTokenVerifier) VerifyToken(ctx context.Context, tokenHash string) (string, time.Time, bool, error) {
	if p == nil || p.pool == nil {
		return "", time.Time{}, false, fmt.Errorf("%w: nil postgres pool", ErrAuthBackend)
	}
	var tenantID string
	var expiresAt sql.NullTime
	err := p.pool.QueryRow(ctx, `SELECT tenant_id::text, expires_at FROM resolve_api_token($1)`, tokenHash).Scan(&tenantID, &expiresAt)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return "", time.Time{}, false, nil
		}
		return "", time.Time{}, false, fmt.Errorf("%w: resolve_api_token: %v", ErrAuthBackend, err)
	}
	if expiresAt.Valid {
		return tenantID, expiresAt.Time, true, nil
	}
	return tenantID, time.Time{}, true, nil
}

type cachedToken struct {
	hash        string
	tenantID    string
	expiresAt   time.Time
	cachedUntil time.Time
}

// AuthOption configures DualAuthenticator.
type AuthOption func(*DualAuthenticator)

// WithCacheConfig overrides the Bearer token cache TTL and maximum entry count.
func WithCacheConfig(ttl time.Duration, maxEntries int) AuthOption {
	return func(a *DualAuthenticator) {
		if ttl > 0 {
			a.ttl = ttl
		}
		if maxEntries > 0 {
			a.maxEntries = maxEntries
		}
	}
}

// WithCacheTTLFromEnv reads ZENVORA_TOKEN_CACHE_TTL_SECONDS, clamping valid
// integer seconds to [1s, 300s] and falling back to defaultTokenCacheTTL (60s)
// when unset or unparseable.
func WithCacheTTLFromEnv() AuthOption {
	return func(a *DualAuthenticator) {
		a.ttl = tokenCacheTTLFromEnv(os.Getenv(tokenCacheTTLEnvVar))
	}
}

func tokenCacheTTLFromEnv(raw string) time.Duration {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return defaultTokenCacheTTL
	}
	secs, err := strconv.Atoi(raw)
	if err != nil {
		return defaultTokenCacheTTL
	}
	d := time.Duration(secs) * time.Second
	if d < minTokenCacheTTL {
		return minTokenCacheTTL
	}
	if d > maxTokenCacheTTL {
		return maxTokenCacheTTL
	}
	return d
}

// DualAuthenticator authenticates OTLP and Prometheus requests using either
// verified mTLS SPIFFE SANs or SHA-256 Bearer tokens with a bounded TTL cache.
type DualAuthenticator struct {
	verifier   TokenVerifier
	ttl        time.Duration
	maxEntries int

	mu    sync.Mutex
	cache map[string]*list.Element
	order *list.List
}

// NewDualAuthenticator creates a DualAuthenticator with a 60s TTL, 10,000-entry
// bounded cache.
func NewDualAuthenticator(verifier TokenVerifier, opts ...AuthOption) *DualAuthenticator {
	a := &DualAuthenticator{
		verifier:   verifier,
		ttl:        defaultTokenCacheTTL,
		maxEntries: defaultTokenCacheMaxEntries,
		cache:      make(map[string]*list.Element),
		order:      list.New(),
	}
	for _, opt := range opts {
		if opt != nil {
			opt(a)
		}
	}
	return a
}

// AuthenticateHTTP verifies an HTTP request via mTLS SPIFFE SAN first, then
// Authorization: Bearer <token>. Unauthenticated headers like X-Tenant-ID are ignored.
func (a *DualAuthenticator) AuthenticateHTTP(r *http.Request) (Identity, error) {
	return a.authenticateHTTP(r, false)
}

// AuthenticateHTTPNoCache verifies an HTTP request via mTLS SPIFFE SAN first,
// then Authorization: Bearer <token>, always bypassing the positive LRU cache
// for Bearer tokens and evicting any cached entry on failure, expiry, or error.
func (a *DualAuthenticator) AuthenticateHTTPNoCache(r *http.Request) (Identity, error) {
	return a.authenticateHTTP(r, true)
}

func (a *DualAuthenticator) authenticateHTTP(r *http.Request, bypassCache bool) (Identity, error) {
	if r == nil {
		return Identity{}, ErrUnauthenticated
	}
	if id, ok := extractHTTPSpiffeIdentity(r); ok {
		return id, nil
	}

	token, ok := extractBearerToken(r.Header.Get("Authorization"))
	if !ok {
		return Identity{}, ErrUnauthenticated
	}
	return a.verifyBearer(r.Context(), token, bypassCache)
}

func extractHTTPSpiffeIdentity(r *http.Request) (Identity, bool) {
	if r.TLS != nil && len(r.TLS.VerifiedChains) > 0 && len(r.TLS.VerifiedChains[0]) > 0 {
		if tenantID, hostID, err := ParseSpiffeSAN(r.TLS.VerifiedChains[0][0]); err == nil {
			return Identity{
				TenantID: tenantID,
				HostID:   hostID,
				Method:   "mtls",
			}, true
		}
	}
	return Identity{}, false
}

// AuthenticateGRPC verifies a gRPC incoming context via mTLS SPIFFE SAN first,
// then Authorization: Bearer <token> metadata.
func (a *DualAuthenticator) AuthenticateGRPC(ctx context.Context) (Identity, error) {
	if p, ok := peer.FromContext(ctx); ok && p != nil {
		if tlsInfo, ok := p.AuthInfo.(credentials.TLSInfo); ok &&
			len(tlsInfo.State.VerifiedChains) > 0 && len(tlsInfo.State.VerifiedChains[0]) > 0 {
			if tenantID, hostID, err := ParseSpiffeSAN(tlsInfo.State.VerifiedChains[0][0]); err == nil {
				return Identity{
					TenantID: tenantID,
					HostID:   hostID,
					Method:   "mtls",
				}, nil
			}
		}
	}

	md, ok := metadata.FromIncomingContext(ctx)
	if !ok {
		return Identity{}, status.Error(codes.Unauthenticated, "missing authentication credentials")
	}
	authValues := md.Get("authorization")
	if len(authValues) == 0 {
		return Identity{}, status.Error(codes.Unauthenticated, "missing authorization metadata")
	}
	token, ok := extractBearerToken(authValues[0])
	if !ok {
		return Identity{}, status.Error(codes.Unauthenticated, "invalid bearer authorization header")
	}

	id, err := a.verifyBearer(ctx, token, false)
	if err != nil {
		if errors.Is(err, ErrUnauthenticated) {
			return Identity{}, status.Error(codes.Unauthenticated, "invalid or expired bearer token")
		}
		return Identity{}, status.Error(codes.Internal, "token verification failed")
	}
	return id, nil
}

func (a *DualAuthenticator) verifyBearer(ctx context.Context, rawToken string, bypassCache bool) (Identity, error) {
	sum := sha256.Sum256([]byte(rawToken))
	tokenHash := hex.EncodeToString(sum[:])

	now := time.Now()
	if !bypassCache {
		if tenantID, ok := a.lookupCache(tokenHash, now); ok {
			return Identity{
				TenantID: tenantID,
				Method:   "bearer",
			}, nil
		}
	}

	if a.verifier == nil {
		if bypassCache {
			a.deleteCache(tokenHash)
		}
		return Identity{}, ErrUnauthenticated
	}

	tenantID, expiresAt, ok, err := a.verifier.VerifyToken(ctx, tokenHash)
	if err != nil {
		if bypassCache {
			a.deleteCache(tokenHash)
		}
		return Identity{}, fmt.Errorf("%w: %v", ErrAuthBackend, err)
	}
	if !ok || tenantID == "" {
		if bypassCache {
			a.deleteCache(tokenHash)
		}
		return Identity{}, ErrUnauthenticated
	}
	if !expiresAt.IsZero() && !expiresAt.After(now) {
		if bypassCache {
			a.deleteCache(tokenHash)
		}
		return Identity{}, ErrUnauthenticated
	}

	a.putCache(tokenHash, tenantID, expiresAt, now)
	return Identity{
		TenantID: tenantID,
		Method:   "bearer",
	}, nil
}

func (a *DualAuthenticator) deleteCache(tokenHash string) {
	if a == nil || tokenHash == "" {
		return
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.cache == nil {
		return
	}
	if elem, ok := a.cache[tokenHash]; ok {
		delete(a.cache, tokenHash)
		if a.order != nil {
			a.order.Remove(elem)
		}
	}
}

func (a *DualAuthenticator) lookupCache(tokenHash string, now time.Time) (string, bool) {
	a.mu.Lock()
	defer a.mu.Unlock()

	elem, ok := a.cache[tokenHash]
	if !ok {
		return "", false
	}
	entry := elem.Value.(*cachedToken)
	if now.After(entry.cachedUntil) || (!entry.expiresAt.IsZero() && !entry.expiresAt.After(now)) {
		a.order.Remove(elem)
		delete(a.cache, tokenHash)
		return "", false
	}
	a.order.MoveToBack(elem)
	return entry.tenantID, true
}

func (a *DualAuthenticator) putCache(tokenHash, tenantID string, expiresAt, now time.Time) {
	a.mu.Lock()
	defer a.mu.Unlock()

	if elem, ok := a.cache[tokenHash]; ok {
		entry := elem.Value.(*cachedToken)
		entry.tenantID = tenantID
		entry.expiresAt = expiresAt
		entry.cachedUntil = now.Add(a.ttl)
		a.order.MoveToBack(elem)
		return
	}

	for a.order.Len() >= a.maxEntries {
		oldest := a.order.Front()
		if oldest == nil {
			break
		}
		oldEntry := oldest.Value.(*cachedToken)
		delete(a.cache, oldEntry.hash)
		a.order.Remove(oldest)
	}

	entry := &cachedToken{
		hash:        tokenHash,
		tenantID:    tenantID,
		expiresAt:   expiresAt,
		cachedUntil: now.Add(a.ttl),
	}
	elem := a.order.PushBack(entry)
	a.cache[tokenHash] = elem
}

func (a *DualAuthenticator) cacheLen() int {
	a.mu.Lock()
	defer a.mu.Unlock()
	return len(a.cache)
}

func extractBearerToken(header string) (string, bool) {
	header = strings.TrimSpace(header)
	if len(header) < 7 || !strings.EqualFold(header[:7], "Bearer ") {
		return "", false
	}
	token := strings.TrimSpace(header[7:])
	if token == "" {
		return "", false
	}
	return token, true
}
