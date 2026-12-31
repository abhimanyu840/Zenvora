package budget

import (
	"container/list"
	"hash/fnv"
	"strings"
	"sync"
	"time"
)

const (
	// DefaultMaxSeriesPerTenant is the default active-series cap per tenant per window.
	DefaultMaxSeriesPerTenant = 100_000
	// DefaultMaxTotalSeries is the default global active-series cap across all tenants per window.
	DefaultMaxTotalSeries = 1_000_000
	// DefaultCardinalityWindow is the default tumbling window duration for active-series tracking.
	DefaultCardinalityWindow = time.Hour

	envMaxSeriesPerTenant = "ZENVORA_MAX_SERIES_PER_TENANT"
	envMaxTotalSeries     = "ZENVORA_MAX_TOTAL_SERIES"
)

// CardinalityStats reports aggregate cardinality guard counters without any
// tenant_id labels.
type CardinalityStats struct {
	ActiveTenants        int
	TotalTrackedSeries   int
	AllowedTotal         uint64
	RejectedLimitTotal   uint64
	RejectedInvalidTotal uint64
	WindowResetsTotal    uint64
}

type cardinalityEntry struct {
	tenantID    string
	series      map[uint64]struct{}
	windowStart time.Time
	elem        *list.Element
}

// CardinalityGuard enforces bounded single-node per-tenant and global
// active-series limits backed by a bounded LRU tenant table and FNV-1a uint64
// series hashing within tumbling windows.
//
// [HUMAN REVIEW]: Per-tenant isolation and resource-exhaustion bounds require
// human security review before gateway ingest-path wiring.
type CardinalityGuard struct {
	maxSeriesPerTenant int
	maxTotalSeries     int
	maxTenants         int
	window             time.Duration

	mu                   sync.Mutex
	lru                  *list.List
	entries              map[string]*cardinalityEntry
	totalTracked         int
	allowedTotal         uint64
	rejectedLimitTotal   uint64
	rejectedInvalidTotal uint64
	windowResetsTotal    uint64
}

// MaxSeriesFromEnv reads ZENVORA_MAX_SERIES_PER_TENANT, falling back to
// DefaultMaxSeriesPerTenant on empty, invalid, or non-positive values.
func MaxSeriesFromEnv() int {
	if v, ok := parsePositiveIntEnv(envMaxSeriesPerTenant); ok {
		return v
	}
	return DefaultMaxSeriesPerTenant
}

// MaxTotalSeriesFromEnv reads ZENVORA_MAX_TOTAL_SERIES, falling back to
// DefaultMaxTotalSeries on empty, invalid, or non-positive values.
func MaxTotalSeriesFromEnv() int {
	if v, ok := parsePositiveIntEnv(envMaxTotalSeries); ok {
		return v
	}
	return DefaultMaxTotalSeries
}

// NewCardinalityGuard constructs a CardinalityGuard with positive-only
// fallbacks to package defaults when any parameter is <= 0.
func NewCardinalityGuard(maxSeriesPerTenant, maxTotalSeries, maxTenants int, window time.Duration) *CardinalityGuard {
	if maxSeriesPerTenant <= 0 {
		maxSeriesPerTenant = DefaultMaxSeriesPerTenant
	}
	if maxTotalSeries <= 0 {
		maxTotalSeries = DefaultMaxTotalSeries
	}
	if maxTenants <= 0 {
		maxTenants = DefaultMaxTenants
	}
	if window <= 0 {
		window = DefaultCardinalityWindow
	}
	return &CardinalityGuard{
		maxSeriesPerTenant: maxSeriesPerTenant,
		maxTotalSeries:     maxTotalSeries,
		maxTenants:         maxTenants,
		window:             window,
		lru:                list.New(),
		entries:            make(map[string]*cardinalityEntry),
	}
}

func hashSeriesKey(seriesKey string) uint64 {
	h := fnv.New64a()
	_, _ = h.Write([]byte(seriesKey))
	return h.Sum64()
}

// AllowSeries checks whether the authenticated tenantID is permitted to track
// seriesKey at timestamp now. Empty or whitespace-only tenantID or seriesKey
// fails closed (returns false). Raw seriesKey strings are hashed to FNV-1a
// uint64 values and never retained in memory.
func (g *CardinalityGuard) AllowSeries(tenantID string, seriesKey string, now time.Time) bool {
	tenantID = strings.TrimSpace(tenantID)
	seriesKey = strings.TrimSpace(seriesKey)
	if tenantID == "" || seriesKey == "" {
		g.mu.Lock()
		g.rejectedInvalidTotal++
		g.mu.Unlock()
		return false
	}

	if now.IsZero() {
		now = time.Now()
	}

	seriesHash := hashSeriesKey(seriesKey)

	g.mu.Lock()
	defer g.mu.Unlock()

	entry := g.getOrCreateEntryLocked(tenantID, now)

	// Idempotent re-observation of an already-tracked series within the window.
	if _, exists := entry.series[seriesHash]; exists {
		g.allowedTotal++
		return true
	}

	if len(entry.series) >= g.maxSeriesPerTenant || g.totalTracked >= g.maxTotalSeries {
		g.rejectedLimitTotal++
		return false
	}

	entry.series[seriesHash] = struct{}{}
	g.totalTracked++
	g.allowedTotal++
	return true
}

func (g *CardinalityGuard) getOrCreateEntryLocked(tenantID string, now time.Time) *cardinalityEntry {
	if entry, exists := g.entries[tenantID]; exists {
		g.lru.MoveToFront(entry.elem)
		if now.Sub(entry.windowStart) >= g.window {
			g.totalTracked -= len(entry.series)
			if g.totalTracked < 0 {
				g.totalTracked = 0
			}
			entry.series = make(map[uint64]struct{})
			entry.windowStart = now
			g.windowResetsTotal++
		}
		return entry
	}

	for len(g.entries) >= g.maxTenants {
		back := g.lru.Back()
		if back == nil {
			break
		}
		victim := back.Value.(*cardinalityEntry)
		g.totalTracked -= len(victim.series)
		if g.totalTracked < 0 {
			g.totalTracked = 0
		}
		g.lru.Remove(back)
		delete(g.entries, victim.tenantID)
	}

	entry := &cardinalityEntry{
		tenantID:    tenantID,
		series:      make(map[uint64]struct{}),
		windowStart: now,
	}
	entry.elem = g.lru.PushFront(entry)
	g.entries[tenantID] = entry
	return entry
}

// Stats returns a snapshot of aggregate cardinality guard statistics with zero
// per-tenant metric labels.
func (g *CardinalityGuard) Stats() CardinalityStats {
	g.mu.Lock()
	defer g.mu.Unlock()
	return CardinalityStats{
		ActiveTenants:        len(g.entries),
		TotalTrackedSeries:   g.totalTracked,
		AllowedTotal:         g.allowedTotal,
		RejectedLimitTotal:   g.rejectedLimitTotal,
		RejectedInvalidTotal: g.rejectedInvalidTotal,
		WindowResetsTotal:    g.windowResetsTotal,
	}
}
