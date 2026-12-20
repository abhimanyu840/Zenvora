package restapi

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/cookiejar"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/abhimanyu840/Zenvora/collectors/internal/vault"
	"github.com/abhimanyu840/Zenvora/mapper"
	"github.com/tidwall/gjson"
)

const (
	defaultSessionTTL      = 10 * time.Minute
	defaultRefreshFraction = 0.80
	defaultMaxAuthFailures = 3
)

var (
	// [HUMAN REVIEW] ErrCredentialError signals a hard stop after consecutive login 401/403 failures.
	// Targets remain locked out until ResetLockout is explicitly called to avoid locking storage array accounts.
	ErrCredentialError = errors.New("credential error: target locked out after consecutive authentication failures")

	// ErrAuthBackoff signals that a target is temporarily suppressed under the retry backoff window.
	ErrAuthBackoff = errors.New("auth login suppressed by backoff window")

	defaultAuthBackoff = []time.Duration{5 * time.Minute, 15 * time.Minute, 60 * time.Minute}
)

// AuthOptions configures ST-10/ST-11 dynamic authentication lifecycle behavior per target.
type AuthOptions struct {
	LoginMethod     string          // GET or POST (default POST)
	TokenFrom       string          // body or header (empty preserves auto-detect: header then body)
	UseCookieJar    bool            // enable per-target http.CookieJar
	CaptureHeader   string          // response header to capture on login (e.g., DELL-EMC-TOKEN)
	EchoHeader      string          // request header to echo captured value onto (defaults to CaptureHeader)
	LogoutPath      string          // optional logout endpoint path for best-effort Logout
	RefreshFraction float64         // fraction of TTL at which to refresh token (default 0.80)
	MaxAuthFailures int             // consecutive 401/403 login failures before ErrCredentialError (default 3)
	BackoffSchedule []time.Duration // backoff durations on consecutive failures (default 5m, 15m, 60m)
}

func (o AuthOptions) normalized() AuthOptions {
	if o.RefreshFraction <= 0 || o.RefreshFraction > 1 {
		o.RefreshFraction = defaultRefreshFraction
	}
	if o.MaxAuthFailures <= 0 {
		o.MaxAuthFailures = defaultMaxAuthFailures
	}
	if len(o.BackoffSchedule) == 0 {
		o.BackoffSchedule = defaultAuthBackoff
	}
	return o
}

type authHTTPStatusError struct {
	status int
}

func (e authHTTPStatusError) Error() string {
	return fmt.Sprintf("auth login returned status %d", e.status)
}

type cachedAuthToken struct {
	headerName  string
	headerValue string
	rawToken    string
	echoHeader  string
	echoValue   string
	logoutPath  string
	cookieVals  []string
	expiresAt   time.Time
}

type inflightCall struct {
	done chan struct{}
	tok  cachedAuthToken
	err  error
}

type lockoutState struct {
	failures        int
	retryAfter      time.Time
	credentialError bool
}

// AuthManager resolves Vault secrets and handles session_login / oauth2 / basic / bearer tokens.
type AuthManager struct {
	creds    vault.CredentialProvider
	mu       sync.Mutex
	tokens   map[string]cachedAuthToken
	jars     map[string]http.CookieJar
	inflight map[string]*inflightCall
	lockouts map[string]*lockoutState
	now      func() time.Time
}

// NewAuthManager creates an AuthManager backed by a Vault CredentialProvider.
func NewAuthManager(creds vault.CredentialProvider) *AuthManager {
	return &AuthManager{
		creds:    creds,
		tokens:   make(map[string]cachedAuthToken),
		jars:     make(map[string]http.CookieJar),
		inflight: make(map[string]*inflightCall),
		lockouts: make(map[string]*lockoutState),
		now:      time.Now,
	}
}

func (m *AuthManager) clockNow() time.Time {
	if m.now != nil {
		return m.now()
	}
	return time.Now()
}

func targetCacheKey(t Target) string {
	return t.TenantID + ":" + t.SiteID + ":" + t.TargetID
}

