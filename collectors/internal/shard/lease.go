package shard

import (
	"context"
	"errors"
	"sync"
	"sync/atomic"
	"time"
)

// [HUMAN REVIEW] Security/reliability-critical lease ownership and epoch fencing
// primitives for Phase 55 / 49-18 (T-55-03, T-55-08). Human review is deferred to
// real-server validation (docs/validation/real-server-validation-register.md).

const (
	// DefaultLeaseTTL is the default duration a collector owns a shard lease
	// without a successful renewal.
	DefaultLeaseTTL = 30 * time.Second

	// DefaultRenewInterval is the default lease renewal cadence (TTL / 3).
	DefaultRenewInterval = DefaultLeaseTTL / 3
)

var (
	// ErrLeaseHeld indicates another live owner currently holds the lease.
	ErrLeaseHeld = errors.New("shard lease is held by another owner")

	// ErrStaleEpoch indicates a caller presented a fencing epoch or owner that
	// does not match the current lease authority.
	ErrStaleEpoch = errors.New("shard lease fencing epoch is stale")

	// ErrLeaseExpired indicates the lease has expired or does not exist.
	ErrLeaseExpired = errors.New("shard lease has expired")

	// ErrFenced indicates the local LeaseManager has self-fenced and must not
	// poll targets or flush stateful windows under its prior epoch.
	ErrFenced = errors.New("shard lease manager is fenced")
)

// Lease represents an epoch-fenced ownership record for a shard or target group.
type Lease struct {
	Key        string
	OwnerID    string
	Epoch      uint64
	AcquiredAt time.Time
	ExpiresAt  time.Time
}

// Expired reports whether the lease is at or past its expiry at time now.
func (l Lease) Expired(now time.Time) bool {
	return !now.Before(l.ExpiresAt)
}

// LeaseStore abstracts lease acquisition, renewal, release, and inspection.
//
// Phase 55 ships InMemoryLeaseStore ONLY (local_only scope boundary per D-55-08).
// Distributed Valkey/Postgres adapters are deferred to real-server validation.
type LeaseStore interface {
	Acquire(ctx context.Context, key, ownerID string, ttl time.Duration) (Lease, error)
	Renew(ctx context.Context, key, ownerID string, epoch uint64, ttl time.Duration) (Lease, error)
	Release(ctx context.Context, key, ownerID string, epoch uint64) error
	Inspect(ctx context.Context, key string) (Lease, bool, error)
}

// InMemoryLeaseStore is a single-process, thread-safe LeaseStore with an
// injectable clock for deterministic offline testing of fencing contracts.
// It tracks the highest seen epoch per key even after release or expiry so
// fencing tokens strictly increase and are never reused.
type InMemoryLeaseStore struct {
	mu       sync.Mutex
	nowFn    func() time.Time
	leases   map[string]Lease
	maxEpoch map[string]uint64
}

// NewInMemoryLeaseStore creates an InMemoryLeaseStore using clock.
// If clock is nil, time.Now is used.
func NewInMemoryLeaseStore(clock func() time.Time) *InMemoryLeaseStore {
	if clock == nil {
		clock = time.Now
	}
	return &InMemoryLeaseStore{
		nowFn:    clock,
		leases:   make(map[string]Lease),
		maxEpoch: make(map[string]uint64),
	}
}

