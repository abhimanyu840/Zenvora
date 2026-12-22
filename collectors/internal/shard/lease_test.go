package shard

import (
	"context"
	"errors"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

type fakeClock struct {
	mu  sync.Mutex
	now time.Time
}

func newFakeClock(start time.Time) *fakeClock {
	return &fakeClock{now: start}
}

func (c *fakeClock) Now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.now
}

func (c *fakeClock) Advance(d time.Duration) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.now = c.now.Add(d)
}

type failingRenewStore struct {
	LeaseStore
	failRenew atomic.Bool
	renewErr  error
}

func (f *failingRenewStore) Renew(ctx context.Context, key, ownerID string, epoch uint64, ttl time.Duration) (Lease, error) {
	if f.failRenew.Load() {
		return Lease{}, f.renewErr
	}
	return f.LeaseStore.Renew(ctx, key, ownerID, epoch, ttl)
}

func TestLeaseAcquireRenewRelease(t *testing.T) {
	ctx := context.Background()
	clk := newFakeClock(time.Date(2026, 12, 22, 10, 0, 0, 0, time.UTC))
	store := NewInMemoryLeaseStore(clk.Now)
	ttl := 30 * time.Second

	// Acquire epoch 1 for node-a.
	l1, err := store.Acquire(ctx, "shard:site-1:0", "node-a", ttl)
	if err != nil {
		t.Fatalf("acquire 1 failed: %v", err)
	}
	if l1.Epoch != 1 || l1.OwnerID != "node-a" {
		t.Fatalf("unexpected lease 1: %+v", l1)
	}

	// Competing node-b cannot acquire while lease is live.
	if _, err := store.Acquire(ctx, "shard:site-1:0", "node-b", ttl); !errors.Is(err, ErrLeaseHeld) {
		t.Fatalf("expected ErrLeaseHeld for node-b, got %v", err)
	}

	// Renew with valid epoch succeeds and extends ExpiresAt.
	clk.Advance(10 * time.Second)
	l1Renewed, err := store.Renew(ctx, "shard:site-1:0", "node-a", l1.Epoch, ttl)
	if err != nil {
		t.Fatalf("renew failed: %v", err)
	}
	if l1Renewed.Epoch != l1.Epoch {
		t.Fatalf("renew changed epoch: got %d, want %d", l1Renewed.Epoch, l1.Epoch)
	}
	if !l1Renewed.ExpiresAt.Equal(clk.Now().Add(ttl)) {
		t.Fatalf("unexpected renewed ExpiresAt: got %v, want %v", l1Renewed.ExpiresAt, clk.Now().Add(ttl))
	}

	// Renew with stale epoch fails with ErrStaleEpoch.
	if _, err := store.Renew(ctx, "shard:site-1:0", "node-a", l1.Epoch-1, ttl); !errors.Is(err, ErrStaleEpoch) {
		t.Fatalf("expected ErrStaleEpoch on stale renew, got %v", err)
	}

	// Release with wrong owner fails with ErrStaleEpoch.
	if err := store.Release(ctx, "shard:site-1:0", "node-b", l1.Epoch); !errors.Is(err, ErrStaleEpoch) {
		t.Fatalf("expected ErrStaleEpoch on wrong-owner release, got %v", err)
	}

	// Valid release succeeds; Inspect reports not live.
	if err := store.Release(ctx, "shard:site-1:0", "node-a", l1.Epoch); err != nil {
		t.Fatalf("release failed: %v", err)
	}
	if _, ok, err := store.Inspect(ctx, "shard:site-1:0"); err != nil || ok {
		t.Fatalf("expected no live lease after release, got ok=%v err=%v", ok, err)
	}

	// Re-acquire after release must strictly increment monotonic epoch to 2.
	l2, err := store.Acquire(ctx, "shard:site-1:0", "node-a", ttl)
	if err != nil {
		t.Fatalf("re-acquire failed: %v", err)
	}
	if l2.Epoch != 2 {
		t.Fatalf("expected monotonic epoch 2 after release, got %d", l2.Epoch)
	}

	// Replaying old epoch 1 after new epoch 2 acquisition fails with ErrStaleEpoch.
	if err := store.Release(ctx, "shard:site-1:0", "node-a", l1.Epoch); !errors.Is(err, ErrStaleEpoch) {
		t.Fatalf("expected ErrStaleEpoch on stale release, got %v", err)
	}
}

