package runtime

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/abhimanyu840/Zenvora/collectors/internal/ratelimit"
	"github.com/abhimanyu840/Zenvora/collectors/internal/vault"
)

func TestRunner_ExecuteBatch_ConcurrencyCap(t *testing.T) {
	t.Parallel()

	r := NewRunner(RunnerConfig{
		MaxConcurrentJobs: 2,
		TargetTimeout:     2 * time.Second,
		FailureThreshold:  3,
		Cooldown:          5 * time.Second,
	})

	var inFlight atomic.Int32
	var maxObserved atomic.Int32

	jobs := make([]TargetJob, 10)
	for i := range jobs {
		idx := i
		jobs[i] = TargetJob{
			Key: TargetKey{
				TenantID: "t1",
				SiteID:   "site-a",
				TargetID: fmt.Sprintf("target-%02d", idx),
				Protocol: "snmp",
			},
			Run: func(ctx context.Context) error {
				cur := inFlight.Add(1)
				for {
					prev := maxObserved.Load()
					if cur <= prev || maxObserved.CompareAndSwap(prev, cur) {
						break
					}
				}
				time.Sleep(15 * time.Millisecond)
				inFlight.Add(-1)
				return nil
			},
		}
	}

	errs := r.ExecuteBatch(context.Background(), jobs)
	for i, err := range errs {
		if err != nil {
			t.Fatalf("job %d unexpected error: %v", i, err)
		}
	}
	if maxObserved.Load() > 2 {
		t.Fatalf("max concurrent jobs = %d, want <= 2", maxObserved.Load())
	}
	if maxObserved.Load() < 2 {
		t.Fatalf("expected concurrency to reach 2, got %d", maxObserved.Load())
	}

	summary := r.Summary()
	if summary.TotalTargets != 10 || summary.HealthyTargets != 10 || summary.DegradedTargets != 0 {
		t.Fatalf("unexpected summary: %+v", summary)
	}
}

func TestRunner_TargetTimeout(t *testing.T) {
	t.Parallel()

	r := NewRunner(RunnerConfig{
		MaxConcurrentJobs: 2,
		TargetTimeout:     25 * time.Millisecond,
		FailureThreshold:  5,
		Cooldown:          1 * time.Minute,
	})

	key := TargetKey{TenantID: "t1", SiteID: "s1", TargetID: "slow-router", Protocol: "ssh"}
	err := r.ExecuteTarget(context.Background(), key, func(ctx context.Context) error {
		<-ctx.Done()
		return ctx.Err()
	})
	if err == nil {
		t.Fatal("expected timeout error")
	}

	snap := r.HealthSnapshot()
	if len(snap) != 1 {
		t.Fatalf("expected 1 health record, got %d", len(snap))
	}
	if snap[0].ErrorClass != ErrorClassTimeout {
		t.Fatalf("ErrorClass = %q, want %q", snap[0].ErrorClass, ErrorClassTimeout)
	}
	if snap[0].ConsecutiveFailures != 1 {
		t.Fatalf("ConsecutiveFailures = %d, want 1", snap[0].ConsecutiveFailures)
	}
}

func TestRunner_CircuitBreakerLifecycle(t *testing.T) {
	t.Parallel()

	now := time.Date(2026, 12, 22, 10, 0, 0, 0, time.UTC)
	r := NewRunner(RunnerConfig{
		MaxConcurrentJobs: 2,
		TargetTimeout:     1 * time.Second,
		FailureThreshold:  2,
		Cooldown:          30 * time.Second,
	})
	r.now = func() time.Time { return now }

	key := TargetKey{TenantID: "t1", SiteID: "s1", TargetID: "flaky-fw", Protocol: "restapi"}
	boom := errors.New("dial tcp 10.0.0.1:443: connection refused")

	// First two failures open the circuit.
	if err := r.ExecuteTarget(context.Background(), key, func(context.Context) error { return boom }); err == nil {
		t.Fatal("expected failure 1")
	}
	if r.HealthSnapshot()[0].CircuitState != CircuitClosed {
		t.Fatalf("expected closed after 1 failure, got %s", r.HealthSnapshot()[0].CircuitState)
	}
	if err := r.ExecuteTarget(context.Background(), key, func(context.Context) error { return boom }); err == nil {
		t.Fatal("expected failure 2")
	}
	if r.HealthSnapshot()[0].CircuitState != CircuitOpen {
		t.Fatalf("expected open after 2 failures, got %s", r.HealthSnapshot()[0].CircuitState)
	}

	// During cooldown, calls are short-circuited without invoking fn.
	var called atomic.Bool
	err := r.ExecuteTarget(context.Background(), key, func(context.Context) error {
		called.Store(true)
		return nil
	})
	if !errors.Is(err, ErrCircuitOpen) {
		t.Fatalf("expected ErrCircuitOpen, got %v", err)
	}
	if called.Load() {
		t.Fatal("job function must not run while circuit is open")
	}

	// Advance past cooldown -> half-open probe fails -> reopens.
	now = now.Add(31 * time.Second)
	err = r.ExecuteTarget(context.Background(), key, func(context.Context) error {
		return boom
	})
	if err == nil || errors.Is(err, ErrCircuitOpen) {
		t.Fatalf("expected half-open probe failure, got %v", err)
	}
	if r.HealthSnapshot()[0].CircuitState != CircuitOpen {
		t.Fatalf("expected reopened circuit after failed probe, got %s", r.HealthSnapshot()[0].CircuitState)
	}

	// Advance past cooldown again -> half-open probe succeeds -> closes.
	now = now.Add(31 * time.Second)
	err = r.ExecuteTarget(context.Background(), key, func(context.Context) error {
		return nil
	})
	if err != nil {
		t.Fatalf("expected half-open probe success, got %v", err)
	}
	h := r.HealthSnapshot()[0]
	if h.CircuitState != CircuitClosed {
		t.Fatalf("expected closed after successful probe, got %s", h.CircuitState)
	}
	if h.ConsecutiveFailures != 0 || h.ErrorClass != "" || h.LastError != "" {
		t.Fatalf("expected cleared failure fields on recovery, got %+v", h)
	}
	if h.LastSuccess.IsZero() {
		t.Fatal("expected LastSuccess to be populated")
	}
}