// JarFor returns the per-target http.CookieJar, initializing it lazily if needed.
func (m *AuthManager) JarFor(target Target) http.CookieJar {
	key := targetCacheKey(target)
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.jarForKeyLocked(key)
}

func (m *AuthManager) jarForKeyLocked(key string) http.CookieJar {
	if jar, ok := m.jars[key]; ok {
		return jar
	}
	jar, _ := cookiejar.New(nil)
	m.jars[key] = jar
	return jar
}

// Invalidate drops any cached session/oauth token for the target (e.g., on HTTP 401).
func (m *AuthManager) Invalidate(t Target) {
	m.mu.Lock()
	delete(m.tokens, targetCacheKey(t))
	m.mu.Unlock()
}

// ResetLockout clears consecutive login failure counts and credential_error lockout state for a target.
func (m *AuthManager) ResetLockout(t Target) {
	m.mu.Lock()
	delete(m.lockouts, targetCacheKey(t))
	m.mu.Unlock()
}

// Apply injects authentication headers onto req according to target.Profile.AuthConfig.
func (m *AuthManager) Apply(ctx context.Context, client *http.Client, req *http.Request, target Target) error {
	return m.ApplyWithOptions(ctx, client, req, target, AuthOptions{})
}

// ApplyWithOptions injects authentication headers (and optional cookie jar/CSRF echo) onto req
// with single-flight login deduplication, expiry-aware refresh, and lockout protection.
func (m *AuthManager) ApplyWithOptions(ctx context.Context, client *http.Client, req *http.Request, target Target, opts AuthOptions) error {
	opts = opts.normalized()
	cfg := target.Profile.AuthConfig
	authType := strings.ToLower(strings.TrimSpace(cfg.Type))
	if authType == "" || authType == "none" {
		return nil
	}

	if m.creds == nil {
		return errors.New("credential provider is required for authenticated target")
	}
	secrets, err := m.creds.GetSecret(ctx, target.TenantID, target.SecretRef)
	if err != nil {
		return fmt.Errorf("fetch vault secret: %w", err)
	}

	switch authType {
	case "basic":
		user := secrets["username"]
		pass := secrets["password"]
		if user == "" || pass == "" {
			return errors.New("basic auth requires username and password in vault secret")
		}
		req.SetBasicAuth(user, pass)
		return nil

	case "bearer_static":
		tok := strings.TrimSpace(secrets["token"])
		if tok == "" {
			return errors.New("bearer_static auth requires token in vault secret")
		}
		hName, hPrefix := normalizeHeader(cfg)
		req.Header.Set(hName, hPrefix+tok)
		return nil

	case "session_login", "oauth2_client_credentials":
		key := targetCacheKey(target)
		now := m.clockNow()

		m.mu.Lock()
		// [HUMAN REVIEW] Check lockout state before serving or initiating any login attempt.
		if err := m.checkLockoutLocked(key, now); err != nil {
			m.mu.Unlock()
			return err
		}
		if cached, ok := m.tokens[key]; ok && now.Before(cached.expiresAt) {
			m.mu.Unlock()
			applyTokenHeaders(req, cached)
			return nil
		}
		if call, ok := m.inflight[key]; ok {
			m.mu.Unlock()
			select {
			case <-call.done:
				if call.err != nil {
					return call.err
				}
				applyTokenHeaders(req, call.tok)
				return nil
			case <-ctx.Done():
				return ctx.Err()
			}
		}
		call := &inflightCall{done: make(chan struct{})}
		m.inflight[key] = call
		var jar http.CookieJar
		if opts.UseCookieJar {
			jar = m.jarForKeyLocked(key)
		}
		m.mu.Unlock()

		loginClient := client
		if opts.UseCookieJar && client != nil {
			copied := *client
			copied.Jar = jar
			loginClient = &copied
		}

		tok, rawSensitive, fetchErr := m.fetchDynamicToken(ctx, loginClient, target, cfg, secrets, opts)
		doneNow := m.clockNow()

		m.mu.Lock()
		delete(m.inflight, key)
		if fetchErr != nil {
			redacted := redactSensitiveErr(fetchErr, secrets, rawSensitive...)
			var statusErr authHTTPStatusError
			if errors.As(fetchErr, &statusErr) && (statusErr.status == http.StatusUnauthorized || statusErr.status == http.StatusForbidden) {
				redacted = m.recordAuthFailureLocked(key, doneNow, opts, statusErr.status)
			}
			call.err = redacted
			close(call.done)
			m.mu.Unlock()
			return redacted
		}
		delete(m.lockouts, key)
		m.tokens[key] = tok
		call.tok = tok
		close(call.done)
		m.mu.Unlock()

		applyTokenHeaders(req, tok)
		return nil

	default:
		return fmt.Errorf("unsupported auth type %q", cfg.Type)
	}
}