func TestAbruptLeaseExpiryTakeover(t *testing.T) {
	ctx := context.Background()
	clk := newFakeClock(time.Date(2026, 12, 22, 10, 0, 0, 0, time.UTC))
	store := NewInMemoryLeaseStore(clk.Now)
	ttl := 30 * time.Second
	key := "flowagg:site-dc1:shard-0"

	mgrA, err := NewLeaseManager(LeaseManagerConfig{
		Store:    store,
		SelfID:   "collector-a",
		LeaseTTL: ttl,
		Clock:    clk.Now,
	})
	if err != nil {
		t.Fatalf("NewLeaseManager A: %v", err)
	}
	mgrB, err := NewLeaseManager(LeaseManagerConfig{
		Store:    store,
		SelfID:   "collector-b",
		LeaseTTL: ttl,
		Clock:    clk.Now,
	})
	if err != nil {
		t.Fatalf("NewLeaseManager B: %v", err)
	}

	// Node A acquires epoch 1.
	lA, err := mgrA.AcquireOrRenew(ctx, key)
	if err != nil {
		t.Fatalf("node A acquire failed: %v", err)
	}
	if lA.Epoch != 1 {
		t.Fatalf("expected epoch 1, got %d", lA.Epoch)
	}

	// Node A freezes / stops renewing; clock advances past TTL.
	clk.Advance(ttl + time.Second)

	// Node B takes over and receives epoch 2.
	lB, err := mgrB.AcquireOrRenew(ctx, key)
	if err != nil {
		t.Fatalf("node B takeover failed: %v", err)
	}
	if lB.Epoch != 2 || lB.OwnerID != "collector-b" {
		t.Fatalf("unexpected takeover lease: %+v", lB)
	}

	// Node A's stale epoch 1 flush is rejected with ErrStaleEpoch and increments StaleEpochDropped.
	flushed := false
	err = mgrA.FlushWithFencing(ctx, key, lA.Epoch, func(context.Context) error {
		flushed = true
		return nil
	})
	if !errors.Is(err, ErrStaleEpoch) {
		t.Fatalf("expected ErrStaleEpoch for node A stale flush, got %v", err)
	}
	if flushed {
		t.Fatal("stale epoch flush callback must not execute")
	}
	if got := mgrA.StaleEpochDropped(); got != 1 {
		t.Fatalf("expected StaleEpochDropped=1 on node A, got %d", got)
	}

	// FencingGuard also rejects node A's stale epoch 1.
	guardA := NewFencingGuard(store, key, "collector-a", lA.Epoch, clk.Now)
	if err := guardA.Validate(ctx); !errors.Is(err, ErrStaleEpoch) {
		t.Fatalf("expected ErrStaleEpoch from guardA, got %v", err)
	}

	// Node A's renew attempt fails with ErrStaleEpoch and self-fences node A.
	if _, err := mgrA.AcquireOrRenew(ctx, key); !errors.Is(err, ErrLeaseExpired) && !errors.Is(err, ErrStaleEpoch) {
		t.Fatalf("expected ErrLeaseExpired or ErrStaleEpoch on node A renew, got %v", err)
	}
	if !mgrA.IsFenced() {
		t.Fatal("expected node A to self-fence after failed renew/expiry")
	}

	// Node B's current epoch 2 flush succeeds.
	flushedB := false
	if err := mgrB.FlushWithFencing(ctx, key, lB.Epoch, func(context.Context) error {
		flushedB = true
		return nil
	}); err != nil {
		t.Fatalf("node B flush failed: %v", err)
	}
	if !flushedB {
		t.Fatal("expected node B flush callback to run")
	}
}

