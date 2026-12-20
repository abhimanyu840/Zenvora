package budget

import (
	"container/list"
	"math"
	"net/http"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"
)

// RejectReason classifies why a tenant budget or body-size check rejected a request.
type RejectReason string

const (
	// ReasonNone indicates the request was allowed.
	ReasonNone RejectReason = ""
	// ReasonRPS indicates the per-tenant request token bucket was exhausted (or tenantID was empty).
	ReasonRPS RejectReason = "rps"
	// ReasonInFlight indicates the per-tenant concurrent in-flight request cap was reached.
	ReasonInFlight RejectReason = "inflight"
	// ReasonCPUBudget indicates the per-tenant CPU/wall-time token bucket was exhausted.
	ReasonCPUBudget RejectReason = "cpu_budget"
	// ReasonBodySize indicates the HTTP request body exceeded the configured cap.
	ReasonBodySize RejectReason = "body_size"
)

// RejectFunc is an optional callback invoked when a tenant request is rejected.
// Implementers MUST NOT attach tenantID as a Prometheus metric label; it is
// intended only for throttled warning logs.
type RejectFunc func(profile string, reason RejectReason, tenantID string)

const (
	// DefaultRequestsPerSecond is the default steady-state token refill rate per tenant.
	DefaultRequestsPerSecond float64 = 200
	// DefaultBurst is the default token bucket capacity per tenant.
	DefaultBurst = 400
	// DefaultMaxInFlight is the default concurrent request cap per tenant.
	DefaultMaxInFlight = 32
	// DefaultAgentRequestsPerSecond is the higher default token refill rate for native agent mTLS gRPC.
	DefaultAgentRequestsPerSecond float64 = 1000
	// DefaultAgentBurst is the higher default token bucket capacity for native agent mTLS gRPC.
	DefaultAgentBurst = 2000
	// DefaultAgentMaxInFlight is the higher default concurrent request cap for native agent mTLS gRPC.
	DefaultAgentMaxInFlight = 128
	// DefaultCPUMsPerSecond is the default per-tenant CPU/wall-time refill rate in milliseconds per second.
	DefaultCPUMsPerSecond float64 = 200
	// DefaultCPUMsBurst is the default per-tenant CPU/wall-time burst capacity in milliseconds.
	DefaultCPUMsBurst float64 = 400
	// DefaultMaxTenants caps the LRU tenant table size to prevent unbounded memory growth.
	DefaultMaxTenants = 10_000
	// DefaultRetryAfterSeconds is the default Retry-After hint on 429 responses.
	DefaultRetryAfterSeconds = 1
	// DefaultMaxBodyBytes is the uniform default HTTP request body limit (16 MiB).
	DefaultMaxBodyBytes int64 = 16 << 20

	envTenantRPS              = "ZENVORA_TENANT_RPS"
	envTenantBurst            = "ZENVORA_TENANT_BURST"
	envTenantMaxInFlight      = "ZENVORA_TENANT_MAX_INFLIGHT"
	envAgentTenantRPS         = "ZENVORA_AGENT_TENANT_RPS"
	envAgentTenantBurst       = "ZENVORA_AGENT_TENANT_BURST"
	envAgentTenantMaxInFlight = "ZENVORA_AGENT_TENANT_MAX_INFLIGHT"
	envTenantCPUMsPerSec      = "ZENVORA_TENANT_CPU_MS_PER_SEC"
	envTenantCPUMsBurst       = "ZENVORA_TENANT_CPU_MS_BURST"

	tooManyRequestsBody = `{"error":{"code":"rate_limit_exceeded","message":"tenant request budget exceeded"}}`
)

// Config configures per-tenant rate, concurrency, and CPU-time budgets.
type Config struct {
	RequestsPerSecond float64
	Burst             int
	MaxInFlight       int
	CPUMsPerSecond    float64
	CPUMsBurst        float64
	MaxTenants        int
	RetryAfterSeconds int
}

