package writer

import (
	"context"
	"fmt"
	"net/netip"
	"time"

	"github.com/ClickHouse/clickhouse-go/v2/lib/driver"
	"github.com/google/uuid"
)

// FlowRecord represents a normalized NetFlow/IPFIX/sFlow record persisted to ClickHouse flows_raw.
type FlowRecord struct {
	TenantID     string    `json:"tenant_id"`
	SiteID       string    `json:"site_id"`
	ExporterIP   string    `json:"exporter_ip"`
	Timestamp    time.Time `json:"timestamp"`
	SrcIP        string    `json:"src_ip"`
	DstIP        string    `json:"dst_ip"`
	SrcPort      uint16    `json:"src_port"`
	DstPort      uint16    `json:"dst_port"`
	Protocol     uint8     `json:"protocol"`
	Bytes        uint64    `json:"bytes"`
	Packets      uint64    `json:"packets"`
	FlowsCount   uint64    `json:"flows_count"`
	TCPFlags     uint16    `json:"tcp_flags"`
	InputSNMP    uint32    `json:"input_snmp"`
	OutputSNMP   uint32    `json:"output_snmp"`
	SrcASN       uint32    `json:"src_asn"`
	DstASN       uint32    `json:"dst_asn"`
	AppProtocol  string    `json:"app_protocol"`
	FlowSource   string    `json:"flow_source"`
	SamplingRate uint32    `json:"sampling_rate"`
}

// FlowBatchInserter abstracts ClickHouse batch insertion for flows_raw.
type FlowBatchInserter interface {
	InsertFlows(ctx context.Context, rows []FlowRecord) error
}

// ClickHouseFlowInserter writes FlowRecord batches to ClickHouse flows_raw.
type ClickHouseFlowInserter struct {
	conn driver.Conn
}

// NewClickHouseFlowInserter creates a ClickHouseFlowInserter backed by driver.Conn.
func NewClickHouseFlowInserter(conn driver.Conn) *ClickHouseFlowInserter {
	return &ClickHouseFlowInserter{conn: conn}
}

// InsertFlows batch-inserts FlowRecord rows into flows_raw.
func (c *ClickHouseFlowInserter) InsertFlows(ctx context.Context, rows []FlowRecord) error {
	if len(rows) == 0 {
		return nil
	}
	batch, err := c.conn.PrepareBatch(ctx, `INSERT INTO flows_raw (
		tenant_id, site_id, exporter_ip, timestamp, src_ip, dst_ip,
		src_port, dst_port, protocol, bytes, packets, flows_count,
		tcp_flags, input_snmp, output_snmp, src_asn, dst_asn,
		app_protocol, flow_source, sampling_rate
	)`)
	if err != nil {
		return fmt.Errorf("prepare flows_raw batch: %w", err)
	}
	for _, r := range rows {
		tid, err := uuid.Parse(r.TenantID)
		if err != nil {
			tid = uuid.Nil
		}
		expIP := parseIPOrZero(r.ExporterIP)
		srcIP := parseIPOrZero(r.SrcIP)
		dstIP := parseIPOrZero(r.DstIP)
		ts := r.Timestamp.UTC()
		if ts.IsZero() {
			ts = time.Now().UTC()
		}
		if err := batch.Append(
			tid,
			r.SiteID,
			expIP.AsSlice(),
			ts,
			srcIP.AsSlice(),
			dstIP.AsSlice(),
			r.SrcPort,
			r.DstPort,
			r.Protocol,
			r.Bytes,
			r.Packets,
			r.FlowsCount,
			r.TCPFlags,
			r.InputSNMP,
			r.OutputSNMP,
			r.SrcASN,
			r.DstASN,
			r.AppProtocol,
			r.FlowSource,
			r.SamplingRate,
		); err != nil {
			return fmt.Errorf("append flows_raw row: %w", err)
		}
	}
	if err := batch.Send(); err != nil {
		return fmt.Errorf("send flows_raw batch: %w", err)
	}
	return nil
}

func parseIPOrZero(s string) netip.Addr {
	addr, err := netip.ParseAddr(s)
	if err != nil {
		return netip.IPv6Unspecified()
	}
	return netip.AddrFrom16(addr.As16())
}

// FlowsWriter batches FlowRecord rows and writes them to ClickHouse flows_raw.
type FlowsWriter struct {
	inserter FlowBatchInserter
}

// NewFlowsWriter creates a FlowsWriter.
func NewFlowsWriter(inserter FlowBatchInserter) *FlowsWriter {
	return &FlowsWriter{inserter: inserter}
}

// WriteFlows validates and batch-inserts FlowRecord rows.
func (w *FlowsWriter) WriteFlows(ctx context.Context, rows []FlowRecord) error {
	if len(rows) == 0 {
		return nil
	}
	return w.inserter.InsertFlows(ctx, rows)
}