// Acquire grants a new lease if none exists or the existing lease has expired
// (ExpiresAt <= now), incrementing the monotonic Epoch for key. If another
// live owner holds the lease, ErrLeaseHeld is returned.
func (s *InMemoryLeaseStore) Acquire(ctx context.Context, key, ownerID string, ttl time.Duration) (Lease, error) {
	if err := ctx.Err(); err != nil {
		return Lease{}, err
	}
	if key == "" || ownerID == "" || ttl <= 0 {
		return Lease{}, errors.New("shard lease acquire requires non-empty key, ownerID, and positive ttl")
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	now := s.nowFn()
	if cur, ok := s.leases[key]; ok && !cur.Expired(now) && cur.OwnerID != ownerID {
		return Lease{}, ErrLeaseHeld
	}

	nextEpoch := s.maxEpoch[key] + 1
	s.maxEpoch[key] = nextEpoch

	lease := Lease{
		Key:        key,
		OwnerID:    ownerID,
		Epoch:      nextEpoch,
		AcquiredAt: now,
		ExpiresAt:  now.Add(ttl),
	}
	s.leases[key] = lease
	return lease, nil
}

// Renew extends an existing lease only when ownerID and epoch match the
// current holder and the lease has not expired.
func (s *InMemoryLeaseStore) Renew(ctx context.Context, key, ownerID string, epoch uint64, ttl time.Duration) (Lease, error) {
	if err := ctx.Err(); err != nil {
		return Lease{}, err
	}
	if key == "" || ownerID == "" || ttl <= 0 {
		return Lease{}, errors.New("shard lease renew requires non-empty key, ownerID, and positive ttl")
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	now := s.nowFn()
	cur, ok := s.leases[key]
	if !ok {
		if epoch > 0 && epoch <= s.maxEpoch[key] {
			return Lease{}, ErrStaleEpoch
		}
		return Lease{}, ErrLeaseExpired
	}
	if cur.OwnerID != ownerID || cur.Epoch != epoch {
		return Lease{}, ErrStaleEpoch
	}
	if cur.Expired(now) {
		return Lease{}, ErrLeaseExpired
	}

	cur.ExpiresAt = now.Add(ttl)
	s.leases[key] = cur
	return cur, nil
}

// Release relinquishes a lease only when ownerID and epoch match the current
// record. The highest seen epoch for key is retained so future acquisitions
// continue to increase monotonically.
func (s *InMemoryLeaseStore) Release(ctx context.Context, key, ownerID string, epoch uint64) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	if key == "" || ownerID == "" {
		return errors.New("shard lease release requires non-empty key and ownerID")
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	cur, ok := s.leases[key]
	if !ok {
		if epoch > 0 && epoch <= s.maxEpoch[key] {
			return ErrStaleEpoch
		}
		return ErrLeaseExpired
	}
	if cur.OwnerID != ownerID || cur.Epoch != epoch {
		return ErrStaleEpoch
	}

	delete(s.leases, key)
	return nil
}

// Inspect returns the current lease record for key. The boolean return value is
// true only when a lease record exists and has not expired at the current clock.
func (s *InMemoryLeaseStore) Inspect(ctx context.Context, key string) (Lease, bool, error) {
	if err := ctx.Err(); err != nil {
		return Lease{}, false, err
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	cur, ok := s.leases[key]
	if !ok {
		return Lease{}, false, nil
	}
	if cur.Expired(s.nowFn()) {
		return cur, false, nil
	}
	return cur, true, nil
}

// LeaseManagerConfig configures a LeaseManager for a single collector node.
type LeaseManagerConfig struct {
	Store         LeaseStore
	SelfID        string
	LeaseTTL      time.Duration
	RenewInterval time.Duration
	Clock         func() time.Time
	OnFenced      func(key string, epoch uint64, reason error)
}

// LeaseManager maintains active leases for a collector node, renews them on a
// background cadence, and enforces fail-closed self-fencing at the TTL - TTL/3
// safety margin or immediately on any renewal failure.
//
// Mid-flush stale-epoch disposition (B-6 / Q-55-03, Option a):
// GracefulRelease performs an eager pre-fence flush when healthy; if already
// fenced (IsFenced() == true) or if a fencing epoch fails validation before a
// stateful flowagg/snmptrap window flush, the in-flight window is dropped and
// StaleEpochDropped is incremented for metrics and /readyz audit visibility.
type LeaseManager struct {
	store         LeaseStore
	selfID        string
	leaseTTL      time.Duration
	renewInterval time.Duration
	nowFn         func() time.Time
	onFenced      func(key string, epoch uint64, reason error)

	mu                sync.RWMutex
	leases            map[string]Lease
	fenced            atomic.Bool
	staleEpochDropped atomic.Uint64

	stopOnce sync.Once
	stopCh   chan struct{}
	doneCh   chan struct{}
	started  bool
}

// NewLeaseManager constructs a LeaseManager from cfg.
func NewLeaseManager(cfg LeaseManagerConfig) (*LeaseManager, error) {
	if cfg.Store == nil {
		return nil, errors.New("lease manager requires a non-nil LeaseStore")
	}
	if cfg.SelfID == "" {
		return nil, errors.New("lease manager requires a non-empty SelfID")
	}
	ttl := cfg.LeaseTTL
	if ttl <= 0 {
		ttl = DefaultLeaseTTL
	}
	renewInterval := cfg.RenewInterval
	if renewInterval <= 0 {
		renewInterval = ttl / 3
		if renewInterval <= 0 {
			renewInterval = DefaultRenewInterval
		}
	}
	clock := cfg.Clock
	if clock == nil {
		clock = time.Now
	}

	return &LeaseManager{
		store:         cfg.Store,
		selfID:        cfg.SelfID,
		leaseTTL:      ttl,
		renewInterval: renewInterval,
		nowFn:         clock,
		onFenced:      cfg.OnFenced,
		leases:        make(map[string]Lease),
		stopCh:        make(chan struct{}),
		doneCh:        make(chan struct{}),
	}, nil
}

// Start launches the background renewal loop. Calling Start more than once is
// a no-op.
func (m *LeaseManager) Start(ctx context.Context) {
	m.mu.Lock()
	if m.started {
		m.mu.Unlock()
		return
	}
	m.started = true
	m.mu.Unlock()

	go func() {
		defer close(m.doneCh)
		ticker := time.NewTicker(m.renewInterval)
		defer ticker.Stop()

		for {
			select {
			case <-ctx.Done():
				return
			case <-m.stopCh:
				return
			case <-ticker.C:
				_ = m.RenewAll(ctx)
			}
		}
	}()
}

// Stop terminates the background renewal loop and waits for it to exit.
func (m *LeaseManager) Stop() {
	m.stopOnce.Do(func() {
		close(m.stopCh)
	})
	m.mu.RLock()
	started := m.started
	m.mu.RUnlock()
	if started {
		<-m.doneCh
	}
}

// SafetyDeadline returns the fail-closed self-fencing timestamp for lease
// (ExpiresAt - LeaseTTL/3).
func (m *LeaseManager) SafetyDeadline(lease Lease) time.Time {
	return lease.ExpiresAt.Add(-m.leaseTTL / 3)
}

// AcquireOrRenew acquires key if not currently held by this node, or renews it
// if held. Fails closed and self-fences immediately on any renewal failure or
// if the lease has crossed the TTL - TTL/3 safety margin.
func (m *LeaseManager) AcquireOrRenew(ctx context.Context, key string) (Lease, error) {
	if m.IsFenced() {
		return Lease{}, ErrFenced
	}

	m.mu.RLock()
	cur, held := m.leases[key]
	m.mu.RUnlock()

	if held {
		if !m.nowFn().Before(m.SafetyDeadline(cur)) {
			m.selfFence(cur.Key, cur.Epoch, ErrLeaseExpired)
			return Lease{}, ErrLeaseExpired
		}
		renewed, err := m.store.Renew(ctx, key, m.selfID, cur.Epoch, m.leaseTTL)
		if err != nil {
			m.selfFence(cur.Key, cur.Epoch, err)
			return Lease{}, err
		}
		m.mu.Lock()
		if m.fenced.Load() {
			m.mu.Unlock()
			return Lease{}, ErrFenced
		}
		m.leases[key] = renewed
		m.mu.Unlock()
		return renewed, nil
	}

	acquired, err := m.store.Acquire(ctx, key, m.selfID, m.leaseTTL)
	if err != nil {
		return Lease{}, err
	}
	m.mu.Lock()
	if m.fenced.Load() {
		m.mu.Unlock()
		return Lease{}, ErrFenced
	}
	m.leases[key] = acquired
	m.mu.Unlock()
	return acquired, nil
}

// RenewAll checks safety margins and renews every lease held by this node.
// If any lease crosses the TTL - TTL/3 safety margin or fails renewal, the
// manager immediately drops ownership, sets IsFenced() == true, and invokes
// OnFenced.
func (m *LeaseManager) RenewAll(ctx context.Context) error {
	if m.IsFenced() {
		return ErrFenced
	}

	m.mu.RLock()
	snapshot := make([]Lease, 0, len(m.leases))
	for _, l := range m.leases {
		snapshot = append(snapshot, l)
	}
	m.mu.RUnlock()

	now := m.nowFn()
	for _, l := range snapshot {
		if !now.Before(m.SafetyDeadline(l)) {
			m.selfFence(l.Key, l.Epoch, ErrLeaseExpired)
			return ErrLeaseExpired
		}
	}

	for _, l := range snapshot {
		renewed, err := m.store.Renew(ctx, l.Key, m.selfID, l.Epoch, m.leaseTTL)
		if err != nil {
			m.selfFence(l.Key, l.Epoch, err)
			return err
		}
		m.mu.Lock()
		if m.fenced.Load() {
			m.mu.Unlock()
			return ErrFenced
		}
		m.leases[l.Key] = renewed
		m.mu.Unlock()
	}

	return nil
}

// GracefulRelease flushes stateful flowagg/snmptrap windows via onDrain before
// releasing all held leases (B-6 / Q-55-03 Option a). If the manager is
// already fenced (IsFenced() == true), the in-flight window is dropped without
// invoking onDrain and StaleEpochDropped is incremented.
func (m *LeaseManager) GracefulRelease(ctx context.Context, onDrain func(context.Context) error) error {
	if m.IsFenced() {
		m.staleEpochDropped.Add(1)
		return ErrFenced
	}

	var errs []error
	if onDrain != nil {
		if err := onDrain(ctx); err != nil {
			errs = append(errs, err)
		}
	}

	if m.IsFenced() {
		m.staleEpochDropped.Add(1)
		errs = append(errs, ErrFenced)
		return errors.Join(errs...)
	}

	m.mu.Lock()
	snapshot := make([]Lease, 0, len(m.leases))
	for _, l := range m.leases {
		snapshot = append(snapshot, l)
	}
	m.leases = make(map[string]Lease)
	m.mu.Unlock()

	for _, l := range snapshot {
		if err := m.store.Release(ctx, l.Key, m.selfID, l.Epoch); err != nil {
			errs = append(errs, err)
		}
	}

	return errors.Join(errs...)
}

// FlushWithFencing guards a stateful flowagg/snmptrap window flush with both
// local self-fence state and store epoch validation. Under B-6 / Q-55-03
// Option a, if already fenced or if the epoch is stale/expired, the window is
// dropped without calling flushFn and StaleEpochDropped is incremented.
func (m *LeaseManager) FlushWithFencing(ctx context.Context, key string, epoch uint64, flushFn func(context.Context) error) error {
	if m.IsFenced() {
		m.staleEpochDropped.Add(1)
		return ErrFenced
	}
	if err := ValidateFencingEpoch(ctx, m.store, key, m.selfID, epoch, m.nowFn()); err != nil {
		m.staleEpochDropped.Add(1)
		return err
	}
	if flushFn != nil {
		return flushFn(ctx)
	}
	return nil
}

// IsFenced reports whether the manager has transitioned into the fail-closed
// self-fenced state.
func (m *LeaseManager) IsFenced() bool {
	return m.fenced.Load()
}

// StaleEpochDropped returns the cumulative count of in-flight stateful windows
// dropped due to self-fencing or stale fencing epochs (B-6 / Q-55-03 Option a).
func (m *LeaseManager) StaleEpochDropped() uint64 {
	return m.staleEpochDropped.Load()
}

// RecordStaleEpochDrop increments the StaleEpochDropped audit counter.
func (m *LeaseManager) RecordStaleEpochDrop() {
	m.staleEpochDropped.Add(1)
}

// CurrentEpoch returns the active epoch held by this manager for key, or
// (0, false) if not held or if the manager is fenced.
func (m *LeaseManager) CurrentEpoch(key string) (uint64, bool) {
	if m.IsFenced() {
		return 0, false
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	l, ok := m.leases[key]
	if !ok {
		return 0, false
	}
	return l.Epoch, true
}

// ValidateEpoch verifies that (key, ownerID, epoch) is currently valid against
// the backing LeaseStore and local fence state.
func (m *LeaseManager) ValidateEpoch(key, ownerID string, epoch uint64) error {
	return m.ValidateEpochContext(context.Background(), key, ownerID, epoch)
}

// ValidateEpochContext is the context-aware counterpart of ValidateEpoch.
func (m *LeaseManager) ValidateEpochContext(ctx context.Context, key, ownerID string, epoch uint64) error {
	if ownerID == m.selfID && m.IsFenced() {
		return ErrFenced
	}
	return ValidateFencingEpoch(ctx, m.store, key, ownerID, epoch, m.nowFn())
}

// ValidateFencingEpoch checks that store currently grants key to ownerID at
// exact monotonic epoch and has not expired at time now.
func ValidateFencingEpoch(ctx context.Context, store LeaseStore, key, ownerID string, epoch uint64, now time.Time) error {
	if store == nil {
		return errors.New("fencing validation requires a non-nil LeaseStore")
	}
	lease, ok, err := store.Inspect(ctx, key)
	if err != nil {
		return err
	}
	if !ok {
		if lease.Key != "" {
			if lease.OwnerID != ownerID || lease.Epoch != epoch {
				return ErrStaleEpoch
			}
			return ErrLeaseExpired
		}
		return ErrLeaseExpired
	}
	if lease.OwnerID != ownerID || lease.Epoch != epoch {
		return ErrStaleEpoch
	}
	if lease.Expired(now) {
		return ErrLeaseExpired
	}
	return nil
}

// FencingGuard binds a single lease claim for repeated pre-flush validation.
type FencingGuard struct {
	store   LeaseStore
	key     string
	ownerID string
	epoch   uint64
	nowFn   func() time.Time
}

// NewFencingGuard creates a FencingGuard for (key, ownerID, epoch).
func NewFencingGuard(store LeaseStore, key, ownerID string, epoch uint64, clock func() time.Time) *FencingGuard {
	if clock == nil {
		clock = time.Now
	}
	return &FencingGuard{
		store:   store,
		key:     key,
		ownerID: ownerID,
		epoch:   epoch,
		nowFn:   clock,
	}
}

// Validate verifies that this guard's fencing token is still current.
func (g *FencingGuard) Validate(ctx context.Context) error {
	return ValidateFencingEpoch(ctx, g.store, g.key, g.ownerID, g.epoch, g.nowFn())
}

func (m *LeaseManager) selfFence(key string, epoch uint64, reason error) {
	first := m.fenced.CompareAndSwap(false, true)
	m.mu.Lock()
	m.leases = make(map[string]Lease)
	cb := m.onFenced
	m.mu.Unlock()

	if first && cb != nil {
		cb(key, epoch, reason)
	}
}