// DefaultConfig returns sane production defaults for per-tenant HTTP budgets.
func DefaultConfig() Config {
	return Config{
		RequestsPerSecond: DefaultRequestsPerSecond,
		Burst:             DefaultBurst,
		MaxInFlight:       DefaultMaxInFlight,
		CPUMsPerSecond:    DefaultCPUMsPerSecond,
		CPUMsBurst:        DefaultCPUMsBurst,
		MaxTenants:        DefaultMaxTenants,
		RetryAfterSeconds: DefaultRetryAfterSeconds,
	}
}

func parsePositiveFloatEnv(envVar string) (float64, bool) {
	if raw := strings.TrimSpace(os.Getenv(envVar)); raw != "" {
		if v, err := strconv.ParseFloat(raw, 64); err == nil && v > 0 && !math.IsNaN(v) && !math.IsInf(v, 0) {
			return v, true
		}
	}
	return 0, false
}

func parsePositiveIntEnv(envVar string) (int, bool) {
	if raw := strings.TrimSpace(os.Getenv(envVar)); raw != "" {
		if v, err := strconv.Atoi(raw); err == nil && v > 0 {
			return v, true
		}
	}
	return 0, false
}

// MaxBodyBytesFromEnv parses a positive int64 HTTP body-size cap from envVar,
// falling back to fallback (or DefaultMaxBodyBytes if fallback <= 0) on empty,
// invalid, or non-positive values.
func MaxBodyBytesFromEnv(envVar string, fallback int64) int64 {
	if fallback <= 0 {
		fallback = DefaultMaxBodyBytes
	}
	if envVar == "" {
		return fallback
	}
	if raw := strings.TrimSpace(os.Getenv(envVar)); raw != "" {
		if v, err := strconv.ParseInt(raw, 10, 64); err == nil && v > 0 {
			return v
		}
	}
	return fallback
}

// FromEnv builds a Config starting from DefaultConfig and overriding with
// ZENVORA_TENANT_RPS, ZENVORA_TENANT_BURST, ZENVORA_TENANT_MAX_INFLIGHT,
// ZENVORA_TENANT_CPU_MS_PER_SEC, and ZENVORA_TENANT_CPU_MS_BURST when set to
// valid positive values.
func FromEnv() Config {
	cfg := DefaultConfig()
	if v, ok := parsePositiveFloatEnv(envTenantRPS); ok {
		cfg.RequestsPerSecond = v
	}
	if v, ok := parsePositiveIntEnv(envTenantBurst); ok {
		cfg.Burst = v
	}
	if v, ok := parsePositiveIntEnv(envTenantMaxInFlight); ok {
		cfg.MaxInFlight = v
	}
	if v, ok := parsePositiveFloatEnv(envTenantCPUMsPerSec); ok {
		cfg.CPUMsPerSecond = v
	}
	if v, ok := parsePositiveFloatEnv(envTenantCPUMsBurst); ok {
		cfg.CPUMsBurst = v
	} else {
		cfg.CPUMsBurst = 2 * cfg.CPUMsPerSecond
	}
	return cfg
}

// AgentFromEnv builds a higher-default Config for native agent mTLS gRPC
// ingestion using ZENVORA_AGENT_TENANT_RPS, ZENVORA_AGENT_TENANT_BURST, and
// ZENVORA_AGENT_TENANT_MAX_INFLIGHT when set to valid positive values.
func AgentFromEnv() Config {
	cfg := DefaultConfig()
	cfg.RequestsPerSecond = DefaultAgentRequestsPerSecond
	cfg.Burst = DefaultAgentBurst
	cfg.MaxInFlight = DefaultAgentMaxInFlight
	if v, ok := parsePositiveFloatEnv(envAgentTenantRPS); ok {
		cfg.RequestsPerSecond = v
	}
	if v, ok := parsePositiveIntEnv(envAgentTenantBurst); ok {
		cfg.Burst = v
	}
	if v, ok := parsePositiveIntEnv(envAgentTenantMaxInFlight); ok {
		cfg.MaxInFlight = v
	}
	return cfg
}

