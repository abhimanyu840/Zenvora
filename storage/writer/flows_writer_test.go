package writer

import (
	"context"
	"strings"
	"testing"
	"time"
)

type mockFlowInserter struct {
	batches [][]FlowRecord
}

func (m *mockFlowInserter) InsertFlows(_ context.Context, rows []FlowRecord) error {
	cp := make([]FlowRecord, len(rows))
	copy(cp, rows)
	m.batches = append(m.batches, cp)
	return nil
}

type mockObjectUploader struct {
	puts []struct {
		bucket string
		key    string
		body   []byte
	}
}

func (m *mockObjectUploader) PutObject(_ context.Context, bucket, key string, body []byte) error {
	m.puts = append(m.puts, struct {
		bucket string
		key    string
		body   []byte
	}{bucket: bucket, key: key, body: body})
	return nil
}

func TestFlowsWriter_WriteFlows(t *testing.T) {
	ins := &mockFlowInserter{}
	fw := NewFlowsWriter(ins)

	ts := time.Date(2026, 12, 15, 10, 0, 0, 0, time.UTC)
	err := fw.WriteFlows(context.Background(), []FlowRecord{
		{
			TenantID:   "11111111-1111-1111-1111-111111111111",
			SiteID:     "dc-1",
			ExporterIP: "10.0.0.1",
			Timestamp:  ts,
			SrcIP:      "192.168.1.10",
			DstIP:      "10.10.0.5",
			SrcPort:    54321,
			DstPort:    443,
			Protocol:   6,
			Bytes:      1500,
			Packets:    10,
			FlowsCount: 1,
			FlowSource: "netflow_v9",
		},
	})
	if err != nil {
		t.Fatalf("WriteFlows failed: %v", err)
	}
	if len(ins.batches) != 1 || len(ins.batches[0]) != 1 {
		t.Fatalf("expected 1 batch of 1 row, got %+v", ins.batches)
	}
}

func TestFlowsColdArchiver_BoundedFlush(t *testing.T) {
	up := &mockObjectUploader{}
	// Small buffer limit to trigger automatic flush on second record.
	archiver := NewFlowsColdArchiver(up, "zenvora-flows-cold", 100)

	ts := time.Date(2026, 12, 15, 12, 0, 0, 0, time.UTC)
	rec := FlowRecord{
		TenantID:   "tenant-a",
		SiteID:     "dc-1",
		ExporterIP: "10.0.0.1",
		Timestamp:  ts,
		SrcIP:      "10.0.0.2",
		DstIP:      "10.0.0.3",
		Bytes:      512,
		Packets:    4,
		FlowsCount: 1,
	}

	if err := archiver.ArchiveFlows(context.Background(), []FlowRecord{rec, rec}); err != nil {
		t.Fatalf("ArchiveFlows failed: %v", err)
	}
	if len(up.puts) == 0 {
		t.Fatalf("expected bounded buffer to trigger at least one S3 put")
	}
	if err := archiver.Flush(context.Background()); err != nil {
		t.Fatalf("Flush failed: %v", err)
	}
	for _, p := range up.puts {
		if p.bucket != "zenvora-flows-cold" {
			t.Errorf("unexpected bucket %q", p.bucket)
		}
		if !strings.HasPrefix(p.key, "tenant-a/dt=2026-12-15/part-") || !strings.HasSuffix(p.key, ".jsonl.zst") {
			t.Errorf("unexpected S3 key %q", p.key)
		}
		if len(p.body) == 0 {
			t.Errorf("expected non-empty zstd body")
		}
	}
}
