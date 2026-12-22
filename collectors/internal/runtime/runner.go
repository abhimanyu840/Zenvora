package runtime

import (
	"context"
	"errors"
	"fmt"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/abhimanyu840/Zenvora/collectors/internal/ratelimit"
	"github.com/abhimanyu840/Zenvora/collectors/internal/vault"
)

const (
	// DefaultMaxConcurrentJobs caps concurrent target polls per collector process.
	DefaultMaxConcurrentJobs = 32
	// DefaultTargetTimeout bounds each individual target poll duration.
	DefaultTargetTimeout = 15 * time.Second
	// DefaultFailureThreshold is consecutive failures required to open a circuit breaker.
	DefaultFailureThreshold = 5
	// DefaultCooldown is how long an open circuit remains open before allowing a probe.
	DefaultCooldown = 60 * time.Second
)

// ErrorClass categorizes collector poll failures for health and alerting telemetry.
type ErrorClass string

const (
	ErrorClassAuth      ErrorClass = "auth"
	ErrorClassTimeout   ErrorClass = "timeout"
	ErrorClassNetwork   ErrorClass = "network"
	ErrorClassSSRF      ErrorClass = "ssrf"
	ErrorClassParse     ErrorClass = "parse"
	ErrorClassRateLimit ErrorClass = "rate_limit"
	ErrorClassUnknown   ErrorClass = "unknown"
)

// CircuitState represents the state of a per-target circuit breaker.
type CircuitState string

const (
	CircuitClosed   CircuitState = "closed"
	CircuitOpen     CircuitState = "open"
	CircuitHalfOpen CircuitState = "half_open"
)

// ErrCircuitOpen is returned when a target poll is short-circuited by an open breaker.
var ErrCircuitOpen = errors.New("circuit breaker open")

// RunnerConfig configures bounded concurrency, timeouts, circuit breaking, and rate limiting.
type RunnerConfig struct {
	MaxConcurrentJobs int
	TargetTimeout     time.Duration
	FailureThreshold  int
	Cooldown          time.Duration
	Limiter           *ratelimit.TargetLimiter
}

func (c RunnerConfig) withDefaults() RunnerConfig {
	if c.MaxConcurrentJobs <= 0 {
		c.MaxConcurrentJobs = DefaultMaxConcurrentJobs
	}
	if c.TargetTimeout <= 0 {
		c.TargetTimeout = DefaultTargetTimeout
	}
	if c.FailureThreshold <= 0 {
		c.FailureThreshold = DefaultFailureThreshold
	}
	if c.Cooldown <= 0 {
		c.Cooldown = DefaultCooldown
	}
	return c
}

// TargetKey uniquely identifies a polled target across tenant, site, target, and protocol.
type TargetKey struct {
	TenantID string
	SiteID   string
	TargetID string
	Protocol string
}

// String returns a canonical key string without secret material.
func (k TargetKey) String() string {
	return fmt.Sprintf("%s:%s:%s:%s", k.TenantID, k.SiteID, k.TargetID, k.Protocol)
}

// TargetHealth captures the latest health state for a single target (safe for /healthz and /readyz).
type TargetHealth struct {
	TenantID            string       `json:"tenant_id"`
	SiteID              string       `json:"site_id"`
	TargetID            string       `json:"target_id"`
	Protocol            string       `json:"protocol"`
	LastAttempt         time.Time    `json:"last_attempt,omitempty"`
	LastSuccess         time.Time    `json:"last_success,omitempty"`
	ConsecutiveFailures int          `json:"consecutive_failures"`
	ErrorClass          ErrorClass   `json:"error_class,omitempty"`
	LastError           string       `json:"last_error,omitempty"`
	CircuitState        CircuitState `json:"circuit_state"`
}

// HealthSummary aggregates target health and circuit states across the runner.
type HealthSummary struct {
	TotalTargets     int `json:"total_targets"`
	HealthyTargets   int `json:"healthy_targets"`
	DegradedTargets  int `json:"degraded_targets"`
	OpenCircuits     int `json:"open_circuits"`
	HalfOpenCircuits int `json:"half_open_circuits"`
	ClosedCircuits   int `json:"closed_circuits"`
}