func normalizeConfig(cfg Config) Config {
	defaults := DefaultConfig()
	if cfg.RequestsPerSecond <= 0 || math.IsNaN(cfg.RequestsPerSecond) || math.IsInf(cfg.RequestsPerSecond, 0) {
		cfg.RequestsPerSecond = defaults.RequestsPerSecond
	}
	if cfg.Burst <= 0 {
		cfg.Burst = defaults.Burst
	}
	if cfg.MaxInFlight <= 0 {
		cfg.MaxInFlight = defaults.MaxInFlight
	}
	if cfg.CPUMsPerSecond <= 0 || math.IsNaN(cfg.CPUMsPerSecond) || math.IsInf(cfg.CPUMsPerSecond, 0) {
		cfg.CPUMsPerSecond = defaults.CPUMsPerSecond
	}
	if cfg.CPUMsBurst <= 0 || math.IsNaN(cfg.CPUMsBurst) || math.IsInf(cfg.CPUMsBurst, 0) {
		cfg.CPUMsBurst = 2 * cfg.CPUMsPerSecond
	}
	if cfg.MaxTenants <= 0 {
		cfg.MaxTenants = defaults.MaxTenants
	}
	if cfg.RetryAfterSeconds <= 0 {
		cfg.RetryAfterSeconds = defaults.RetryAfterSeconds
	}
	return cfg
}

type tenantEntry struct {
	tenantID      string
	tokens        float64
	lastRef       time.Time
	cpuTokens     float64
	lastCPURefill time.Time
	inFlight      int
	elem          *list.Element
}

// Limiter enforces per-tenant token-bucket rate limits, in-flight concurrency
// caps, and CPU/wall-time token buckets backed by a bounded LRU table keyed
// strictly by authenticated tenantID.
type Limiter struct {
	cfg Config

	mu      sync.Mutex
	lru     *list.List
	entries map[string]*tenantEntry
}

// NewLimiter constructs a Limiter with normalized configuration defaults.
func NewLimiter(cfg Config) *Limiter {
	return &Limiter{
		cfg:     normalizeConfig(cfg),
		lru:     list.New(),
		entries: make(map[string]*tenantEntry),
	}
}

// Acquire checks and reserves one request token and one in-flight slot for the
// given authenticated tenantID. Empty tenantID fails closed. On success, the
// returned release function is idempotent and must be called when request
// handling completes.
func (l *Limiter) Acquire(tenantID string) (release func(), ok bool, retryAfter int) {
	release, ok, retryAfter, _ = l.AcquireWithReason(tenantID)
	return release, ok, retryAfter
}

// AcquireWithReason behaves identically to Acquire and additionally returns
// the RejectReason when a request is rejected.
func (l *Limiter) AcquireWithReason(tenantID string) (release func(), ok bool, retryAfter int, reason RejectReason) {
	tenantID = strings.TrimSpace(tenantID)
	if tenantID == "" {
		return nil, false, l.cfg.RetryAfterSeconds, ReasonRPS
	}

	now := time.Now()

	l.mu.Lock()
	entry := l.getOrCreateEntryLocked(tenantID, now)

	if entry.inFlight >= l.cfg.MaxInFlight {
		l.mu.Unlock()
		return nil, false, l.cfg.RetryAfterSeconds, ReasonInFlight
	}

	if entry.tokens < 1.0 {
		l.mu.Unlock()
		return nil, false, l.cfg.RetryAfterSeconds, ReasonRPS
	}

	entry.tokens -= 1.0
	entry.inFlight++
	l.mu.Unlock()

	var once sync.Once
	release = func() {
		once.Do(func() {
			l.mu.Lock()
			if entry.inFlight > 0 {
				entry.inFlight--
			}
			l.mu.Unlock()
		})
	}
	return release, true, 0, ReasonNone
}

