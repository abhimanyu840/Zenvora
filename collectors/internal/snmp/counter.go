package snmp

import "sync"

const (
	// DefaultMaxCounterEntries caps the number of tracked counter series to bound memory.
	DefaultMaxCounterEntries = 100_000
)

// CounterKind identifies the SNMP counter width for wraparound arithmetic.
type CounterKind uint8

const (
	CounterKind32 CounterKind = 32
	CounterKind64 CounterKind = 64
)

// CounterKey uniquely identifies a counter series per tenant, site, target, and OID.
type CounterKey struct {
	TenantID string
	SiteID   string
	TargetID string
	OID      string
}

type counterState struct {
	kind  CounterKind
	value uint64
}

// CounterTracker computes wrap-safe unsigned deltas for Counter32 and Counter64
// PDUs while bounding total tracked series.
type CounterTracker struct {
	mu         sync.Mutex
	maxEntries int
	entries    map[CounterKey]counterState
}

// NewCounterTracker creates a CounterTracker with maxEntries capacity
// (defaulting to DefaultMaxCounterEntries if <= 0).
func NewCounterTracker(maxEntries int) *CounterTracker {
	if maxEntries <= 0 {
		maxEntries = DefaultMaxCounterEntries
	}
	return &CounterTracker{
		maxEntries: maxEntries,
		entries:    make(map[CounterKey]counterState),
	}
}

// ComputeDelta records the latest counter observation and returns the unsigned
// delta since the previous observation. On the first observation or on a device
// counter reset, hasDelta is false so callers do not emit bogus spikes.
func (t *CounterTracker) ComputeDelta(key CounterKey, kind CounterKind, value uint64) (delta uint64, hasDelta bool, reset bool) {
	if t == nil {
		return 0, false, false
	}
	if kind == CounterKind32 {
		value = uint64(uint32(value))
	}

	t.mu.Lock()
	defer t.mu.Unlock()

	prev, exists := t.entries[key]
	if !exists {
		if len(t.entries) >= t.maxEntries {
			for k := range t.entries {
				delete(t.entries, k)
				break
			}
		}
		t.entries[key] = counterState{kind: kind, value: value}
		return 0, false, false
	}

	t.entries[key] = counterState{kind: kind, value: value}

	if prev.kind != kind {
		return 0, false, true
	}

	if value >= prev.value {
		return value - prev.value, true, false
	}

	// value < prev.value: distinguish wraparound from a device counter reset.
	switch kind {
	case CounterKind32:
		const mod32 = uint64(1) << 32
		wrapped := (mod32 - prev.value) + value
		// Treat as wraparound if prev was in the upper half and wrapped delta is plausible.
		if prev.value >= (uint64(1)<<31) && wrapped <= (uint64(1)<<31) {
			return wrapped, true, false
		}
		return 0, false, true
	case CounterKind64:
		// Unsigned uint64 subtraction naturally wraps mod 2^64.
		wrapped := value - prev.value
		if prev.value >= (uint64(1)<<63) && wrapped <= (uint64(1)<<62) {
			return wrapped, true, false
		}
		return 0, false, true
	default:
		return 0, false, true
	}
}