// JobFunc executes a single target poll under the provided deadline-bounded context.
type JobFunc func(ctx context.Context) error

// TargetJob pairs a TargetKey with its polling function and optional redaction hints.
type TargetJob struct {
	Key          TargetKey
	Run          JobFunc
	SecretRef    string
	SecretValues []string
}

// CircuitBreaker implements a closed -> open -> half_open state machine per target.
type CircuitBreaker struct {
	mu                  sync.Mutex
	state               CircuitState
	consecutiveFailures int
	openedAt            time.Time
	failureThreshold    int
	cooldown            time.Duration
	probeInFlight       bool
	now                 func() time.Time
}

// NewCircuitBreaker constructs a CircuitBreaker in the closed state.
func NewCircuitBreaker(failureThreshold int, cooldown time.Duration) *CircuitBreaker {
	if failureThreshold <= 0 {
		failureThreshold = DefaultFailureThreshold
	}
	if cooldown <= 0 {
		cooldown = DefaultCooldown
	}
	return &CircuitBreaker{
		state:            CircuitClosed,
		failureThreshold: failureThreshold,
		cooldown:         cooldown,
		now:              time.Now,
	}
}

func (cb *CircuitBreaker) clock() time.Time {
	if cb.now != nil {
		return cb.now()
	}
	return time.Now()
}

// Allow reports whether a poll attempt is permitted. When an open circuit's cooldown
// has elapsed, Allow transitions to half_open and permits exactly one probe.
func (cb *CircuitBreaker) Allow() bool {
	cb.mu.Lock()
	defer cb.mu.Unlock()
	switch cb.state {
	case CircuitClosed:
		return true
	case CircuitOpen:
		if cb.clock().Sub(cb.openedAt) >= cb.cooldown {
			cb.state = CircuitHalfOpen
			cb.probeInFlight = true
			return true
		}
		return false
	case CircuitHalfOpen:
		if !cb.probeInFlight {
			cb.probeInFlight = true
			return true
		}
		return false
	default:
		cb.state = CircuitClosed
		return true
	}
}

// RecordSuccess resets the breaker to closed and clears failure count.
func (cb *CircuitBreaker) RecordSuccess() {
	cb.mu.Lock()
	defer cb.mu.Unlock()
	cb.state = CircuitClosed
	cb.consecutiveFailures = 0
	cb.openedAt = time.Time{}
	cb.probeInFlight = false
}

// RecordFailure increments failure count and opens the breaker when the threshold
// is reached or when a half-open probe fails.
func (cb *CircuitBreaker) RecordFailure() {
	cb.mu.Lock()
	defer cb.mu.Unlock()
	cb.consecutiveFailures++
	if cb.state == CircuitHalfOpen || cb.consecutiveFailures >= cb.failureThreshold {
		cb.state = CircuitOpen
		cb.openedAt = cb.clock()
		cb.probeInFlight = false
	}
}

// State returns the current breaker state.
func (cb *CircuitBreaker) State() CircuitState {
	cb.mu.Lock()
	defer cb.mu.Unlock()
	return cb.state
}

// ConsecutiveFailures returns the current consecutive failure counter.
func (cb *CircuitBreaker) ConsecutiveFailures() int {
	cb.mu.Lock()
	defer cb.mu.Unlock()
	return cb.consecutiveFailures
}

