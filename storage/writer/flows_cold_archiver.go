package writer

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"encoding/xml"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/klauspost/compress/zstd"
)

const (
	// DefaultMaxFlowArchiveBufferBytes caps the in-memory uncompressed JSONL buffer per flush.
	DefaultMaxFlowArchiveBufferBytes = 16 * 1024 * 1024 // 16 MiB
	// DefaultMaxColdObjectBytes caps HTTP response reads during cold-archive listing and restore (T-56-02).
	DefaultMaxColdObjectBytes = 64 * 1024 * 1024 // 64 MiB
	// defaultMaxDecompressedObjectBytes caps zstd-decompressed JSONL payloads to prevent zip-bomb OOM.
	defaultMaxDecompressedObjectBytes = 256 * 1024 * 1024 // 256 MiB
	defaultMaxListPages               = 1000
	defaultColdArchiveBucket          = "zenvora-flows-cold"
)

// ObjectUploader abstracts S3-compatible object uploads (e.g., SeaweedFS Filer/S3).
type ObjectUploader interface {
	PutObject(ctx context.Context, bucket, key string, body []byte) error
}

// ObjectReader abstracts non-paid Apache-2.0 S3-compatible listing and object reads (e.g., SeaweedFS -s3).
type ObjectReader interface {
	ListObjects(ctx context.Context, bucket, prefix string) ([]string, error)
	GetObject(ctx context.Context, bucket, key string) ([]byte, error)
}

type listBucketResultXML struct {
	IsTruncated           bool   `xml:"IsTruncated"`
	NextContinuationToken string `xml:"NextContinuationToken"`
	Contents              []struct {
		Key string `xml:"Key"`
	} `xml:"Contents"`
}

func validateS3PathComponent(label, val string, allowEmpty bool) error {
	if val == "" {
		if allowEmpty {
			return nil
		}
		return fmt.Errorf("%s is empty", label)
	}
	if strings.Contains(val, "\\") {
		return fmt.Errorf("%s contains invalid backslash", label)
	}
	for _, seg := range strings.Split(val, "/") {
		if seg == ".." {
			return fmt.Errorf("%s contains path traversal segment", label)
		}
	}
	return nil
}

func escapeS3KeyPath(key string) string {
	trimmed := strings.TrimLeft(key, "/")
	parts := strings.Split(trimmed, "/")
	for i, p := range parts {
		parts[i] = url.PathEscape(p)
	}
	return strings.Join(parts, "/")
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
	cleanBucket := strings.Trim(bucket, "/")
	if err := validateS3PathComponent("bucket", cleanBucket, false); err != nil {
		return err
	}
	cleanKey := strings.TrimLeft(key, "/")
	if err := validateS3PathComponent("key", cleanKey, false); err != nil {
		return err
	}
	reqURL := fmt.Sprintf("%s/%s/%s", endpoint, url.PathEscape(cleanBucket), escapeS3KeyPath(cleanKey))
	req, err := http.NewRequestWithContext(ctx, http.MethodPut, reqURL, bytes.NewReader(body))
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
		return fmt.Errorf("put object %s: %w", reqURL, err)
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		msg, _ := io.ReadAll(io.LimitReader(resp.Body, 1024))
		return fmt.Errorf("put object %s: status %d: %s", reqURL, resp.StatusCode, strings.TrimSpace(string(msg)))
	}
	return nil
}

func (u *HTTPObjectUploader) httpClient() *http.Client {
	if u.Client != nil {
		return u.Client
	}
	return &http.Client{Timeout: 30 * time.Second}
}

