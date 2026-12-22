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
	// DefaultRawSampleRate forwards 1 in 100 raw records when RawMode is "sampled".
	DefaultRawSampleRate uint64 = 100
	// DefaultMaxOverflowRawPerWindow caps raw records forwarded in "on_overflow" mode per window.
	DefaultMaxOverflowRawPerWindow uint64 = 1000
	// DefaultLateTolerance is the default late-arrival watermark tolerance.
	DefaultLateTolerance = 30 * time.Second

	flowWireOverheadBytes uint64 = 64
)

// AggregatorConfig configures the bounded flowagg edge pre-aggregator.
type AggregatorConfig struct {
	MaxActiveFlows          int
	FlushInterval           time.Duration
	CollapseEphemeralPorts  bool
	RawMode                 RawFlowMode
	RawSampleRate           uint64
	MaxOverflowRawPerWindow uint64
	LateTolerance           time.Duration
	OnRawFlow               func(FlowRecord)
}

// AggregatorStats holds atomic counters for flowagg.
type AggregatorStats struct {
	RecordsIn          atomic.Uint64
	RecordsOut         atomic.Uint64
	Overflowed         atomic.Uint64
	CollapsedPorts     atomic.Uint64
	Flushes            atomic.Uint64
	LateRecords        atomic.Uint64
	SampledRecords     atomic.Uint64
	RawForwarded       atomic.Uint64
	RawBytesIn         atomic.Uint64
	AggregatedBytesOut atomic.Uint64
}

// ReductionRatio returns RawBytesIn / max(1, AggregatedBytesOut), or 0 if no input was observed.
func (s *AggregatorStats) ReductionRatio() float64 {
	in := s.RawBytesIn.Load()
	if in == 0 {
		return 0
	}
	out := s.AggregatedBytesOut.Load()
	if out == 0 {
		out = 1
	}
	return float64(in) / float64(out)
}

// BytesSaved returns max(0, RawBytesIn - AggregatedBytesOut).
func (s *AggregatorStats) BytesSaved() int64 {
	in := s.RawBytesIn.Load()
	out := s.AggregatedBytesOut.Load()
	if out >= in {
		return 0
	}
	return int64(in - out)
}

// Aggregator is a bounded, thread-safe windowed edge pre-aggregator.
type Aggregator struct {
	cfg               AggregatorConfig
	mu                sync.Mutex
	flows             map[FlowKey]*AggregatedFlow
	watermark         time.Time
	overflowRawInWin  uint64
	stats             AggregatorStats
}

// NewAggregator constructs a bounded Aggregator.
func NewAggregator(cfg AggregatorConfig) *Aggregator {
	if cfg.MaxActiveFlows <= 0 {
		cfg.MaxActiveFlows = DefaultMaxActiveFlows
	}
	if cfg.FlushInterval <= 0 {
		cfg.FlushInterval = DefaultFlushInterval
	}
	if cfg.RawMode == "" {
		cfg.RawMode = RawModeNone
	}
	if cfg.RawSampleRate == 0 {
		cfg.RawSampleRate = DefaultRawSampleRate
	}
	if cfg.MaxOverflowRawPerWindow == 0 {
		cfg.MaxOverflowRawPerWindow = DefaultMaxOverflowRawPerWindow
	}
	if cfg.LateTolerance <= 0 {
		cfg.LateTolerance = DefaultLateTolerance
	}
	return &Aggregator{
		cfg:   cfg,
		flows: make(map[FlowKey]*AggregatedFlow),
	}
}

func estimateRawFlowBytes(rec FlowRecord) uint64 {
	return flowWireOverheadBytes +
		uint64(len(rec.TenantID)+len(rec.SiteID)+len(rec.ExporterIP)+
			len(rec.ProtocolVersion)+len(rec.SrcIP)+len(rec.DstIP))
}

func estimateAggFlowBytes(f AggregatedFlow) uint64 {
	return flowWireOverheadBytes +
		uint64(len(f.Key.TenantID)+len(f.Key.SiteID)+len(f.Key.ExporterIP)+
			len(f.Key.SrcIP)+len(f.Key.DstIP))
}