// ClassifyError maps a poll error into a bounded ErrorClass taxonomy.
func ClassifyError(err error) ErrorClass {
	if err == nil {
		return ""
	}
	if errors.Is(err, context.DeadlineExceeded) {
		return ErrorClassTimeout
	}
	if errors.Is(err, vault.ErrSecretNotFound) || errors.Is(err, vault.ErrInvalidPath) {
		return ErrorClassAuth
	}
	lower := strings.ToLower(err.Error())
	switch {
	case strings.Contains(lower, "deadline exceeded"),
		strings.Contains(lower, "context deadline"),
		strings.Contains(lower, "timed out"),
		strings.Contains(lower, "i/o timeout"),
		strings.Contains(lower, "timeout"):
		return ErrorClassTimeout
	case strings.Contains(lower, "ssrf"),
		strings.Contains(lower, "private ip"),
		strings.Contains(lower, "loopback"),
		strings.Contains(lower, "link-local"),
		strings.Contains(lower, "metadata ip"),
		strings.Contains(lower, "blocked ip"),
		strings.Contains(lower, "disallowed host"):
		return ErrorClassSSRF
	case strings.Contains(lower, "401"),
		strings.Contains(lower, "403"),
		strings.Contains(lower, "unauthorized"),
		strings.Contains(lower, "forbidden"),
		strings.Contains(lower, "permission denied"),
		strings.Contains(lower, "auth"),
		strings.Contains(lower, "credential"),
		strings.Contains(lower, "vault"):
		return ErrorClassAuth
	case strings.Contains(lower, "429"),
		strings.Contains(lower, "rate limit"),
		strings.Contains(lower, "rate_limit"),
		strings.Contains(lower, "too many requests"),
		strings.Contains(lower, "throttl"):
		return ErrorClassRateLimit
	case strings.Contains(lower, "decode"),
		strings.Contains(lower, "unmarshal"),
		strings.Contains(lower, "parse"),
		strings.Contains(lower, "json"),
		strings.Contains(lower, "syntax error"):
		return ErrorClassParse
	case strings.Contains(lower, "dial"),
		strings.Contains(lower, "connection refused"),
		strings.Contains(lower, "connection reset"),
		strings.Contains(lower, "broken pipe"),
		strings.Contains(lower, "no such host"),
		strings.Contains(lower, "network is unreachable"),
		strings.Contains(lower, "eof"):
		return ErrorClassNetwork
	default:
		return ErrorClassUnknown
	}
}

type targetEntry struct {
	breaker *CircuitBreaker
	health  TargetHealth
}

// Runner enforces bounded concurrency, per-target timeouts, optional rate limiting,
// per-target circuit breaking, redacted error recording, and health tracking.
type Runner struct {
	cfg     RunnerConfig
	mu      sync.Mutex
	targets map[string]*targetEntry
	now     func() time.Time
}

// NewRunner constructs a Runner with defaults applied to zero-valued RunnerConfig fields.
func NewRunner(cfg RunnerConfig) *Runner {
	return &Runner{
		cfg:     cfg.withDefaults(),
		targets: make(map[string]*targetEntry),
		now:     time.Now,
	}
}

func (r *Runner) clock() time.Time {
	if r.now != nil {
		return r.now()
	}
	return time.Now()
}

func (r *Runner) entryFor(key TargetKey) *targetEntry {
	id := key.String()
	r.mu.Lock()
	defer r.mu.Unlock()
	if e, ok := r.targets[id]; ok {
		return e
	}
	cb := NewCircuitBreaker(r.cfg.FailureThreshold, r.cfg.Cooldown)
	cb.now = r.now
	e := &targetEntry{
		breaker: cb,
		health: TargetHealth{
			TenantID:     key.TenantID,
			SiteID:       key.SiteID,
			TargetID:     key.TargetID,
			Protocol:     key.Protocol,
			CircuitState: CircuitClosed,
		},
	}
	r.targets[id] = e
	return e
}

// ExecuteTarget executes a single target poll with optional rate limiting, circuit
// breaking, timeout budget, error classification, redaction, and health updates.
func (r *Runner) ExecuteTarget(ctx context.Context, key TargetKey, fn JobFunc) error {
	return r.ExecuteTargetWithRedaction(ctx, key, "", nil, fn)
}