// Logout performs a best-effort call to the target's logout path (if configured) and clears cached state.
func (m *AuthManager) Logout(ctx context.Context, client *http.Client, target Target) error {
	key := targetCacheKey(target)
	m.mu.Lock()
	cached, ok := m.tokens[key]
	jar := m.jars[key]
	delete(m.tokens, key)
	delete(m.jars, key)
	m.mu.Unlock()

	if !ok || strings.TrimSpace(cached.logoutPath) == "" || client == nil {
		return nil
	}
	logoutURL, err := resolveURL(target.BaseURL, cached.logoutPath)
	if err != nil {
		return redactSensitiveErr(fmt.Errorf("resolve logout_path: %w", err), nil, cached.rawToken, cached.echoValue)
	}
	if _, _, err := ValidateAndResolveURL(ctx, logoutURL, target.ssrfPolicy()); err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, logoutURL, nil)
	if err != nil {
		return err
	}
	applyTokenHeaders(req, cached)

	logoutClient := client
	if jar != nil {
		copied := *client
		copied.Jar = jar
		logoutClient = &copied
	}
	resp, err := logoutClient.Do(req)
	if err != nil {
		return redactSensitiveErr(fmt.Errorf("logout request failed: %w", err), nil, append([]string{cached.rawToken, cached.echoValue}, cached.cookieVals...)...)
	}
	_ = resp.Body.Close()
	return nil
}

func (m *AuthManager) checkLockoutLocked(key string, now time.Time) error {
	st := m.lockouts[key]
	if st == nil {
		return nil
	}
	if st.credentialError {
		return ErrCredentialError
	}
	if now.Before(st.retryAfter) {
		return fmt.Errorf("%w: retry after %s", ErrAuthBackoff, st.retryAfter.Sub(now).Round(time.Second))
	}
	return nil
}

// [HUMAN REVIEW] Lockout protection escalates backoff (5m -> 15m -> 60m) and enters ErrCredentialError
// at MaxAuthFailures (default 3) consecutive 401/403 login responses until manual ResetLockout.
func (m *AuthManager) recordAuthFailureLocked(key string, now time.Time, opts AuthOptions, status int) error {
	st := m.lockouts[key]
	if st == nil {
		st = &lockoutState{}
		m.lockouts[key] = st
	}
	st.failures++
	idx := st.failures - 1
	if idx >= len(opts.BackoffSchedule) {
		idx = len(opts.BackoffSchedule) - 1
	}
	st.retryAfter = now.Add(opts.BackoffSchedule[idx])
	if st.failures >= opts.MaxAuthFailures {
		st.credentialError = true
		return fmt.Errorf("%w: %d consecutive auth failures (status %d)", ErrCredentialError, st.failures, status)
	}
	return fmt.Errorf("auth login returned status %d (failure %d/%d, retry after %s)", status, st.failures, opts.MaxAuthFailures, opts.BackoffSchedule[idx])
}

