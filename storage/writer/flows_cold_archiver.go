package writer

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/klauspost/compress/zstd"
)

const (
	// DefaultMaxFlowArchiveBufferBytes caps the in-memory uncompressed JSONL buffer per flush.
	DefaultMaxFlowArchiveBufferBytes = 16 * 1024 * 1024 // 16 MiB
	defaultColdArchiveBucket         = "zenvora-flows-cold"
)

// ObjectUploader abstracts S3-compatible object uploads (e.g., SeaweedFS Filer/S3).
type ObjectUploader interface {
	PutObject(ctx context.Context, bucket, key string, body []byte) error
}

// HTTPObjectUploader uploads objects via HTTP PUT to a SeaweedFS S3/Filer endpoint.
type HTTPObjectUploader struct {
	Endpoint string
	Client   *http.Client
}

// PutObject sends an HTTP PUT request to {Endpoint}/{bucket}/{key}.
func (u *HTTPObjectUploader) PutObject(ctx context.Context, bucket, key string, body []byte) error {
	endpoint := strings.TrimRight(u.Endpoint, "/")
	if endpoint == "" {
		return fmt.Errorf("seaweedfs endpoint is empty")
	}
	url := fmt.Sprintf("%s/%s/%s", endpoint, strings.Trim(bucket, "/"), strings.TrimLeft(key, "/"))
	req, err := http.NewRequestWithContext(ctx, http.MethodPut, url, bytes.NewReader(body))
	if err != nil {
		return fmt.Errorf("create put request: %w", err)
	}
	req.Header.Set("Content-Type", "application/zstd")
	client := u.Client
	if client == nil {
		client = &http.Client{Timeout: 30 * time.Second}
	}
	resp, err := client.Do(req)
	if err != nil {
		return fmt.Errorf("put object %s: %w", url, err)
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		msg, _ := io.ReadAll(io.LimitReader(resp.Body, 1024))
		return fmt.Errorf("put object %s: status %d: %s", url, resp.StatusCode, strings.TrimSpace(string(msg)))
	}
	return nil
}

// FlowsColdArchiver buffers FlowRecord rows by (tenant_id, dt=YYYY-MM-DD) and flushes
// zstd-compressed JSONL parts to SeaweedFS S3 with a bounded buffer size.
type FlowsColdArchiver struct {
	uploader       ObjectUploader
	bucket         string
	maxBufferBytes int

	mu          sync.Mutex
	buffers     map[archivePartitionKey]*bytes.Buffer
	bufferBytes int
	partSeq     uint64
}

type archivePartitionKey struct {
	tenantID string
	date     string
}

// NewFlowsColdArchiver creates a FlowsColdArchiver with bounded buffer size.
func NewFlowsColdArchiver(uploader ObjectUploader, bucket string, maxBufferBytes int) *FlowsColdArchiver {
	if bucket == "" {
		bucket = defaultColdArchiveBucket
	}
	if maxBufferBytes <= 0 {
		maxBufferBytes = DefaultMaxFlowArchiveBufferBytes
	}
	return &FlowsColdArchiver{
		uploader:       uploader,
		bucket:         bucket,
		maxBufferBytes: maxBufferBytes,
		buffers:        make(map[archivePartitionKey]*bytes.Buffer),
	}
}

// ArchiveFlows appends FlowRecord rows into tenant/date-partitioned buffers and flushes
// to SeaweedFS S3 when the bounded buffer limit is reached.
func (a *FlowsColdArchiver) ArchiveFlows(ctx context.Context, rows []FlowRecord) error {
	if len(rows) == 0 || a.uploader == nil {
		return nil
	}

	a.mu.Lock()
	for _, r := range rows {
		line, err := json.Marshal(r)
		if err != nil {
			a.mu.Unlock()
			return fmt.Errorf("marshal flow record: %w", err)
		}
		line = append(line, '\n')

		if a.bufferBytes+len(line) > a.maxBufferBytes && a.bufferBytes > 0 {
			if err := a.flushLocked(ctx); err != nil {
				a.mu.Unlock()
				return err
			}
		}

		tid := strings.TrimSpace(r.TenantID)
		if tid == "" {
			tid = "unknown"
		}
		ts := r.Timestamp.UTC()
		if ts.IsZero() {
			ts = time.Now().UTC()
		}
		pk := archivePartitionKey{
			tenantID: tid,
			date:     ts.Format("2006-01-02"),
		}
		buf, ok := a.buffers[pk]
		if !ok {
			buf = &bytes.Buffer{}
			a.buffers[pk] = buf
		}
		buf.Write(line)
		a.bufferBytes += len(line)
	}
	a.mu.Unlock()
	return nil
}

// Flush compresses and uploads all buffered partitions to SeaweedFS S3.
func (a *FlowsColdArchiver) Flush(ctx context.Context) error {
	if a.uploader == nil {
		return nil
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.flushLocked(ctx)
}

func (a *FlowsColdArchiver) flushLocked(ctx context.Context) error {
	if len(a.buffers) == 0 {
		return nil
	}
	enc, err := zstd.NewWriter(nil)
	if err != nil {
		return fmt.Errorf("create zstd encoder: %w", err)
	}
	defer enc.Close()

	for pk, buf := range a.buffers {
		if buf.Len() == 0 {
			continue
		}
		a.partSeq++
		compressed := enc.EncodeAll(buf.Bytes(), make([]byte, 0, buf.Len()/2+64))
		key := fmt.Sprintf("%s/dt=%s/part-%d-%d.jsonl.zst", pk.tenantID, pk.date, time.Now().UTC().UnixNano(), a.partSeq)
		if err := a.uploader.PutObject(ctx, a.bucket, key, compressed); err != nil {
			return err
		}
	}
	a.buffers = make(map[archivePartitionKey]*bytes.Buffer)
	a.bufferBytes = 0
	return nil
}
