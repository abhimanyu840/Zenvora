package ratelimit

import (
	"context"
	"testing"
	"time"
)

func TestTargetLimiter_RateAndBackoff(t *testing.T) {
	t.Parallel()

	lim := NewTargetLimiter(5, 2, 100*time.Millisecond, 1*time.Second)

	// Burst of 2 should succeed immediately for a target key.
	if !lim.Allow("t1:router-1") {
		t.Fatal("expected first token to be allowed")
	}
	if !lim.Allow("t1:router-1") {
		t.Fatal("expected second burst token to be allowed")
	}
	if lim.Allow("t1:router-1") {
		t.Fatal("expected third immediate token to be rate-limited")
	}

	// Independent target key should still have its own burst.
	if !lim.Allow("t1:router-2") {
		t.Fatal("expected independent key to be allowed")
	}

	// Context cancellation should abort Wait promptly.
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Millisecond)
	defer cancel()
	if err := lim.Wait(ctx, "t1:router-1"); err == nil {
		t.Fatal("expected Wait to fail on short deadline after burst exhausted")
	}

	// Exponential backoff should double and cap at maxBackoff.
	if got := lim.Backoff(0); got != 100*time.Millisecond {
		t.Fatalf("Backoff(0) = %v, want 100ms", got)
	}
	if got := lim.Backoff(1); got != 200*time.Millisecond {
		t.Fatalf("Backoff(1) = %v, want 200ms", got)
	}
	if got := lim.Backoff(10); got != 1*time.Second {
		t.Fatalf("Backoff(10) = %v, want 1s cap", got)
	}
}

func TestTargetLimiter_BackoffWithJitter(t *testing.T) {
	t.Parallel()

	base := 100 * time.Millisecond
	maxB := 1 * time.Second
	lim := NewTargetLimiter(5, 2, base, maxB)

	for _, attempt := range []int{-2, 0, 1, 2, 10} {
		expected := lim.Backoff(attempt)
		minExpected := expected / 2
		for i := 0; i < 50; i++ {
			got := lim.BackoffWithJitter(attempt)
			if got < minExpected || got > expected || got > maxB {
				t.Fatalf("attempt=%d: BackoffWithJitter()=%v outside [%v, %v] (max=%v)", attempt, got, minExpected, expected, maxB)
			}
		}
	}
}

func TestTargetLimiter_BoundedMapAndIdleEviction(t *testing.T) {
	t.Parallel()

	now := time.Date(2026, 12, 22, 10, 0, 0, 0, time.UTC)
	lim := NewTargetLimiterWithBounds(10, 1, 100*time.Millisecond, 1*time.Second, 3, 5*time.Minute)
	lim.now = func() time.Time { return now }

	lim.Allow("k1")
	now = now.Add(1 * time.Second)
	lim.Allow("k2")
	now = now.Add(1 * time.Second)
	lim.Allow("k3")
	if lim.Len() != 3 {
		t.Fatalf("Len() = %d, want 3", lim.Len())
	}

	// Touch k1 so k2 becomes the oldest entry.
	now = now.Add(1 * time.Second)
	lim.Allow("k1")

	// Adding k4 must evict oldest (k2) and keep Len() bounded at maxKeys=3.
	now = now.Add(1 * time.Second)
	lim.Allow("k4")
	if lim.Len() != 3 {
		t.Fatalf("Len() after overflow = %d, want 3", lim.Len())
	}
	lim.mu.Lock()
	_, hasK2 := lim.limiters["k2"]
	lim.mu.Unlock()
	if hasK2 {
		t.Fatal("expected oldest key k2 to be evicted")
	}

	// Advancing past idleTTL evicts all stale keys on explicit EvictIdle or new key creation.
	now = now.Add(6 * time.Minute)
	if removed := lim.EvictIdle(); removed != 3 {
		t.Fatalf("EvictIdle() removed %d, want 3", removed)
	}
	if lim.Len() != 0 {
		t.Fatalf("Len() after idle eviction = %d, want 0", lim.Len())
	}
}