func applyTokenHeaders(req *http.Request, tok cachedAuthToken) {
	if tok.headerName != "" && tok.headerValue != "" {
		req.Header.Set(tok.headerName, tok.headerValue)
	}
	if tok.echoHeader != "" && tok.echoValue != "" {
		req.Header.Set(tok.echoHeader, tok.echoValue)
	}
}

func (m *AuthManager) fetchDynamicToken(
	ctx context.Context,
	client *http.Client,
	target Target,
	cfg mapper.AuthConfig,
	secrets map[string]string,
	opts AuthOptions,
) (cachedAuthToken, []string, error) {
	loginURL, err := resolveURL(target.BaseURL, cfg.LoginPath)
	if err != nil {
		return cachedAuthToken{}, nil, fmt.Errorf("resolve login_path: %w", err)
	}
	if _, _, err := ValidateAndResolveURL(ctx, loginURL, target.ssrfPolicy()); err != nil {
		return cachedAuthToken{}, nil, err
	}

	method := strings.ToUpper(strings.TrimSpace(opts.LoginMethod))
	if method == "" {
		method = http.MethodPost
	}
	if method != http.MethodGet && method != http.MethodPost {
		return cachedAuthToken{}, nil, fmt.Errorf("unsupported login method %q", opts.LoginMethod)
	}

	var req *http.Request
	if method == http.MethodGet {
		req, err = http.NewRequestWithContext(ctx, http.MethodGet, loginURL, nil)
		if err != nil {
			return cachedAuthToken{}, nil, err
		}
		if u, p := secrets["username"], secrets["password"]; u != "" && p != "" {
			req.SetBasicAuth(u, p)
		}
	} else if strings.EqualFold(cfg.Type, "oauth2_client_credentials") {
		form := url.Values{}
		form.Set("grant_type", "client_credentials")
		form.Set("client_id", secrets["client_id"])
		form.Set("client_secret", secrets["client_secret"])
		req, err = http.NewRequestWithContext(ctx, http.MethodPost, loginURL, strings.NewReader(form.Encode()))
		if err != nil {
			return cachedAuthToken{}, nil, err
		}
		req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	} else {
		bodyMap := map[string]string{}
		if u := secrets["username"]; u != "" {
			bodyMap["userId"] = u
			bodyMap["username"] = u
		}
		if p := secrets["password"]; p != "" {
			bodyMap["password"] = p
		}
		rawPayload, _ := json.Marshal(bodyMap)
		req, err = http.NewRequestWithContext(ctx, http.MethodPost, loginURL, bytes.NewReader(rawPayload))
		if err != nil {
			return cachedAuthToken{}, nil, err
		}
		req.Header.Set("Content-Type", "application/json")
		if u, p := secrets["username"], secrets["password"]; u != "" && p != "" {
			req.SetBasicAuth(u, p)
		}
	}

	resp, err := client.Do(req)
	if err != nil {
		return cachedAuthToken{}, nil, fmt.Errorf("auth request failed: %w", err)
	}
	defer func() { _ = resp.Body.Close() }()

	bodyBytes, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return cachedAuthToken{}, nil, fmt.Errorf("read auth response: %w", err)
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return cachedAuthToken{}, nil, authHTTPStatusError{status: resp.StatusCode}
	}

	var sensitive []string
	var cookieVals []string
	for _, c := range resp.Cookies() {
		if c.Value != "" {
			cookieVals = append(cookieVals, c.Value)
			sensitive = append(sensitive, c.Value)
		}
	}

	var echoHeader, echoValue string
	if ch := strings.TrimSpace(opts.CaptureHeader); ch != "" {
		echoValue = strings.TrimSpace(resp.Header.Get(ch))
		if echoValue != "" {
			sensitive = append(sensitive, echoValue)
			echoHeader = strings.TrimSpace(opts.EchoHeader)
			if echoHeader == "" {
				echoHeader = ch
			}
		}
	}

	gjsonPath := strings.TrimSpace(cfg.TokenGJSONPath)
	if gjsonPath == "" {
		if strings.EqualFold(cfg.Type, "oauth2_client_credentials") {
			gjsonPath = "access_token"
		} else {
			gjsonPath = "token"
		}
	}

	var token string
	tokenFrom := strings.ToLower(strings.TrimSpace(opts.TokenFrom))
	switch tokenFrom {
	case "header":
		token = strings.TrimSpace(resp.Header.Get(gjsonPath))
	case "body":
		if res := gjson.GetBytes(bodyBytes, gjsonPath); res.Exists() {
			token = strings.TrimSpace(res.String())
		}
	default:
		// Support header-based session tokens (e.g., Brocade FOS returns Authorization header on /rest/login).
		if hdrVal := strings.TrimSpace(resp.Header.Get(gjsonPath)); hdrVal != "" {
			token = hdrVal
		} else if res := gjson.GetBytes(bodyBytes, gjsonPath); res.Exists() {
			token = strings.TrimSpace(res.String())
		}
	}
	if token != "" {
		sensitive = append(sensitive, token)
	}

	// Allow cookie/CSRF-only session logins (e.g., Dell PowerStore GET /api/rest/login_session).
	if token == "" && echoValue == "" && !(opts.UseCookieJar && len(cookieVals) > 0) {
		return cachedAuthToken{}, sensitive, fmt.Errorf("auth token not found at %q", gjsonPath)
	}

	ttl := defaultSessionTTL
	if exp := gjson.GetBytes(bodyBytes, "expires_in").Int(); exp > 0 {
		ttl = time.Duration(exp) * time.Second
	}
	refreshAfter := time.Duration(float64(ttl) * opts.RefreshFraction)

	var hName, hValue string
	if token != "" {
		var hPrefix string
		hName, hPrefix = normalizeHeader(cfg)
		hValue = hPrefix + token
		sensitive = append(sensitive, hValue)
	}

	return cachedAuthToken{
		headerName:  hName,
		headerValue: hValue,
		rawToken:    token,
		echoHeader:  echoHeader,
		echoValue:   echoValue,
		logoutPath:  strings.TrimSpace(opts.LogoutPath),
		cookieVals:  cookieVals,
		expiresAt:   m.clockNow().Add(refreshAfter),
	}, sensitive, nil
}

