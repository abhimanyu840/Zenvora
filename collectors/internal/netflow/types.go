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

// AggregatedFlow represents a windowed aggregation of one or more FlowRecords.
type AggregatedFlow struct {
	Key       FlowKey
	Packets   uint64
	Bytes     uint64
	FlowCount uint64
	TCPFlags  uint8
	FirstSeen time.Time
	LastSeen  time.Time
	Overflow  bool
}