func TestClassifyError(t *testing.T) {
	t.Parallel()

	cases := []struct {
		name string
		err  error
		want ErrorClass
	}{
		{"nil", nil, ""},
		{"deadline exceeded", context.DeadlineExceeded, ErrorClassTimeout},
		{"ssrf", errors.New("ssrf check blocked private ip 169.254.169.254"), ErrorClassSSRF},
		{"vault not found", vault.ErrSecretNotFound, ErrorClassAuth},
		{"http 401", errors.New("remote API returned 401 unauthorized"), ErrorClassAuth},
		{"http 429", errors.New("429 too many requests"), ErrorClassRateLimit},
		{"json parse", errors.New("json unmarshal syntax error"), ErrorClassParse},
		{"dial refused", errors.New("dial tcp: connection refused"), ErrorClassNetwork},
		{"unknown", errors.New("unexpected widget glitch"), ErrorClassUnknown},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := ClassifyError(tc.err); got != tc.want {
				t.Fatalf("ClassifyError(%v) = %q, want %q", tc.err, got, tc.want)
			}
		})
	}
}

func TestRunner_RedactsSecretsInHealthSnapshot(t *testing.T) {
	t.Parallel()

	const (
		secretRef = "snmp/core-router-01"
		secretVal = "ultra-secret-community-string-42"
	)

	r := NewRunner(RunnerConfig{
		MaxConcurrentJobs: 2,
		TargetTimeout:     1 * time.Second,
		Limiter:           ratelimit.NewTargetLimiter(10, 10, 10*time.Millisecond, 100*time.Millisecond),
	})

	key := TargetKey{TenantID: "tenant-a", SiteID: "dc1", TargetID: "core-01", Protocol: "snmp"}
	rawErr := fmt.Errorf("vault lookup tenants/tenant-a/%s failed with token %s (403 forbidden)", secretRef, secretVal)

	err := r.ExecuteTargetWithRedaction(context.Background(), key, secretRef, []string{secretVal}, func(context.Context) error {
		return rawErr
	})
	if err == nil {
		t.Fatal("expected error")
	}
	if errors.Unwrap(err) != nil {
		t.Fatalf("expected Unwrap() == nil on redacted error, got %v", errors.Unwrap(err))
	}
	if strings.Contains(err.Error(), secretRef) || strings.Contains(err.Error(), secretVal) || strings.Contains(err.Error(), "tenants/tenant-a") {
		t.Fatalf("returned error leaked secret material: %q", err.Error())
	}

	snap := r.HealthSnapshot()
	if len(snap) != 1 {
		t.Fatalf("expected 1 health record, got %d", len(snap))
	}
	if snap[0].ErrorClass != ErrorClassAuth {
		t.Fatalf("ErrorClass = %q, want %q", snap[0].ErrorClass, ErrorClassAuth)
	}
	if strings.Contains(snap[0].LastError, secretRef) || strings.Contains(snap[0].LastError, secretVal) || strings.Contains(snap[0].LastError, "tenants/tenant-a") {
		t.Fatalf("HealthSnapshot.LastError leaked secret material: %q", snap[0].LastError)
	}
	if !strings.Contains(snap[0].LastError, "[REDACTED]") {
		t.Fatalf("expected [REDACTED] marker in LastError, got %q", snap[0].LastError)
	}
}
