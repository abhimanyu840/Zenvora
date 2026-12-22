package netflow

import "time"

// FlowRecord is the normalized representation of a decoded flow sample or record
// from NetFlow v5, NetFlow v9, IPFIX, or sFlow v5.
type FlowRecord struct {
	TenantID        string
	SiteID          string
	ExporterIP      string
	ProtocolVersion string
	SrcIP           string
	DstIP           string
	SrcPort         uint16
	DstPort         uint16
	Protocol        uint8
	TOS             uint8
	InputIf         uint32
	OutputIf        uint32
	SrcAS           uint32
	DstAS           uint32
	Packets         uint64
	Bytes           uint64
	TCPFlags        uint8
	SamplingRate    uint32
	FirstSwitched   time.Time
	LastSwitched    time.Time
	Timestamp       time.Time
}

// FlowKey is the comparable 13-tuple key used by flowagg.Aggregator.
type FlowKey struct {
	TenantID   string
	SiteID     string
	ExporterIP string
	SrcIP      string
	DstIP      string
	SrcPort    uint16
	DstPort    uint16
	Protocol   uint8
	TOS        uint8
	InputIf    uint32
	OutputIf   uint32
	SrcAS      uint32
	DstAS      uint32
}

// RawFlowMode controls whether and how raw FlowRecords are forwarded alongside
// aggregated window summaries.
type RawFlowMode string

const (
	// RawModeNone disables raw record forwarding (default per D-55-09).
	RawModeNone RawFlowMode = "none"
	// RawModeSampled forwards 1 in RawSampleRate raw records.
	RawModeSampled RawFlowMode = "sampled"
	// RawModeAll forwards every raw record.
	RawModeAll RawFlowMode = "all"
	// RawModeOnOverflow forwards raw records that hit the __overflow__ bucket
	// up to MaxOverflowRawPerWindow per aggregation window.
	RawModeOnOverflow RawFlowMode = "on_overflow"
)

// AggregatedFlow represents a windowed aggregation of one or more FlowRecords.
type AggregatedFlow struct {
	Key          FlowKey
	Packets      uint64
	Bytes        uint64
	FlowCount    uint64
	TCPFlags     uint8
	SamplingRate uint32
	FirstSeen    time.Time
	LastSeen     time.Time
	Overflow     bool
	Late         bool
}