// ExecuteTargetWithRedaction executes a single target poll and redacts secretRef and
// secretValues from any error recorded into TargetHealth or returned to callers.
func (r *Runner) ExecuteTargetWithRedaction(ctx context.Context, key TargetKey, secretRef string, secretValues []string, fn JobFunc) error {
	if fn == nil {
		return errors.New("job function is required")
	}
	entry := r.entryFor(key)
	now := r.clock()

	if !entry.breaker.Allow() {
		r.mu.Lock()
		entry.health.LastAttempt = now
		entry.health.CircuitState = entry.breaker.State()
		r.mu.Unlock()
		return ErrCircuitOpen
	}

	if r.cfg.Limiter != nil {
		if err := r.cfg.Limiter.Wait(ctx, key.String()); err != nil {
			class := ClassifyError(err)
			redacted := vault.RedactSecretError(err, secretRef, secretValues...)
			r.mu.Lock()
			entry.health.LastAttempt = now
			entry.health.ErrorClass = class
			if redacted != nil {
				entry.health.LastError = redacted.Error()
			}
			entry.health.CircuitState = entry.breaker.State()
			r.mu.Unlock()
			return redacted
		}
	}

	runCtx, cancel := context.WithTimeout(ctx, r.cfg.TargetTimeout)
	defer cancel()

	err := fn(runCtx)
	finishedAt := r.clock()
	if err != nil {
		// Classify before redaction so sentinel errors like context.DeadlineExceeded
		// and vault.ErrSecretNotFound are matched accurately.
		class := ClassifyError(err)
		if errors.Is(runCtx.Err(), context.DeadlineExceeded) && class == ErrorClassUnknown {
			class = ErrorClassTimeout
		}
		redacted := vault.RedactSecretError(err, secretRef, secretValues...)
		entry.breaker.RecordFailure()

		r.mu.Lock()
		entry.health.LastAttempt = now
		entry.health.ConsecutiveFailures = entry.breaker.ConsecutiveFailures()
		entry.health.ErrorClass = class
		if redacted != nil {
			entry.health.LastError = redacted.Error()
		}
		entry.health.CircuitState = entry.breaker.State()
		r.mu.Unlock()
		return redacted
	}

	entry.breaker.RecordSuccess()
	r.mu.Lock()
	entry.health.LastAttempt = now
	entry.health.LastSuccess = finishedAt
	entry.health.ConsecutiveFailures = 0
	entry.health.ErrorClass = ""
	entry.health.LastError = ""
	entry.health.CircuitState = entry.breaker.State()
	r.mu.Unlock()
	return nil
}

// ExecuteBatch runs jobs with a bounded worker pool capped at MaxConcurrentJobs
// and returns an error slice aligned by index with jobs.
func (r *Runner) ExecuteBatch(ctx context.Context, jobs []TargetJob) []error {
	errs := make([]error, len(jobs))
	if len(jobs) == 0 {
		return errs
	}
	sem := make(chan struct{}, r.cfg.MaxConcurrentJobs)
	var wg sync.WaitGroup
	for i, job := range jobs {
		i := i
		job := job
		wg.Add(1)
		go func() {
			defer wg.Done()
			select {
			case sem <- struct{}{}:
				defer func() { <-sem }()
			case <-ctx.Done():
				errs[i] = ctx.Err()
				return
			}
			errs[i] = r.ExecuteTargetWithRedaction(ctx, job.Key, job.SecretRef, job.SecretValues, job.Run)
		}()
	}
	wg.Wait()
	return errs
}

// HealthSnapshot returns a deterministic, copy-safe slice of all tracked target health records.
func (r *Runner) HealthSnapshot() []TargetHealth {
	r.mu.Lock()
	out := make([]TargetHealth, 0, len(r.targets))
	for _, e := range r.targets {
		out = append(out, e.health)
	}
	r.mu.Unlock()
	sort.Slice(out, func(i, j int) bool {
		if out[i].TenantID != out[j].TenantID {
			return out[i].TenantID < out[j].TenantID
		}
		if out[i].SiteID != out[j].SiteID {
			return out[i].SiteID < out[j].SiteID
		}
		if out[i].TargetID != out[j].TargetID {
			return out[i].TargetID < out[j].TargetID
		}
		return out[i].Protocol < out[j].Protocol
	})
	return out
}

// Summary aggregates health and circuit-breaker counts across all tracked targets.
func (r *Runner) Summary() HealthSummary {
	r.mu.Lock()
	defer r.mu.Unlock()
	s := HealthSummary{TotalTargets: len(r.targets)}
	for _, e := range r.targets {
		switch e.health.CircuitState {
		case CircuitOpen:
			s.OpenCircuits++
		case CircuitHalfOpen:
			s.HalfOpenCircuits++
		default:
			s.ClosedCircuits++
		}
		if e.health.ConsecutiveFailures == 0 && e.health.CircuitState == CircuitClosed {
			s.HealthyTargets++
		} else {
			s.DegradedTargets++
		}
	}
	return s
}
