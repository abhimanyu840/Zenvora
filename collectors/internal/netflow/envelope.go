package netflow

import (
	"fmt"
	"strconv"
	"strings"
	"time"

	ingestv1 "github.com/abhimanyu840/Zenvora/proto/gen/go/zenvora/ingest/v1"
	"google.golang.org/protobuf/encoding/protowire"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/timestamppb"
)

// DefaultFlowChunkBytes is the default maximum serialized protobuf size for an
// encoded NetFlow EventBatch envelope (half of sitebuf's 4 MiB MaxItemBytes).
const DefaultFlowChunkBytes = int((4 << 20) / 2)

// FlowBatchToEnvelope encodes aggregated flows into ingestv1.Envelope.Events (EventBatch)
// protobufs chunked to <= maxChunkBytes (defaults to DefaultFlowChunkBytes = 2 MiB).
func FlowBatchToEnvelope(tenantID, siteID string, flows []AggregatedFlow, maxChunkBytes int) ([]*ingestv1.Envelope, error) {
	if len(flows) == 0 {
		return nil, nil
	}
	if maxChunkBytes <= 0 {
		maxChunkBytes = DefaultFlowChunkBytes
	}
	hostID := strings.TrimSpace(siteID)
	if hostID == "" {
		hostID = "site-collector"
	}

	now := time.Now().UTC()
	newEnv := func() *ingestv1.Envelope {
		ts := timestamppb.New(now)
		return &ingestv1.Envelope{
			TenantId:         tenantID,
			HostId:           hostID,
			SchemaVersion:    1,
			SentAt:           ts,
			SourceId:         hostID,
			CollectionMethod: "netflow",
			ObservedAt:       ts,
			CollectedAt:      ts,
			Payload: &ingestv1.Envelope_Events{
				Events: &ingestv1.EventBatch{
					Events: make([]*ingestv1.EventRecord, 0, 16),
				},
			},
		}
	}

	var out []*ingestv1.Envelope
	cur := newEnv()
	// Track envelope size incrementally (O(N)) rather than calling proto.Size(cur)
	// on every record (O(N^2)). Reserve 16 bytes for EventBatch/Envelope varint growth.
	const varintMargin = 16
	curSize := proto.Size(cur) + varintMargin

	for i, f := range flows {
		ts := f.LastSeen
		if ts.IsZero() {
			ts = now
		}
		source := f.Key.ExporterIP
		if source == "" {
			source = hostID
		}
		rec := &ingestv1.EventRecord{
			EventId:   fmt.Sprintf("flow-%d-%d", ts.UnixNano(), i),
			Timestamp: timestamppb.New(ts),
			Source:    source,
			EventType: "netflow_aggregate",
			Severity:  "info",
			Summary:   fmt.Sprintf("netflow %s:%d -> %s:%d proto=%d bytes=%d pkts=%d", f.Key.SrcIP, f.Key.SrcPort, f.Key.DstIP, f.Key.DstPort, f.Key.Protocol, f.Bytes, f.Packets),
			Attributes: map[string]string{
				"site_id":       siteID,
				"exporter_ip":   f.Key.ExporterIP,
				"src_ip":        f.Key.SrcIP,
				"dst_ip":        f.Key.DstIP,
				"src_port":      strconv.Itoa(int(f.Key.SrcPort)),
				"dst_port":      strconv.Itoa(int(f.Key.DstPort)),
				"protocol":      strconv.Itoa(int(f.Key.Protocol)),
				"packets":       strconv.FormatUint(f.Packets, 10),
				"bytes":         strconv.FormatUint(f.Bytes, 10),
				"flow_count":    strconv.FormatUint(f.FlowCount, 10),
				"tcp_flags":     strconv.Itoa(int(f.TCPFlags)),
				"sampling_rate": strconv.FormatUint(uint64(f.SamplingRate), 10),
				"overflow":      strconv.FormatBool(f.Overflow),
				"late":          strconv.FormatBool(f.Late),
			},
		}

		recSize := proto.Size(rec)
		elemCost := 1 + protowire.SizeVarint(uint64(recSize)) + recSize
		batch := cur.GetEvents()
		batch.Events = append(batch.Events, rec)
		curSize += elemCost

		if curSize > maxChunkBytes {
			// Verify exact serialized size only near the chunk boundary.
			exact := proto.Size(cur)
			if exact <= maxChunkBytes {
				curSize = exact + varintMargin
				continue
			}
			if len(batch.Events) == 1 {
				return nil, fmt.Errorf("single flow record exceeds max chunk size %d bytes", maxChunkBytes)
			}
			// Pop the record that overflowed and flush current chunk.
			batch.Events = batch.Events[:len(batch.Events)-1]
			out = append(out, cur)
			cur = newEnv()
			curSize = proto.Size(cur) + varintMargin
			cur.GetEvents().Events = append(cur.GetEvents().Events, rec)
			curSize += elemCost
			if curSize > maxChunkBytes && proto.Size(cur) > maxChunkBytes {
				return nil, fmt.Errorf("single flow record exceeds max chunk size %d bytes", maxChunkBytes)
			}
		}
	}

	if len(cur.GetEvents().Events) > 0 {
		out = append(out, cur)
	}
	return out, nil
}
