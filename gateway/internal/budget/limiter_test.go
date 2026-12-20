package budget

import (
	"net/http"
	"net/http/httptest"
	"strconv"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func TestAcquireEmptyTenantFailsClosed(t *testing.T) {
	l := NewLimiter(DefaultConfig())
	for _, tid := range []string{"", "   ", "\t"} {
		release, ok, retryAfter := l.Acquire(tid)
		if ok {
			if release != nil {
				release()
			}
			t.Fatalf("expected empty tenantID %q to fail closed", tid)
		}
		if retryAfter != DefaultRetryAfterSeconds {
			t.Fatalf("expected retryAfter=%d, got %d", DefaultRetryAfterSeconds, retryAfter)
		}
	}
	if l.TenantCount() != 0 {
		t.Fatalf("expected 0 tracked tenants, got %d", l.TenantCount())
	}
}

func TestAcquireBurstThen429WithRetryAfter(t *testing.T) {
	l := NewLimiter(Config{
		RequestsPerSecond: 1,
		Burst:             3,
		MaxInFlight:       10,
		MaxTenants:        100,
		RetryAfterSeconds: 2,
	})

	for i := 0; i < 3; i++ {
		rel, ok, retry := l.Acquire("tenant-a")
		if !ok {
			t.Fatalf("request %d should be allowed within burst, got retryAfter=%d", i, retry)
		}
		rel()
	}

	rel, ok, retry := l.Acquire("tenant-a")
	if ok {
		rel()
		t.Fatalf("expected 4th request to be rejected after burst exhaustion")
	}
	if retry != 2 {
		t.Fatalf("expected retryAfter=2, got %d", retry)
	}

	rec := httptest.NewRecorder()
	WriteHTTPTooManyRequests(rec, retry)
	if rec.Code != http.StatusTooManyRequests {
		t.Fatalf("expected HTTP 429, got %d", rec.Code)
	}
	if got := rec.Header().Get("Retry-After"); got != "2" {
		t.Fatalf("expected Retry-After=2, got %q", got)
	}
	if got := rec.Header().Get("Content-Type"); got != "application/json" {
		t.Fatalf("expected Content-Type application/json, got %q", got)
	}
	wantBody := `{"error":{"code":"rate_limit_exceeded","message":"tenant request budget exceeded"}}`
	if rec.Body.String() != wantBody {
		t.Fatalf("unexpected body: %q", rec.Body.String())
	}
}

func TestAcquireRefillRestoresCapacity(t *testing.T) {
	l := NewLimiter(Config{
		RequestsPerSecond: 20, // 1 token per 50ms
		Burst:             1,
		MaxInFlight:       10,
		MaxTenants:        100,
		RetryAfterSeconds: 1,
	})

	rel, ok, _ := l.Acquire("tenant-refill")
	if !ok {
		t.Fatal("initial request should succeed")
	}
	rel()

	if _, ok, _ := l.Acquire("tenant-refill"); ok {
		t.Fatal("second immediate request should be rejected")
	}

	time.Sleep(80 * time.Millisecond)

	rel, ok, _ = l.Acquire("tenant-refill")
	if !ok {
		t.Fatal("expected token refill after elapsed time")
	}
	rel()
}

func TestAcquireMaxInFlightAndIdempotentRelease(t *testing.T) {
	l := NewLimiter(Config{
		RequestsPerSecond: 1000,
		Burst:             100,
		MaxInFlight:       2,
		MaxTenants:        100,
		RetryAfterSeconds: 1,
	})

	rel1, ok, _ := l.Acquire("tenant-inf")
	if !ok {
		t.Fatal("slot 1 should succeed")
	}
	rel2, ok, _ := l.Acquire("tenant-inf")
	if !ok {
		t.Fatal("slot 2 should succeed")
	}

	// Third concurrent request must fail.
	if _, ok, _ := l.Acquire("tenant-inf"); ok {
		t.Fatal("slot 3 should be rejected when MaxInFlight=2")
	}

	// Double-releasing rel1 must only free one slot, not two.
	rel1()
	rel1()

	rel3, ok, _ := l.Acquire("tenant-inf")
	if !ok {
		t.Fatal("expected slot to reopen after rel1")
	}
	if _, ok, _ := l.Acquire("tenant-inf"); ok {
		t.Fatal("double release must not free two slots")
	}

	rel2()
	rel3()
}

func TestAcquireCrossTenantIsolation(t *testing.T) {
	l := NewLimiter(Config{
		RequestsPerSecond: 1,
		Burst:             2,
		MaxInFlight:       2,
		MaxTenants:        100,
		RetryAfterSeconds: 1,
	})

	// Exhaust tenant A.
	r1, ok, _ := l.Acquire("tenant-a")
	if !ok {
		t.Fatal("tenant-a req 1 failed")
	}
	r2, ok, _ := l.Acquire("tenant-a")
	if !ok {
		t.Fatal("tenant-a req 2 failed")
	}
	if _, ok, _ := l.Acquire("tenant-a"); ok {
		t.Fatal("tenant-a req 3 should be rejected")
	}

	// Tenant B must remain completely unaffected.
	rb1, ok, _ := l.Acquire("tenant-b")
	if !ok {
		t.Fatal("tenant-b should not be throttled by tenant-a")
	}
	rb2, ok, _ := l.Acquire("tenant-b")
	if !ok {
		t.Fatal("tenant-b second request should not be throttled by tenant-a")
	}

	r1()
	r2()
	rb1()
	rb2()
}

func TestAcquireMaxTenantsLRUEviction(t *testing.T) {
	const capTenants = 5
	l := NewLimiter(Config{
		RequestsPerSecond: 100,
		Burst:             10,
		MaxInFlight:       5,
		MaxTenants:        capTenants,
		RetryAfterSeconds: 1,
	})

	for i := 0; i < 25; i++ {
		rel, ok, _ := l.Acquire("tenant-" + strconv.Itoa(i))
		if !ok {
			t.Fatalf("tenant-%d should succeed", i)
		}
		rel()
		if got := l.TenantCount(); got > capTenants {
			t.Fatalf("tenant count %d exceeded MaxTenants %d", got, capTenants)
		}
	}
	if got := l.TenantCount(); got != capTenants {
		t.Fatalf("expected tenant count=%d, got %d", capTenants, got)
	}
}

func TestAcquireConcurrentHammer(t *testing.T) {
	l := NewLimiter(Config{
		RequestsPerSecond: 10_000,
		Burst:             500,
		MaxInFlight:       8,
		MaxTenants:        16,
		RetryAfterSeconds: 1,
	})

	var (
		wg       sync.WaitGroup
		accepted atomic.Int64
		rejected atomic.Int64
	)

	for g := 0; g < 32; g++ {
		wg.Add(1)
		go func(id int) {
			defer wg.Done()
			tenant := "t-" + strconv.Itoa(id%20)
			for i := 0; i < 50; i++ {
				rel, ok, _ := l.Acquire(tenant)
				if ok {
					accepted.Add(1)
					time.Sleep(time.Millisecond)
					rel()
					rel() // exercise idempotent double-release under contention
				} else {
					rejected.Add(1)
				}
			}
		}(g)
	}
	wg.Wait()

	if accepted.Load() == 0 {
		t.Fatal("expected at least some concurrent requests to be accepted")
	}
	if got := l.TenantCount(); got > 16 {
		t.Fatalf("expected tenant map bounded at 16, got %d", got)
	}
}

func TestFromEnv(t *testing.T) {
	t.Setenv("ZENVORA_TENANT_RPS", "75.5")
	t.Setenv("ZENVORA_TENANT_BURST", "150")
	t.Setenv("ZENVORA_TENANT_MAX_INFLIGHT", "12")

	cfg := FromEnv()
	if cfg.RequestsPerSecond != 75.5 {
		t.Fatalf("expected rps=75.5, got %v", cfg.RequestsPerSecond)
	}
	if cfg.Burst != 150 {
		t.Fatalf("expected burst=150, got %d", cfg.Burst)
	}
	if cfg.MaxInFlight != 12 {
		t.Fatalf("expected maxInFlight=12, got %d", cfg.MaxInFlight)
	}
	if cfg.MaxTenants != DefaultMaxTenants {
		t.Fatalf("expected default maxTenants=%d, got %d", DefaultMaxTenants, cfg.MaxTenants)
	}
}

func TestAcquireWithReason(t *testing.T) {
	l := NewLimiter(Config{
		RequestsPerSecond: 1,
		Burst:             1,
		MaxInFlight:       1,
		MaxTenants:        100,
		RetryAfterSeconds: 2,
	})

	// Empty tenantID fails closed with ReasonRPS.
	rel, ok, retry, reason := l.AcquireWithReason("   ")
	if ok || rel != nil || retry != 2 || reason != ReasonRPS {
		t.Fatalf("empty tenant got (ok=%t, retry=%d, reason=%q), want (false, 2, %q)", ok, retry, reason, ReasonRPS)
	}

	// First request succeeds with ReasonNone.
	rel, ok, retry, reason = l.AcquireWithReason("tenant-r")
	if !ok || rel == nil || retry != 0 || reason != ReasonNone {
		t.Fatalf("first acquire got (ok=%t, retry=%d, reason=%q), want (true, 0, %q)", ok, retry, reason, ReasonNone)
	}

	// Concurrent request while in-flight hits ReasonInFlight first.
	_, ok, retry, reason = l.AcquireWithReason("tenant-r")
	if ok || retry != 2 || reason != ReasonInFlight {
		t.Fatalf("inflight acquire got (ok=%t, retry=%d, reason=%q), want (false, 2, %q)", ok, retry, reason, ReasonInFlight)
	}

	// Release slot; now tokens are depleted so next request hits ReasonRPS.
	rel()
	_, ok, retry, reason = l.AcquireWithReason("tenant-r")
	if ok || retry != 2 || reason != ReasonRPS {
		t.Fatalf("rps acquire got (ok=%t, retry=%d, reason=%q), want (false, 2, %q)", ok, retry, reason, ReasonRPS)
	}
}

func TestAgentFromEnvDefaults(t *testing.T) {
	t.Setenv("ZENVORA_AGENT_TENANT_RPS", "")
	t.Setenv("ZENVORA_AGENT_TENANT_BURST", "")
	t.Setenv("ZENVORA_AGENT_TENANT_MAX_INFLIGHT", "")

	cfg := AgentFromEnv()
	if cfg.RequestsPerSecond != DefaultAgentRequestsPerSecond {
		t.Fatalf("expected agent default rps=%v, got %v", DefaultAgentRequestsPerSecond, cfg.RequestsPerSecond)
	}
	if cfg.RequestsPerSecond != 1000 {
		t.Fatalf("expected agent default rps=1000, got %v", cfg.RequestsPerSecond)
	}
	if cfg.Burst != DefaultAgentBurst {
		t.Fatalf("expected agent default burst=%d, got %d", DefaultAgentBurst, cfg.Burst)
	}
	if cfg.Burst != 2000 {
		t.Fatalf("expected agent default burst=2000, got %d", cfg.Burst)
	}
	if cfg.MaxInFlight != DefaultAgentMaxInFlight {
		t.Fatalf("expected agent default maxInFlight=%d, got %d", DefaultAgentMaxInFlight, cfg.MaxInFlight)
	}
	if cfg.MaxInFlight != 128 {
		t.Fatalf("expected agent default maxInFlight=128, got %d", cfg.MaxInFlight)
	}

	// Must exceed HTTP defaults.
	httpCfg := DefaultConfig()
	if cfg.RequestsPerSecond <= httpCfg.RequestsPerSecond || cfg.Burst <= httpCfg.Burst || cfg.MaxInFlight <= httpCfg.MaxInFlight {
		t.Fatalf("agent defaults %+v must exceed HTTP defaults %+v", cfg, httpCfg)
	}

	t.Setenv("ZENVORA_AGENT_TENANT_RPS", "1500.5")
	t.Setenv("ZENVORA_AGENT_TENANT_BURST", "3000")
	t.Setenv("ZENVORA_AGENT_TENANT_MAX_INFLIGHT", "256")

	override := AgentFromEnv()
	if override.RequestsPerSecond != 1500.5 || override.Burst != 3000 || override.MaxInFlight != 256 {
		t.Fatalf("unexpected AgentFromEnv overrides: %+v", override)
	}
}

func TestCPUBudgetBucket(t *testing.T) {
	// Empty tenantID fails closed.
	defaultLim := NewLimiter(DefaultConfig())
	if ok, retry := defaultLim.AllowCPU("  "); ok || retry != DefaultRetryAfterSeconds {
		t.Fatalf("empty tenant AllowCPU got (ok=%t, retry=%d), want (false, %d)", ok, retry, DefaultRetryAfterSeconds)
	}

	t.Setenv("ZENVORA_TENANT_CPU_MS_PER_SEC", "")
	t.Setenv("ZENVORA_TENANT_CPU_MS_BURST", "")
	envDefaults := FromEnv()
	if envDefaults.CPUMsPerSecond != 200 || envDefaults.CPUMsBurst != 400 {
		t.Fatalf("expected default cpu budget 200/400, got %v/%v", envDefaults.CPUMsPerSecond, envDefaults.CPUMsBurst)
	}

	t.Setenv("ZENVORA_TENANT_CPU_MS_PER_SEC", "500")
	t.Setenv("ZENVORA_TENANT_CPU_MS_BURST", "")
	envCustomRate := FromEnv()
	if envCustomRate.CPUMsPerSecond != 500 || envCustomRate.CPUMsBurst != 1000 {
		t.Fatalf("expected derived burst 1000 for rate 500, got %v/%v", envCustomRate.CPUMsPerSecond, envCustomRate.CPUMsBurst)
	}

	// Fast refill bucket: 1000 ms/s (1 ms per ms), burst 50 ms.
	l := NewLimiter(Config{
		RequestsPerSecond: 100,
		Burst:             100,
		MaxInFlight:       10,
		CPUMsPerSecond:    1000,
		CPUMsBurst:        50,
		RetryAfterSeconds: 1,
	})

	if ok, _ := l.AllowCPU("tenant-cpu"); !ok {
		t.Fatal("initial AllowCPU should succeed")
	}

	// Consume full burst plus slight debt (clamped cleanly).
	l.ConsumeCPU("tenant-cpu", 80*time.Millisecond)
	if ok, retry := l.AllowCPU("tenant-cpu"); ok || retry < 1 {
		t.Fatalf("expected AllowCPU to reject after debt, got (ok=%t, retry=%d)", ok, retry)
	}

	// Wait long enough for debt (-30ms) to refill back above 0 at 1ms/ms.
	time.Sleep(55 * time.Millisecond)
	if ok, _ := l.AllowCPU("tenant-cpu"); !ok {
		t.Fatal("expected AllowCPU to recover after refill")
	}

	// Extreme single consumption should clamp floor at -CPUMsBurst (-50ms), not unbounded debt.
	l.ConsumeCPU("tenant-cpu", 10*time.Second)
	time.Sleep(75 * time.Millisecond)
	if ok, _ := l.AllowCPU("tenant-cpu"); !ok {
		t.Fatal("expected floor-clamped CPU bucket to recover after ~burst refill window")
	}

	// Cross-tenant isolation.
	l.ConsumeCPU("tenant-cpu", 500*time.Millisecond)
	if ok, _ := l.AllowCPU("tenant-other"); !ok {
		t.Fatal("other tenant CPU budget should remain unaffected")
	}
}

func TestParseMaxBodyBytesFromEnv(t *testing.T) {
	const fallback = int64(16 << 20)
	const key = "ZENVORA_TEST_MAX_BODY_BYTES"

	t.Setenv(key, "")
	if got := MaxBodyBytesFromEnv(key, fallback); got != fallback {
		t.Fatalf("empty env got %d, want %d", got, fallback)
	}
	t.Setenv(key, "not-a-number")
	if got := MaxBodyBytesFromEnv(key, fallback); got != fallback {
		t.Fatalf("invalid env got %d, want %d", got, fallback)
	}
	t.Setenv(key, "0")
	if got := MaxBodyBytesFromEnv(key, fallback); got != fallback {
		t.Fatalf("zero env got %d, want %d", got, fallback)
	}
	t.Setenv(key, "-1024")
	if got := MaxBodyBytesFromEnv(key, fallback); got != fallback {
		t.Fatalf("negative env got %d, want %d", got, fallback)
	}
	t.Setenv(key, "8388608")
	if got := MaxBodyBytesFromEnv(key, fallback); got != 8388608 {
		t.Fatalf("positive env got %d, want 8388608", got)
	}
	if got := MaxBodyBytesFromEnv(key, 0); got != 8388608 {
		t.Fatalf("positive env with zero fallback got %d, want 8388608", got)
	}
}