// ListObjects sends Apache-2.0 S3 ListObjectsV2 HTTP GET requests to
// {Endpoint}/{bucket}/?list-type=2&prefix={prefix} and parses <Contents><Key> XML entries.
func (u *HTTPObjectUploader) ListObjects(ctx context.Context, bucket, prefix string) ([]string, error) {
	endpoint := strings.TrimRight(u.Endpoint, "/")
	if endpoint == "" {
		return nil, fmt.Errorf("seaweedfs endpoint is empty")
	}
	cleanBucket := strings.Trim(bucket, "/")
	if err := validateS3PathComponent("bucket", cleanBucket, false); err != nil {
		return nil, err
	}
	if err := validateS3PathComponent("prefix", prefix, true); err != nil {
		return nil, err
	}

	client := u.httpClient()
	var keys []string
	token := ""
	for page := 0; page < defaultMaxListPages; page++ {
		q := url.Values{}
		q.Set("list-type", "2")
		if prefix != "" {
			q.Set("prefix", prefix)
		}
		if token != "" {
			q.Set("continuation-token", token)
		}
		reqURL := fmt.Sprintf("%s/%s/?%s", endpoint, url.PathEscape(cleanBucket), q.Encode())
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, reqURL, nil)
		if err != nil {
			return nil, fmt.Errorf("create list request: %w", err)
		}
		resp, err := client.Do(req)
		if err != nil {
			return nil, fmt.Errorf("list objects %s: %w", reqURL, err)
		}
		if resp.StatusCode < 200 || resp.StatusCode >= 300 {
			msg, _ := io.ReadAll(io.LimitReader(resp.Body, 1024))
			_ = resp.Body.Close()
			return nil, fmt.Errorf("list objects %s: status %d: %s", reqURL, resp.StatusCode, strings.TrimSpace(string(msg)))
		}
		body, err := io.ReadAll(io.LimitReader(resp.Body, DefaultMaxColdObjectBytes+1))
		_ = resp.Body.Close()
		if err != nil {
			return nil, fmt.Errorf("read list response %s: %w", reqURL, err)
		}
		if len(body) > DefaultMaxColdObjectBytes {
			return nil, fmt.Errorf("list response %s exceeded %d bytes limit", reqURL, DefaultMaxColdObjectBytes)
		}

		var parsed listBucketResultXML
		if err := xml.Unmarshal(body, &parsed); err != nil {
			return nil, fmt.Errorf("parse list objects xml: %w", err)
		}
		for _, item := range parsed.Contents {
			if item.Key != "" {
				keys = append(keys, item.Key)
			}
		}
		if !parsed.IsTruncated || parsed.NextContinuationToken == "" {
			return keys, nil
		}
		token = parsed.NextContinuationToken
	}
	return nil, fmt.Errorf("list objects exceeded max pagination limit (%d pages)", defaultMaxListPages)
}

// GetObject sends an HTTP GET request to {Endpoint}/{bucket}/{key} and returns bounded bytes
// capped at DefaultMaxColdObjectBytes (64 MiB).
func (u *HTTPObjectUploader) GetObject(ctx context.Context, bucket, key string) ([]byte, error) {
	endpoint := strings.TrimRight(u.Endpoint, "/")
	if endpoint == "" {
		return nil, fmt.Errorf("seaweedfs endpoint is empty")
	}
	cleanBucket := strings.Trim(bucket, "/")
	if err := validateS3PathComponent("bucket", cleanBucket, false); err != nil {
		return nil, err
	}
	cleanKey := strings.TrimLeft(key, "/")
	if err := validateS3PathComponent("key", cleanKey, false); err != nil {
		return nil, err
	}

	reqURL := fmt.Sprintf("%s/%s/%s", endpoint, url.PathEscape(cleanBucket), escapeS3KeyPath(cleanKey))
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, reqURL, nil)
	if err != nil {
		return nil, fmt.Errorf("create get request: %w", err)
	}
	resp, err := u.httpClient().Do(req)
	if err != nil {
		return nil, fmt.Errorf("get object %s: %w", reqURL, err)
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		msg, _ := io.ReadAll(io.LimitReader(resp.Body, 1024))
		return nil, fmt.Errorf("get object %s: status %d: %s", reqURL, resp.StatusCode, strings.TrimSpace(string(msg)))
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, DefaultMaxColdObjectBytes+1))
	if err != nil {
		return nil, fmt.Errorf("read object %s: %w", reqURL, err)
	}
	if len(body) > DefaultMaxColdObjectBytes {
		return nil, fmt.Errorf("object %s exceeded %d bytes limit", cleanKey, DefaultMaxColdObjectBytes)
	}
	return body, nil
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
	for i, r := range rows {
		if strings.TrimSpace(r.TenantID) == "" {
			return fmt.Errorf("flow record[%d] tenant_id is empty", i)
		}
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
			delete(a.buffers, pk)
			continue
		}
		a.partSeq++
		bufLen := buf.Len()
		compressed := enc.EncodeAll(buf.Bytes(), make([]byte, 0, bufLen/2+64))
		key := fmt.Sprintf("%s/dt=%s/part-%d-%d.jsonl.zst", pk.tenantID, pk.date, time.Now().UTC().UnixNano(), a.partSeq)
		if err := a.uploader.PutObject(ctx, a.bucket, key, compressed); err != nil {
			return err
		}
		delete(a.buffers, pk)
		a.bufferBytes -= bufLen
		if a.bufferBytes < 0 {
			a.bufferBytes = 0
		}
	}
	a.bufferBytes = 0
	return nil
}