func TestGracefulRebalance(t *testing.T) {
	ctx := context.Background()
	clk := newFakeClock(time.Date(2026, 12, 22, 10, 0, 0, 0, time.UTC))
	store := NewInMemoryLeaseStore(clk.Now)
	ttl := 30 * time.Second
	key := "snmptrap:site-dc1:shard-1"

	mgrA, err := NewLeaseManager(LeaseManagerConfig{
		Store:    store,
		SelfID:   "collector-a",
		LeaseTTL: ttl,
		Clock:    clk.Now,
	})
	if err != nil {
		t.Fatalf("NewLeaseManager A: %v", err)
	}
	mgrB, err := NewLeaseManager(LeaseManagerConfig{
		Store:    store,
		SelfID:   "collector-b",
		LeaseTTL: ttl,
		Clock:    clk.Now,
	})
	if err != nil {
		t.Fatalf("NewLeaseManager B: %v", err)
	}

	lA, err := mgrA.AcquireOrRenew(ctx, key)
	if err != nil {
		t.Fatalf("node A acquire failed: %v", err)
	}

	// During drain, node A must still own the lease so zero overlap occurs.
	drained := false
	if err := mgrA.GracefulRelease(ctx, func(drainCtx context.Context) error {
		if err := ValidateFencingEpoch(drainCtx, store, key, "collector-a", lA.Epoch, clk.Now()); err != nil {
			t.Fatalf("expected node A to still hold lease during drain, got %v", err)
		}
		if _, err := store.Acquire(drainCtx, key, "collector-b", ttl); !errors.Is(err, ErrLeaseHeld) {
			t.Fatalf("expected ErrLeaseHeld for node B during drain, got %v", err)
		}
		drained = true
		return nil
	}); err != nil {
		t.Fatalf("GracefulRelease failed: %v", err)
	}
	if !drained {
		t.Fatal("expected drain callback to execute during GracefulRelease")
	}
	if _, ok := mgrA.CurrentEpoch(key); ok {
		t.Fatal("expected node A to drop CurrentEpoch after GracefulRelease")
	}
	if got := mgrA.StaleEpochDropped(); got != 0 {
		t.Fatalf("expected StaleEpochDropped=0 on graceful drain, got %d", got)
	}

	// Node B acquires cleanly with incremented epoch 2.
	lB, err := mgrB.AcquireOrRenew(ctx, key)
	if err != nil {
		t.Fatalf("node B acquire after graceful release failed: %v", err)
	}
	if lB.Epoch != 2 {
		t.Fatalf("expected epoch 2 for node B, got %d", lB.Epoch)
	}
}

func TestPartitionSelfFencingOnSafetyMargin(t *testing.T) {
	ctx := context.Background()
	clk := newFakeClock(time.Date(2026, 12, 22, 10, 0, 0, 0, time.UTC))
	store := NewInMemoryLeaseStore(clk.Now)
	ttl := 30 * time.Second
	key := "flowagg:site-dc1:shard-2"

	var fencedCalls atomic.Int32
	var fencedKey string
	var fencedEpoch uint64
	var fencedReason error

	mgr, err := NewLeaseManager(LeaseManagerConfig{
		Store:    store,
		SelfID:   "collector-a",
		LeaseTTL: ttl,
		Clock:    clk.Now,
		OnFenced: func(k string, epoch uint64, reason error) {
			fencedCalls.Add(1)
			fencedKey = k
			fencedEpoch = epoch
			fencedReason = reason
		},
	})
	if err != nil {
		t.Fatalf("NewLeaseManager: %v", err)
	}

	l, err := mgr.AcquireOrRenew(ctx, key)
	if err != nil {
		t.Fatalf("acquire failed: %v", err)
	}

	// Advance to exactly TTL - TTL/3 = 20s (safety margin boundary).
	clk.Advance(ttl - ttl/3)

	if err := mgr.RenewAll(ctx); !errors.Is(err, ErrLeaseExpired) {
		t.Fatalf("expected ErrLeaseExpired at TTL - TTL/3 safety margin, got %v", err)
	}
	if !mgr.IsFenced() {
		t.Fatal("expected IsFenced() == true after crossing safety margin")
	}
	if fencedCalls.Load() != 1 || fencedKey != key || fencedEpoch != l.Epoch || !errors.Is(fencedReason, ErrLeaseExpired) {
		t.Fatalf("unexpected OnFenced invocation: calls=%d key=%q epoch=%d reason=%v",
			fencedCalls.Load(), fencedKey, fencedEpoch, fencedReason)
	}
	if _, ok := mgr.CurrentEpoch(key); ok {
		t.Fatal("expected CurrentEpoch to return false when fenced")
	}

	// B-6 / Q-55-03 Option a: GracefulRelease when already fenced drops in-flight
	// window without calling onDrain and increments StaleEpochDropped.
	drainCalled := false
	if err := mgr.GracefulRelease(ctx, func(context.Context) error {
		drainCalled = true
		return nil
	}); !errors.Is(err, ErrFenced) {
		t.Fatalf("expected ErrFenced on GracefulRelease while fenced, got %v", err)
	}
	if drainCalled {
		t.Fatal("onDrain must not be called when already fenced (Option a)")
	}
	if got := mgr.StaleEpochDropped(); got != 1 {
		t.Fatalf("expected StaleEpochDropped=1 after fenced GracefulRelease, got %d", got)
	}

	// FlushWithFencing while fenced also drops and increments StaleEpochDropped.
	if err := mgr.FlushWithFencing(ctx, key, l.Epoch, func(context.Context) error {
		t.Fatal("flushFn must not be called while fenced")
		return nil
	}); !errors.Is(err, ErrFenced) {
		t.Fatalf("expected ErrFenced from FlushWithFencing while fenced, got %v", err)
	}
	if got := mgr.StaleEpochDropped(); got != 2 {
		t.Fatalf("expected StaleEpochDropped=2 after fenced FlushWithFencing, got %d", got)
	}
}