func normalizeHeader(cfg mapper.AuthConfig) (string, string) {
	name := strings.TrimSpace(cfg.HeaderName)
	if name == "" {
		name = "Authorization"
	}
	prefix := cfg.HeaderPrefix
	if prefix == "" && strings.EqualFold(name, "Authorization") && !strings.EqualFold(cfg.TokenGJSONPath, "Authorization") {
		prefix = "Bearer "
	}
	return name, prefix
}

func redactSecretErr(err error, secrets map[string]string) error {
	return redactSensitiveErr(err, secrets)
}

// [HUMAN REVIEW] Redacts secrets, extracted tokens, echoed headers, and cookie values from returned errors.
func redactSensitiveErr(err error, secrets map[string]string, extraValues ...string) error {
	if err == nil {
		return nil
	}
	msg := err.Error()
	for _, v := range secrets {
		if len(v) >= 4 {
			msg = strings.ReplaceAll(msg, v, "[REDACTED]")
		}
	}
	for _, v := range extraValues {
		if len(v) >= 4 {
			msg = strings.ReplaceAll(msg, v, "[REDACTED]")
		}
	}
	if errors.Is(err, ErrSSRFBlocked) {
		return fmt.Errorf("%w: %s", ErrSSRFBlocked, msg)
	}
	if errors.Is(err, ErrCredentialError) {
		return fmt.Errorf("%w: %s", ErrCredentialError, msg)
	}
	return errors.New(msg)
}

func resolveURL(baseURL, pathOrURL string) (string, error) {
	base, err := url.Parse(strings.TrimSpace(baseURL))
	if err != nil {
		return "", err
	}
	ref, err := url.Parse(strings.TrimSpace(pathOrURL))
	if err != nil {
		return "", err
	}
	return base.ResolveReference(ref).String(), nil
}
