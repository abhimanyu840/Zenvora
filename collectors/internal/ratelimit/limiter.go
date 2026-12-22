package ratelimit

import (
	"context"
	"math/rand/v2"
	"sync"
	"time"

	"golang.org/x/time/rate"
)

const (
	// DefaultMaxKeys bounds the number of per-target limiters held in memory.
	DefaultMaxKeys = 4096
	// DefaultIdleTTL expires per-target limiters that have not been used recently.
	DefaultIdleTTL = 15 * time.Minute
)

type limiterEntry struct {
	lim      *rate.Limiter
	lastUsed time.Time
}

// TargetLimiter enforces per-target token-bucket rate limits and computes
// bounded exponential backoff durations on poll failures.
type TargetLimiter struct {
	mu          sync.Mutex
	limiters    map[string]limiterEntry
	rps         rate.Limit
	burst       int
	baseBackoff time.Duration
	maxBackoff  time.Duration
	maxKeys     int
	idleTTL     time.Duration
	now         func() time.Time
}

// NewTargetLimiter constructs a TargetLimiter with the given requests-per-second,
// burst capacity, exponential backoff bounds, and default map bounds.
func NewTargetLimiter(rps float64, burst int, baseBackoff, maxBackoff time.Duration) *TargetLimiter {
	return NewTargetLimiterWithBounds(rps, burst, baseBackoff, maxBackoff, DefaultMaxKeys, DefaultIdleTTL)
}

// NewTargetLimiterWithBounds constructs a TargetLimiter with explicit max key count
// and idle TTL eviction bounds to prevent unbounded memory growth.
func NewTargetLimiterWithBounds(rps float64, burst int, baseBackoff, maxBackoff time.Duration, maxKeys int, idleTTL time.Duration) *TargetLimiter {
	if rps <= 0 {
		rps = 1
	}
	if burst <= 0 {
		burst = 1
	}
	if baseBackoff <= 0 {
		baseBackoff = 500 * time.Millisecond
	}
	if maxBackoff < baseBackoff {
		maxBackoff = baseBackoff
	}
	if maxKeys <= 0 {
		maxKeys = DefaultMaxKeys
	}
	if idleTTL <= 0 {
		idleTTL = DefaultIdleTTL
	}
	return &TargetLimiter{
		limiters:    make(map[string]limiterEntry),
		rps:         rate.Limit(rps),
		burst:       burst,
		baseBackoff: baseBackoff,
		maxBackoff:  maxBackoff,
		maxKeys:     maxKeys,
		idleTTL:     idleTTL,
		now:         time.Now,
	}
}

func (l *TargetLimiter) clock() time.Time {
	if l.now != nil {
		return l.now()
	}
	return time.Now()
}

func (l *TargetLimiter) limiterFor(key string) *rate.Limiter {
	l.mu.Lock()
	defer l.mu.Unlock()
	now := l.clock()
	if entry, ok := l.limiters[key]; ok {
		entry.lastUsed = now
		l.limiters[key] = entry
		return entry.lim
	}
	l.evictLocked(now)
	if len(l.limiters) >= l.maxKeys {
		l.evictOldestLocked()
	}
	lim := rate.NewLimiter(l.rps, l.burst)
	l.limiters[key] = limiterEntry{lim: lim, lastUsed: now}
	return lim
}

func (l *TargetLimiter) evictLocked(now time.Time) int {
	if l.idleTTL <= 0 {
		return 0
	}
	removed := 0
	for k, entry := range l.limiters {
		if now.Sub(entry.lastUsed) >= l.idleTTL {
			delete(l.limiters, k)
			removed++
		}
	}
	return removed
}

func (l *TargetLimiter) evictOldestLocked() {
	var oldestKey string
	var oldestTime time.Time
	first := true
	for k, entry := range l.limiters {
		if first || entry.lastUsed.Before(oldestTime) {
			oldestKey = k
			oldestTime = entry.lastUsed
			first = false
		}
	}
	if !first {
		delete(l.limiters, oldestKey)
	}
}

// EvictIdle removes limiters that have exceeded the idle TTL and returns how many were removed.
func (l *TargetLimiter) EvictIdle() int {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.evictLocked(l.clock())
}

// Len returns the current number of tracked per-target limiters.
func (l *TargetLimiter) Len() int {
	l.mu.Lock()
	defer l.mu.Unlock()
	return len(l.limiters)
}

// Wait blocks until a token is available for key or ctx is canceled.
func (l *TargetLimiter) Wait(ctx context.Context, key string) error {
	return l.limiterFor(key).Wait(ctx)
}

// Allow reports whether an immediate token is available for key.
func (l *TargetLimiter) Allow(key string) bool {
	return l.limiterFor(key).Allow()
}

// Backoff returns a bounded exponential backoff duration for the given zero-based attempt.
func (l *TargetLimiter) Backoff(attempt int) time.Duration {
	if attempt <= 0 {
		return l.baseBackoff
	}
	d := l.baseBackoff
	for i := 0; i < attempt; i++ {
		if d >= l.maxBackoff/2 {
			return l.maxBackoff
		}
		d *= 2
	}
	if d > l.maxBackoff {
		return l.maxBackoff
	}
	return d
}

// BackoffWithJitter reuses Backoff(attempt) and applies equal jitter
// (d/2 + rand[0, d/2]) capped at maxBackoff to reduce synchronized retry storms.
func (l *TargetLimiter) BackoffWithJitter(attempt int) time.Duration {
	d := l.Backoff(attempt)
	if d <= 0 {
		return 0
	}
	half := d / 2
	jitter := time.Duration(rand.Int64N(int64(half) + 1))
	out := half + jitter
	if out > l.maxBackoff {
		return l.maxBackoff
	}
	return out
}
