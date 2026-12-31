package budget

import (
	"fmt"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func TestCardinalityGuardEmptyInputsFailClosed(t *testing.T) {
	g := NewCardinalityGuard(10, 100, 10, time.Minute)
	now := time.Unix(1_700_000_000, 0)

	cases := []struct {
		tenant string
		series string
	}{
		{"", "cpu{host=\"a\"}"},
		{"   ", "cpu{host=\"a\"}"},
		{"tenant-a", ""},
		{"tenant-a", "\t\n"},
		{"", ""},
	}
	for _, tc := range cases {
		if g.AllowSeries(tc.tenant, tc.series, now) {
			t.Fatalf("expected fail-closed false for tenant=%q series=%q", tc.tenant, tc.series)
		}
	}

	stats := g.Stats()
	if stats.ActiveTenants != 0 || stats.TotalTrackedSeries != 0 {
		t.Fatalf("expected no tracked state, got %+v", stats)
	}
	if stats.RejectedInvalidTotal != uint64(len(cases)) {
		t.Fatalf("expected RejectedInvalidTotal=%d, got %d", len(cases), stats.RejectedInvalidTotal)
	}
	if stats.AllowedTotal != 0 || stats.RejectedLimitTotal != 0 {
		t.Fatalf("unexpected allow/limit counts: %+v", stats)
	}
}

func TestCardinalityGuardPerTenantCapAndIdempotency(t *testing.T) {
	g := NewCardinalityGuard(3, 100, 10, time.Minute)
	now := time.Unix(1_700_000_000, 0)

	for i := 0; i < 3; i++ {
		key := fmt.Sprintf("cpu{host=\"h%d\"}", i)
		if !g.AllowSeries("tenant-a", key, now) {
			t.Fatalf("series %d should be allowed within per-tenant cap", i)
		}
	}

	// Re-observing an already-tracked series must remain allowed (idempotent).
	if !g.AllowSeries("tenant-a", `cpu{host="h1"}`, now.Add(time.Second)) {
		t.Fatal("re-observed series should remain allowed")
	}

	// A 4th distinct series must be rejected.
	if g.AllowSeries("tenant-a", `cpu{host="h3"}`, now.Add(time.Second)) {
		t.Fatal("4th distinct series should be rejected by per-tenant cap")
	}

	stats := g.Stats()
	if stats.ActiveTenants != 1 || stats.TotalTrackedSeries != 3 {
		t.Fatalf("unexpected tracked counts: %+v", stats)
	}
	if stats.AllowedTotal != 4 || stats.RejectedLimitTotal != 1 {
		t.Fatalf("unexpected allow/reject counts: %+v", stats)
	}
}

func TestCardinalityGuardCrossTenantIsolation(t *testing.T) {
	g := NewCardinalityGuard(2, 10, 10, time.Minute)
	now := time.Unix(1_700_000_000, 0)

	if !g.AllowSeries("tenant-a", "s1", now) || !g.AllowSeries("tenant-a", "s2", now) {
		t.Fatal("tenant-a should fill its own cap")
	}
	if g.AllowSeries("tenant-a", "s3", now) {
		t.Fatal("tenant-a s3 should be rejected")
	}

	// Tenant B must be unaffected and may reuse the same series key names.
	if !g.AllowSeries("tenant-b", "s1", now) || !g.AllowSeries("tenant-b", "s2", now) {
		t.Fatal("tenant-b should be isolated from tenant-a")
	}
	if g.AllowSeries("tenant-b", "s3", now) {
		t.Fatal("tenant-b s3 should hit tenant-b's own cap")
	}

	stats := g.Stats()
	if stats.ActiveTenants != 2 || stats.TotalTrackedSeries != 4 {
		t.Fatalf("unexpected stats: %+v", stats)
	}
}

func TestCardinalityGuardGlobalCap(t *testing.T) {
	g := NewCardinalityGuard(10, 3, 10, time.Minute)
	now := time.Unix(1_700_000_000, 0)

	if !g.AllowSeries("tenant-a", "s1", now) || !g.AllowSeries("tenant-a", "s2", now) {
		t.Fatal("tenant-a initial series should pass")
	}
	if !g.AllowSeries("tenant-b", "s1", now) {
		t.Fatal("tenant-b first series should fill global cap")
	}
	if g.AllowSeries("tenant-b", "s2", now) {
		t.Fatal("tenant-b second series should exceed global cap")
	}
	// Existing series stays allowed even while global cap is full.
	if !g.AllowSeries("tenant-a", "s1", now) {
		t.Fatal("existing series should remain allowed when global cap is reached")
	}

	stats := g.Stats()
	if stats.TotalTrackedSeries != 3 || stats.RejectedLimitTotal != 1 {
		t.Fatalf("unexpected stats: %+v", stats)
	}
}

func TestCardinalityGuardMaxTenantsLRUEviction(t *testing.T) {
	g := NewCardinalityGuard(5, 100, 2, time.Minute)
	now := time.Unix(1_700_000_000, 0)

	if !g.AllowSeries("t1", "s1", now) || !g.AllowSeries("t1", "s2", now) {
		t.Fatal("t1 setup failed")
	}
	if !g.AllowSeries("t2", "s1", now) {
		t.Fatal("t2 setup failed")
	}
	// Touch t1 so t2 becomes least-recently-used.
	if !g.AllowSeries("t1", "s1", now.Add(time.Second)) {
		t.Fatal("t1 refresh failed")
	}
	// Adding t3 must evict t2 (dropping t2's 1 series).
	if !g.AllowSeries("t3", "s1", now.Add(2*time.Second)) {
		t.Fatal("t3 insert failed")
	}

	stats := g.Stats()
	if stats.ActiveTenants != 2 {
		t.Fatalf("expected ActiveTenants=2, got %d", stats.ActiveTenants)
	}
	if stats.TotalTrackedSeries != 3 {
		t.Fatalf("expected TotalTrackedSeries=3 (t1:2 + t3:1), got %d", stats.TotalTrackedSeries)
	}
}

func TestCardinalityGuardTumblingWindowRollover(t *testing.T) {
	g := NewCardinalityGuard(2, 10, 10, time.Minute)
	t0 := time.Unix(1_700_000_000, 0)

	if !g.AllowSeries("tenant-a", "s1", t0) || !g.AllowSeries("tenant-a", "s2", t0) {
		t.Fatal("initial window series should pass")
	}
	if g.AllowSeries("tenant-a", "s3", t0.Add(59*time.Second)) {
		t.Fatal("before window rollover, s3 should be rejected")
	}

	// At +60s the tumbling window rolls over and resets tenant-a's tracked set.
	if !g.AllowSeries("tenant-a", "s3", t0.Add(time.Minute)) {
		t.Fatal("after window rollover, s3 should be allowed")
	}
	if !g.AllowSeries("tenant-a", "s4", t0.Add(time.Minute+time.Second)) {
		t.Fatal("after window rollover, s4 should be allowed")
	}

	stats := g.Stats()
	if stats.WindowResetsTotal != 1 {
		t.Fatalf("expected WindowResetsTotal=1, got %d", stats.WindowResetsTotal)
	}
	if stats.TotalTrackedSeries != 2 {
		t.Fatalf("expected TotalTrackedSeries=2 after rollover, got %d", stats.TotalTrackedSeries)
	}
}

func TestCardinalityGuardDefaultsAndEnvFallback(t *testing.T) {
	t.Setenv("ZENVORA_MAX_SERIES_PER_TENANT", "")
	t.Setenv("ZENVORA_MAX_TOTAL_SERIES", "")
	if got := MaxSeriesFromEnv(); got != DefaultMaxSeriesPerTenant {
		t.Fatalf("empty env got %d, want %d", got, DefaultMaxSeriesPerTenant)
	}
	if got := MaxTotalSeriesFromEnv(); got != DefaultMaxTotalSeries {
		t.Fatalf("empty env got %d, want %d", got, DefaultMaxTotalSeries)
	}

	for _, bad := range []string{"abc", "0", "-5"} {
		t.Setenv("ZENVORA_MAX_SERIES_PER_TENANT", bad)
		t.Setenv("ZENVORA_MAX_TOTAL_SERIES", bad)
		if got := MaxSeriesFromEnv(); got != DefaultMaxSeriesPerTenant {
			t.Fatalf("invalid env %q got %d, want %d", bad, got, DefaultMaxSeriesPerTenant)
		}
		if got := MaxTotalSeriesFromEnv(); got != DefaultMaxTotalSeries {
			t.Fatalf("invalid env %q got %d, want %d", bad, got, DefaultMaxTotalSeries)
		}
	}

	t.Setenv("ZENVORA_MAX_SERIES_PER_TENANT", "25000")
	t.Setenv("ZENVORA_MAX_TOTAL_SERIES", "500000")
	if got := MaxSeriesFromEnv(); got != 25000 {
		t.Fatalf("valid env got %d, want 25000", got)
	}
	if got := MaxTotalSeriesFromEnv(); got != 500000 {
		t.Fatalf("valid env got %d, want 500000", got)
	}

	g := NewCardinalityGuard(0, -1, 0, -time.Second)
	if g.maxSeriesPerTenant != DefaultMaxSeriesPerTenant {
		t.Fatalf("fallback maxSeriesPerTenant=%d, want %d", g.maxSeriesPerTenant, DefaultMaxSeriesPerTenant)
	}
	if g.maxTotalSeries != DefaultMaxTotalSeries {
		t.Fatalf("fallback maxTotalSeries=%d, want %d", g.maxTotalSeries, DefaultMaxTotalSeries)
	}
	if g.maxTenants != DefaultMaxTenants {
		t.Fatalf("fallback maxTenants=%d, want %d", g.maxTenants, DefaultMaxTenants)
	}
	if g.window != DefaultCardinalityWindow {
		t.Fatalf("fallback window=%v, want %v", g.window, DefaultCardinalityWindow)
	}
}

func TestCardinalityGuardConcurrentRaceSafety(t *testing.T) {
	g := NewCardinalityGuard(50, 200, 8, 50*time.Millisecond)
	base := time.Unix(1_700_000_000, 0)

	var (
		wg       sync.WaitGroup
		allowed  atomic.Int64
		rejected atomic.Int64
	)

	for worker := 0; worker < 16; worker++ {
		wg.Add(1)
		go func(id int) {
			defer wg.Done()
			tenant := fmt.Sprintf("tenant-%d", id%12)
			for i := 0; i < 100; i++ {
				key := fmt.Sprintf("metric_%d{w=\"%d\"}", i%60, id%4)
				now := base.Add(time.Duration(i) * time.Millisecond)
				if g.AllowSeries(tenant, key, now) {
					allowed.Add(1)
				} else {
					rejected.Add(1)
				}
				if i%25 == 0 {
					_ = g.Stats()
				}
			}
		}(worker)
	}
	wg.Wait()

	stats := g.Stats()
	if stats.ActiveTenants > 8 {
		t.Fatalf("ActiveTenants %d exceeded maxTenants 8", stats.ActiveTenants)
	}
	if stats.TotalTrackedSeries > 200 {
		t.Fatalf("TotalTrackedSeries %d exceeded maxTotalSeries 200", stats.TotalTrackedSeries)
	}
	if allowed.Load() == 0 {
		t.Fatal("expected at least some concurrent series to be allowed")
	}
	if stats.AllowedTotal != uint64(allowed.Load()) {
		t.Fatalf("Stats.AllowedTotal=%d != counted=%d", stats.AllowedTotal, allowed.Load())
	}
	if stats.RejectedLimitTotal != uint64(rejected.Load()) {
		t.Fatalf("Stats.RejectedLimitTotal=%d != counted=%d", stats.RejectedLimitTotal, rejected.Load())
	}
}