// AllowCPU checks whether the authenticated tenantID has positive CPU/wall-time
// budget available to execute a CEL mapping transform. Empty tenantID fails closed.
func (l *Limiter) AllowCPU(tenantID string) (ok bool, retryAfter int) {
	tenantID = strings.TrimSpace(tenantID)
	if tenantID == "" {
		return false, l.cfg.RetryAfterSeconds
	}

	now := time.Now()

	l.mu.Lock()
	entry := l.getOrCreateEntryLocked(tenantID, now)
	if entry.cpuTokens <= 0 {
		retryAfter = l.cfg.RetryAfterSeconds
		deficit := -entry.cpuTokens
		if l.cfg.CPUMsPerSecond > 0 && deficit > 0 {
			secs := int(math.Ceil(deficit / l.cfg.CPUMsPerSecond))
			if secs > retryAfter {
				retryAfter = secs
			}
		}
		l.mu.Unlock()
		return false, retryAfter
	}
	l.mu.Unlock()
	return true, 0
}

// ConsumeCPU deducts elapsed transform wall-time from the authenticated
// tenantID's CPU token bucket, clamping negative debt at -CPUMsBurst so a
// single stalled evaluation cannot permanently lock out a tenant.
func (l *Limiter) ConsumeCPU(tenantID string, elapsed time.Duration) {
	if elapsed <= 0 {
		return
	}
	tenantID = strings.TrimSpace(tenantID)
	if tenantID == "" {
		return
	}

	now := time.Now()
	ms := float64(elapsed) / float64(time.Millisecond)

	l.mu.Lock()
	entry := l.getOrCreateEntryLocked(tenantID, now)
	entry.cpuTokens -= ms
	minTokens := -l.cfg.CPUMsBurst
	if entry.cpuTokens < minTokens {
		entry.cpuTokens = minTokens
	}
	l.mu.Unlock()
}

func (l *Limiter) getOrCreateEntryLocked(tenantID string, now time.Time) *tenantEntry {
	if entry, exists := l.entries[tenantID]; exists {
		l.lru.MoveToFront(entry.elem)
		l.refillLocked(entry, now)
		l.refillCPULocked(entry, now)
		return entry
	}
	for len(l.entries) >= l.cfg.MaxTenants {
		back := l.lru.Back()
		if back == nil {
			break
		}
		victim := back.Value.(*tenantEntry)
		l.lru.Remove(back)
		delete(l.entries, victim.tenantID)
	}
	entry := &tenantEntry{
		tenantID:      tenantID,
		tokens:        float64(l.cfg.Burst),
		lastRef:       now,
		cpuTokens:     l.cfg.CPUMsBurst,
		lastCPURefill: now,
	}
	entry.elem = l.lru.PushFront(entry)
	l.entries[tenantID] = entry
	return entry
}

func (l *Limiter) refillLocked(entry *tenantEntry, now time.Time) {
	elapsed := now.Sub(entry.lastRef).Seconds()
	if elapsed <= 0 {
		return
	}
	entry.lastRef = now
	entry.tokens += elapsed * l.cfg.RequestsPerSecond
	maxTokens := float64(l.cfg.Burst)
	if entry.tokens > maxTokens {
		entry.tokens = maxTokens
	}
}

func (l *Limiter) refillCPULocked(entry *tenantEntry, now time.Time) {
	elapsed := now.Sub(entry.lastCPURefill).Seconds()
	if elapsed <= 0 {
		return
	}
	entry.lastCPURefill = now
	entry.cpuTokens += elapsed * l.cfg.CPUMsPerSecond
	if entry.cpuTokens > l.cfg.CPUMsBurst {
		entry.cpuTokens = l.cfg.CPUMsBurst
	}
}

// TenantCount returns the current number of tracked tenants in the LRU table.
func (l *Limiter) TenantCount() int {
	l.mu.Lock()
	defer l.mu.Unlock()
	return len(l.entries)
}

// WriteHTTPTooManyRequests writes a 429 Too Many Requests response with the
// Retry-After header and canonical JSON error envelope.
func WriteHTTPTooManyRequests(w http.ResponseWriter, retryAfter int) {
	if retryAfter <= 0 {
		retryAfter = DefaultRetryAfterSeconds
	}
	w.Header().Set("Retry-After", strconv.Itoa(retryAfter))
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusTooManyRequests)
	_, _ = w.Write([]byte(tooManyRequestsBody))
}