// RestoreFlows lists <tenantID>/dt=YYYY-MM-DD/ parts across the inclusive [startDate, endDate]
// range, decompresses .jsonl.zst objects via zstd, filters strictly by r.TenantID == tenantID
// (T-56-01), and optionally re-inserts matching rows into target when target != nil.
func (a *FlowsColdArchiver) RestoreFlows(
	ctx context.Context,
	reader ObjectReader,
	tenantID string,
	startDate, endDate time.Time,
	target FlowBatchInserter,
) ([]FlowRecord, error) {
	if reader == nil {
		return nil, fmt.Errorf("object reader is nil")
	}
	tid := strings.TrimSpace(tenantID)
	if tid == "" {
		return nil, fmt.Errorf("tenant_id is empty")
	}
	if strings.Contains(tid, "/") || strings.Contains(tid, "\\") || strings.Contains(tid, "..") {
		return nil, fmt.Errorf("tenant_id contains invalid path characters")
	}

	startUTC := startDate.UTC()
	endUTC := endDate.UTC()
	startDay := time.Date(startUTC.Year(), startUTC.Month(), startUTC.Day(), 0, 0, 0, 0, time.UTC)
	endDay := time.Date(endUTC.Year(), endUTC.Month(), endUTC.Day(), 0, 0, 0, 0, time.UTC)
	if endDay.Before(startDay) {
		return nil, fmt.Errorf("endDate %s is before startDate %s", endDay.Format("2006-01-02"), startDay.Format("2006-01-02"))
	}

	var restored []FlowRecord
	for day := startDay; !day.After(endDay); day = day.AddDate(0, 0, 1) {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		prefix := fmt.Sprintf("%s/dt=%s/", tid, day.Format("2006-01-02"))
		keys, err := reader.ListObjects(ctx, a.bucket, prefix)
		if err != nil {
			return nil, fmt.Errorf("list archive prefix %s: %w", prefix, err)
		}
		for _, key := range keys {
			if !strings.HasPrefix(key, prefix) || !strings.HasSuffix(key, ".jsonl.zst") {
				continue
			}
			compressed, err := reader.GetObject(ctx, a.bucket, key)
			if err != nil {
				return nil, fmt.Errorf("get archive object %s: %w", key, err)
			}
			records, err := decodeCompressedFlowJSONL(compressed, tid)
			if err != nil {
				return nil, fmt.Errorf("decode archive object %s: %w", key, err)
			}
			restored = append(restored, records...)
		}
	}

	if target != nil && len(restored) > 0 {
		if err := target.InsertFlows(ctx, restored); err != nil {
			return nil, fmt.Errorf("insert restored flows: %w", err)
		}
	}
	return restored, nil
}

func decodeCompressedFlowJSONL(compressed []byte, tenantID string) ([]FlowRecord, error) {
	dec, err := zstd.NewReader(bytes.NewReader(compressed))
	if err != nil {
		return nil, fmt.Errorf("create zstd decoder: %w", err)
	}
	defer dec.Close()

	limited := io.LimitReader(dec, defaultMaxDecompressedObjectBytes+1)
	raw, err := io.ReadAll(limited)
	if err != nil {
		return nil, fmt.Errorf("decompress zstd stream: %w", err)
	}
	if len(raw) > defaultMaxDecompressedObjectBytes {
		return nil, fmt.Errorf("decompressed object exceeded %d bytes limit", defaultMaxDecompressedObjectBytes)
	}

	scanner := bufio.NewScanner(bytes.NewReader(raw))
	scanner.Buffer(make([]byte, 64*1024), 4*1024*1024)
	var records []FlowRecord
	for scanner.Scan() {
		line := bytes.TrimSpace(scanner.Bytes())
		if len(line) == 0 {
			continue
		}
		var r FlowRecord
		if err := json.Unmarshal(line, &r); err != nil {
			return nil, fmt.Errorf("unmarshal flow record: %w", err)
		}
		// Defense-in-depth tenant isolation (T-56-01): drop any record not matching tenantID.
		if r.TenantID != tenantID {
			continue
		}
		records = append(records, r)
	}
	if err := scanner.Err(); err != nil {
		return nil, fmt.Errorf("scan jsonl lines: %w", err)
	}
	return records, nil
}