func TestPartitionSelfFencingOnRenewError(t *testing.T) {
	ctx := context.Background()
	clk := newFakeClock(time.Date(2026, 12, 22, 10, 0, 0, 0, time.UTC))
	base := NewInMemoryLeaseStore(clk.Now)
	networkErr := errors.New("simulated control-plane partition")
	store := &failingRenewStore{LeaseStore: base, renewErr: networkErr}
	key := "snmptrap:site-dc1:shard-3"

	var fencedCount atomic.Int32
	mgr, err := NewLeaseManager(LeaseManagerConfig{
		Store:    store,
		SelfID:   "collector-a",
		LeaseTTL: 30 * time.Second,
		Clock:    clk.Now,
		OnFenced: func(string, uint64, error) {
			fencedCount.Add(1)
		},
	})
	if err != nil {
		t.Fatalf("NewLeaseManager: %v", err)
	}

	if _, err := mgr.AcquireOrRenew(ctx, key); err != nil {
		t.Fatalf("acquire failed: %v", err)
	}

	// Partition occurs well before expiry; fail-closed self-fence must trigger immediately.
	clk.Advance(5 * time.Second)
	store.failRenew.Store(true)

	if err := mgr.RenewAll(ctx); !errors.Is(err, networkErr) {
		t.Fatalf("expected networkErr from RenewAll, got %v", err)
	}
	if !mgr.IsFenced() {
		t.Fatal("expected immediate self-fence on renewal error")
	}
	if fencedCount.Load() != 1 {
		t.Fatalf("expected OnFenced to be called once, got %d", fencedCount.Load())
	}
}

func TestLeaseManagerStartStopBackgroundRenew(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	store := NewInMemoryLeaseStore(nil)
	mgr, err := NewLeaseManager(LeaseManagerConfig{
		Store:         store,
		SelfID:        "collector-bg",
		LeaseTTL:      200 * time.Millisecond,
		RenewInterval: 20 * time.Millisecond,
	})
	if err != nil {
		t.Fatalf("NewLeaseManager: %v", err)
	}

	if _, err := mgr.AcquireOrRenew(ctx, "bg:key"); err != nil {
		t.Fatalf("acquire failed: %v", err)
	}

	mgr.Start(ctx)
	mgr.Start(ctx) // idempotent

	time.Sleep(60 * time.Millisecond)

	if mgr.IsFenced() {
		t.Fatal("expected manager to stay healthy during background renewal")
	}

	mgr.Stop()
	mgr.Stop() // idempotent
}

func TestConsistentHashRingWithLeaseOwnership(t *testing.T) {
	ctx := context.Background()
	clk := newFakeClock(time.Date(2026, 12, 22, 10, 0, 0, 0, time.UTC))
	store := NewInMemoryLeaseStore(clk.Now)
	peers := []string{"collector-0", "collector-1", "collector-2"}
	ring := NewConsistentHashRing(peers, DefaultVirtualNodes)

	owner, ok := ring.Owner("tenant-a", "site-dc1", "switch-01")
	if !ok {
		t.Fatal("expected ring owner")
	}

	mgr, err := NewLeaseManager(LeaseManagerConfig{
		Store:    store,
		SelfID:   owner,
		LeaseTTL: 30 * time.Second,
		Clock:    clk.Now,
	})
	if err != nil {
		t.Fatalf("NewLeaseManager: %v", err)
	}

	leaseKey := "target:tenant-a:site-dc1:switch-01"
	l, err := mgr.AcquireOrRenew(ctx, leaseKey)
	if err != nil {
		t.Fatalf("acquire failed: %v", err)
	}
	if err := mgr.ValidateEpoch(leaseKey, owner, l.Epoch); err != nil {
		t.Fatalf("ValidateEpoch failed: %v", err)
	}
}
