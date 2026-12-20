package netflow

import (
	"sync"
	"sync/atomic"
	"time"
)

const (
	// DefaultMaxActiveFlows caps active flow tuples per aggregation window.
	DefaultMaxActiveFlows = 100000
	// DefaultFlushInterval is the default aggregation window duration.
	DefaultFlushInterval = 10 * time.Second
	// EphemeralPortThreshold is the port number at/above which ports are collapsed
	// when CollapseEphemeralPorts is enabled and table occupancy exceeds 80%.
	EphemeralPortThreshold = 32768
	// OverflowBucketLabel is the sentinel IP used for __overflow__ aggregation.
	OverflowBucketLabel = "__overflow__"
)

// AggregatorConfig configures the bounded flowagg edge pre-aggregator.
type AggregatorConfig struct {
	MaxActiveFlows         int
	FlushInterval          time.Duration
	CollapseEphemeralPorts bool
}

// AggregatorStats holds atomic counters for flowagg.
type AggregatorStats struct {
	RecordsIn      atomic.Uint64
	Overflowed     atomic.Uint64
	CollapsedPorts atomic.Uint64
	Flushes        atomic.Uint64
}

// Aggregator is a bounded, thread-safe windowed edge pre-aggregator.
type Aggregator struct {
	cfg   AggregatorConfig
	mu    sync.Mutex
	flows map[FlowKey]*AggregatedFlow
	stats AggregatorStats
}

// NewAggregator constructs a bounded Aggregator.
func NewAggregator(cfg AggregatorConfig) *Aggregator {
	if cfg.MaxActiveFlows <= 0 {
		cfg.MaxActiveFlows = DefaultMaxActiveFlows
	}
	if cfg.FlushInterval <= 0 {
		cfg.FlushInterval = DefaultFlushInterval
	}
	return &Aggregator{
		cfg:   cfg,
		flows: make(map[FlowKey]*AggregatedFlow),
	}
}

// Add inserts or merges a FlowRecord into the current aggregation window.
func (a *Aggregator) Add(rec FlowRecord) {
	a.stats.RecordsIn.Add(1)

	key := FlowKey{
		TenantID:   rec.TenantID,
		SiteID:     rec.SiteID,
		ExporterIP: rec.ExporterIP,
		SrcIP:      rec.SrcIP,
		DstIP:      rec.DstIP,
		SrcPort:    rec.SrcPort,
		DstPort:    rec.DstPort,
		Protocol:   rec.Protocol,
		TOS:        rec.TOS,
		InputIf:    rec.InputIf,
		OutputIf:   rec.OutputIf,
		SrcAS:      rec.SrcAS,
		DstAS:      rec.DstAS,
	}

	ts := rec.Timestamp
	if ts.IsZero() {
		ts = time.Now().UTC()
	}

	a.mu.Lock()
	defer a.mu.Unlock()

	if a.cfg.CollapseEphemeralPorts && len(a.flows)*10 >= a.cfg.MaxActiveFlows*8 {
		collapsed := false
		if key.SrcPort >= EphemeralPortThreshold {
			key.SrcPort = 0
			collapsed = true
		}
		if key.DstPort >= EphemeralPortThreshold {
			key.DstPort = 0
			collapsed = true
		}
		if collapsed {
			a.stats.CollapsedPorts.Add(1)
		}
	}

	if existing, ok := a.flows[key]; ok {
		existing.Packets += rec.Packets
		existing.Bytes += rec.Bytes
		existing.FlowCount++
		existing.TCPFlags |= rec.TCPFlags
		if ts.Before(existing.FirstSeen) {
			existing.FirstSeen = ts
		}
		if ts.After(existing.LastSeen) {
			existing.LastSeen = ts
		}
		return
	}

	if len(a.flows) >= a.cfg.MaxActiveFlows {
		a.stats.Overflowed.Add(1)
		ovKey := FlowKey{
			TenantID:   rec.TenantID,
			SiteID:     rec.SiteID,
			ExporterIP: rec.ExporterIP,
			SrcIP:      OverflowBucketLabel,
			DstIP:      OverflowBucketLabel,
			Protocol:   rec.Protocol,
		}
		if existing, ok := a.flows[ovKey]; ok {
			existing.Packets += rec.Packets
			existing.Bytes += rec.Bytes
			existing.FlowCount++
			existing.TCPFlags |= rec.TCPFlags
			if ts.Before(existing.FirstSeen) {
				existing.FirstSeen = ts
			}
			if ts.After(existing.LastSeen) {
				existing.LastSeen = ts
			}
			return
		}
		a.flows[ovKey] = &AggregatedFlow{
			Key:       ovKey,
			Packets:   rec.Packets,
			Bytes:     rec.Bytes,
			FlowCount: 1,
			TCPFlags:  rec.TCPFlags,
			FirstSeen: ts,
			LastSeen:  ts,
			Overflow:  true,
		}
		return
	}

	a.flows[key] = &AggregatedFlow{
		Key:       key,
		Packets:   rec.Packets,
		Bytes:     rec.Bytes,
		FlowCount: 1,
		TCPFlags:  rec.TCPFlags,
		FirstSeen: ts,
		LastSeen:  ts,
	}
}

// Flush drains and returns all aggregated flows in the current window.
func (a *Aggregator) Flush() []AggregatedFlow {
	a.mu.Lock()
	if len(a.flows) == 0 {
		a.mu.Unlock()
		return nil
	}
	out := make([]AggregatedFlow, 0, len(a.flows))
	for _, f := range a.flows {
		out = append(out, *f)
	}
	a.flows = make(map[FlowKey]*AggregatedFlow)
	a.mu.Unlock()

	a.stats.Flushes.Add(1)
	return out
}

// Len returns the number of active flow keys in the current window.
func (a *Aggregator) Len() int {
	a.mu.Lock()
	defer a.mu.Unlock()
	return len(a.flows)
}

// Stats returns a pointer to the aggregator's atomic stats.
func (a *Aggregator) Stats() *AggregatorStats {
	return &a.stats
}