// Add inserts or merges a FlowRecord into the current aggregation window.
// OnRawFlow (when configured and selected by RawMode) is invoked strictly outside a.mu.
func (a *Aggregator) Add(rec FlowRecord) {
	seq := a.stats.RecordsIn.Add(1)
	a.stats.RawBytesIn.Add(estimateRawFlowBytes(rec))

	samplingRate := rec.SamplingRate
	if samplingRate > 1 {
		a.stats.SampledRecords.Add(1)
	} else if samplingRate == 0 {
		samplingRate = 1
	}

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

	hitOverflow := false
	forwardRaw := false

	a.mu.Lock()

	isLate := false
	if a.watermark.IsZero() || ts.After(a.watermark) {
		a.watermark = ts
	} else if a.watermark.Sub(ts) > a.cfg.LateTolerance {
		isLate = true
		a.stats.LateRecords.Add(1)
	}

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
		if samplingRate > existing.SamplingRate {
			existing.SamplingRate = samplingRate
		}
		if isLate {
			existing.Late = true
		}
		if ts.Before(existing.FirstSeen) {
			existing.FirstSeen = ts
		}
		if ts.After(existing.LastSeen) {
			existing.LastSeen = ts
		}
	} else if len(a.flows) >= a.cfg.MaxActiveFlows {
		hitOverflow = true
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
			if samplingRate > existing.SamplingRate {
				existing.SamplingRate = samplingRate
			}
			if isLate {
				existing.Late = true
			}
			if ts.Before(existing.FirstSeen) {
				existing.FirstSeen = ts
			}
			if ts.After(existing.LastSeen) {
				existing.LastSeen = ts
			}
		} else {
			a.flows[ovKey] = &AggregatedFlow{
				Key:          ovKey,
				Packets:      rec.Packets,
				Bytes:        rec.Bytes,
				FlowCount:    1,
				TCPFlags:     rec.TCPFlags,
				SamplingRate: samplingRate,
				FirstSeen:    ts,
				LastSeen:     ts,
				Overflow:     true,
				Late:         isLate,
			}
		}
	} else {
		a.flows[key] = &AggregatedFlow{
			Key:          key,
			Packets:      rec.Packets,
			Bytes:        rec.Bytes,
			FlowCount:    1,
			TCPFlags:     rec.TCPFlags,
			SamplingRate: samplingRate,
			FirstSeen:    ts,
			LastSeen:     ts,
			Late:         isLate,
		}
	}

	if a.cfg.OnRawFlow != nil {
		switch a.cfg.RawMode {
		case RawModeAll:
			forwardRaw = true
		case RawModeSampled:
			if (seq-1)%a.cfg.RawSampleRate == 0 {
				forwardRaw = true
			}
		case RawModeOnOverflow:
			if hitOverflow && a.overflowRawInWin < a.cfg.MaxOverflowRawPerWindow {
				a.overflowRawInWin++
				forwardRaw = true
			}
		case RawModeNone:
			// Disabled by default (D-55-09).
		}
	}

	a.mu.Unlock()

	if forwardRaw {
		a.stats.RawForwarded.Add(1)
		a.cfg.OnRawFlow(rec)
	}
}

// Flush drains and returns all aggregated flows in the current window.
func (a *Aggregator) Flush() []AggregatedFlow {
	a.mu.Lock()
	if len(a.flows) == 0 {
		a.overflowRawInWin = 0
		a.mu.Unlock()
		return nil
	}
	out := make([]AggregatedFlow, 0, len(a.flows))
	var outBytes uint64
	for _, f := range a.flows {
		cp := *f
		out = append(out, cp)
		outBytes += estimateAggFlowBytes(cp)
	}
	a.flows = make(map[FlowKey]*AggregatedFlow)
	a.overflowRawInWin = 0
	a.mu.Unlock()

	a.stats.RecordsOut.Add(uint64(len(out)))
	a.stats.AggregatedBytesOut.Add(outBytes)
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
