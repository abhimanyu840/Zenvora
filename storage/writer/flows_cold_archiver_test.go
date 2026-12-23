package writer

import (
	"bytes"
	"context"
	"encoding/json"
	"encoding/xml"
	"errors"
	"net/http"
	"net/http/httptest"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/klauspost/compress/zstd"
)

type fakeS3Server struct {
	mu      sync.Mutex
	objects map[string][]byte // bucket/key -> bytes
	server  *httptest.Server
}

func newFakeS3Server(t *testing.T) *fakeS3Server {
	t.Helper()
	f := &fakeS3Server{
		objects: make(map[string][]byte),
	}
	f.server = httptest.NewServer(http.HandlerFunc(f.handle))
	t.Cleanup(f.server.Close)
	return f
}

func (f *fakeS3Server) handle(w http.ResponseWriter, r *http.Request) {
	path := strings.TrimLeft(r.URL.Path, "/")
	parts := strings.SplitN(path, "/", 2)
	if len(parts) == 0 || parts[0] == "" {
		http.Error(w, "missing bucket", http.StatusBadRequest)
		return
	}
	bucket := parts[0]
	key := ""
	if len(parts) == 2 {
		key = parts[1]
	}

	switch r.Method {
	case http.MethodPut:
		var buf bytes.Buffer
		_, _ = buf.ReadFrom(r.Body)
		f.mu.Lock()
		f.objects[bucket+"/"+key] = buf.Bytes()
		f.mu.Unlock()
		w.WriteHeader(http.StatusOK)

	case http.MethodGet:
		if r.URL.Query().Get("list-type") == "2" {
			prefix := r.URL.Query().Get("prefix")
			f.mu.Lock()
			var matched []string
			fullPrefix := bucket + "/" + prefix
			for k := range f.objects {
				if strings.HasPrefix(k, fullPrefix) {
					matched = append(matched, strings.TrimPrefix(k, bucket+"/"))
				}
			}
			f.mu.Unlock()
			sort.Strings(matched)

			var res listBucketResultXML
			for _, k := range matched {
				res.Contents = append(res.Contents, struct {
					Key string `xml:"Key"`
				}{Key: k})
			}
			w.Header().Set("Content-Type", "application/xml")
			_ = xml.NewEncoder(w).Encode(res)
			return
		}

		f.mu.Lock()
		data, ok := f.objects[bucket+"/"+key]
		f.mu.Unlock()
		if !ok {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/zstd")
		_, _ = w.Write(data)

	default:
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
	}
}

type recordingFlowInserter struct {
	mu   sync.Mutex
	rows []FlowRecord
}

func (r *recordingFlowInserter) InsertFlows(_ context.Context, rows []FlowRecord) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.rows = append(r.rows, rows...)
	return nil
}

func TestFlowsColdArchiverRoundTripAndTenantIsolation(t *testing.T) {
	ctx := context.Background()
	s3 := newFakeS3Server(t)

	uploader := &HTTPObjectUploader{Endpoint: s3.server.URL}
	archiver := NewFlowsColdArchiver(uploader, "zenvora-flows-cold", 1024*1024)

	const (
		tenantA = "00000000-0000-0000-0000-00000000000a"
		tenantB = "00000000-0000-0000-0000-00000000000b"
	)
	day1 := time.Date(2026, 12, 20, 10, 0, 0, 0, time.UTC)
	day2 := time.Date(2026, 12, 21, 14, 30, 0, 0, time.UTC)

	input := []FlowRecord{
		{TenantID: tenantA, SiteID: "dc-1", ExporterIP: "10.0.0.1", Timestamp: day1, SrcIP: "10.1.0.1", DstIP: "10.2.0.1", Bytes: 1000, Packets: 10, FlowsCount: 1},
		{TenantID: tenantA, SiteID: "dc-1", ExporterIP: "10.0.0.1", Timestamp: day2, SrcIP: "10.1.0.2", DstIP: "10.2.0.2", Bytes: 2000, Packets: 20, FlowsCount: 2},
		{TenantID: tenantB, SiteID: "dc-2", ExporterIP: "10.0.0.2", Timestamp: day1, SrcIP: "10.3.0.1", DstIP: "10.4.0.1", Bytes: 9999, Packets: 99, FlowsCount: 9},
	}

	if err := archiver.ArchiveFlows(ctx, input); err != nil {
		t.Fatalf("ArchiveFlows failed: %v", err)
	}
	if err := archiver.Flush(ctx); err != nil {
		t.Fatalf("Flush failed: %v", err)
	}

	// Inject a poisoned record belonging to tenantB inside tenantA's prefix to verify
	// defense-in-depth filtering on r.TenantID == tenantID (T-56-01).
	enc, err := zstd.NewWriter(nil)
	if err != nil {
		t.Fatalf("zstd.NewWriter: %v", err)
	}
	poisonA, _ := json.Marshal(FlowRecord{TenantID: tenantA, SiteID: "dc-1", Timestamp: day1, Bytes: 333, Packets: 3})
	poisonB, _ := json.Marshal(FlowRecord{TenantID: tenantB, SiteID: "dc-2", Timestamp: day1, Bytes: 777, Packets: 7})
	poisonCompressed := enc.EncodeAll(append(append(poisonA, '\n'), append(poisonB, '\n')...), nil)
	_ = enc.Close()
	if err := uploader.PutObject(ctx, "zenvora-flows-cold", tenantA+"/dt=2026-12-20/part-poison.jsonl.zst", poisonCompressed); err != nil {
		t.Fatalf("PutObject poison failed: %v", err)
	}

	// Verify ListObjects and GetObject directly.
	keys, err := uploader.ListObjects(ctx, "zenvora-flows-cold", tenantA+"/dt=2026-12-20/")
	if err != nil {
		t.Fatalf("ListObjects failed: %v", err)
	}
	if len(keys) != 2 {
		t.Fatalf("expected 2 keys under tenantA day1, got %v", keys)
	}
	rawObj, err := uploader.GetObject(ctx, "zenvora-flows-cold", keys[0])
	if err != nil || len(rawObj) == 0 {
		t.Fatalf("GetObject failed: len=%d err=%v", len(rawObj), err)
	}

	// Verify RestoreFlows returns only tenantA records across [day1, day2] and inserts into target.
	sink := &recordingFlowInserter{}
	restored, err := archiver.RestoreFlows(ctx, uploader, tenantA, day1, day2, sink)
	if err != nil {
		t.Fatalf("RestoreFlows failed: %v", err)
	}
	if len(restored) != 3 {
		t.Fatalf("expected 3 tenantA records (2 legitimate + 1 matching in poisoned file), got %d: %+v", len(restored), restored)
	}
	var totalBytes uint64
	for _, r := range restored {
		if r.TenantID != tenantA {
			t.Fatalf("cross-tenant leak detected: got tenant %q", r.TenantID)
		}
		totalBytes += r.Bytes
	}
	if totalBytes != 3333 {
		t.Fatalf("expected totalBytes=3333, got %d", totalBytes)
	}
	if len(sink.rows) != 3 {
		t.Fatalf("expected 3 inserted rows, got %d", len(sink.rows))
	}
}

func TestFlowsColdArchiverValidationErrors(t *testing.T) {
	ctx := context.Background()
	s3 := newFakeS3Server(t)
	uploader := &HTTPObjectUploader{Endpoint: s3.server.URL}
	archiver := NewFlowsColdArchiver(uploader, "zenvora-flows-cold", 1024)
	day := time.Date(2026, 12, 20, 0, 0, 0, 0, time.UTC)

	if _, err := uploader.ListObjects(ctx, "zenvora-flows-cold", "../other-tenant/"); err == nil {
		t.Fatal("expected traversal rejection in ListObjects")
	}
	if _, err := uploader.GetObject(ctx, "zenvora-flows-cold", "a/../secret"); err == nil {
		t.Fatal("expected traversal rejection in GetObject")
	}
	if _, err := archiver.RestoreFlows(ctx, uploader, "", day, day, nil); err == nil {
		t.Fatal("expected empty tenant_id rejection")
	}
	if _, err := archiver.RestoreFlows(ctx, uploader, "tenant/evil", day, day, nil); err == nil {
		t.Fatal("expected slash tenant_id rejection")
	}
	if _, err := archiver.RestoreFlows(ctx, uploader, "tenant..evil", day, day, nil); err == nil {
		t.Fatal("expected .. tenant_id rejection")
	}
	if _, err := archiver.RestoreFlows(ctx, uploader, "tenant-a", day.AddDate(0, 0, 1), day, nil); err == nil {
		t.Fatal("expected invalid date range rejection")
	}
	if err := archiver.ArchiveFlows(ctx, []FlowRecord{{TenantID: "   ", Timestamp: day}}); err == nil {
		t.Fatal("expected empty tenant_id rejection in ArchiveFlows")
	}
}

func TestHTTPObjectUploaderPutObjectEscapesKeyPath(t *testing.T) {
	var gotEscapedPath string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotEscapedPath = r.URL.EscapedPath()
		w.WriteHeader(http.StatusOK)
	}))
	defer srv.Close()

	uploader := &HTTPObjectUploader{Endpoint: srv.URL}
	err := uploader.PutObject(context.Background(), "zenvora-flows-cold", "tenant a/dt=2026-12-20/part #1.jsonl.zst", []byte("data"))
	if err != nil {
		t.Fatalf("PutObject failed: %v", err)
	}
	want := "/zenvora-flows-cold/tenant%20a/dt=2026-12-20/part%20%231.jsonl.zst"
	if gotEscapedPath != want {
		t.Fatalf("escaped path mismatch: got %q, want %q", gotEscapedPath, want)
	}
}

type failingOnNthUploader struct {
	mu      sync.Mutex
	failAt  int
	calls   int
	keys    []string
	errFail error
}

func (f *failingOnNthUploader) PutObject(_ context.Context, _, key string, _ []byte) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls++
	if f.calls == f.failAt {
		return f.errFail
	}
	f.keys = append(f.keys, key)
	return nil
}

func TestFlowsColdArchiverPartialFlushDeletesSucceededPartitions(t *testing.T) {
	ctx := context.Background()
	uploader := &failingOnNthUploader{
		failAt:  2,
		errFail: errors.New("injected put failure"),
	}
	archiver := NewFlowsColdArchiver(uploader, "zenvora-flows-cold", 1024*1024)

	day1 := time.Date(2026, 12, 20, 10, 0, 0, 0, time.UTC)
	day2 := time.Date(2026, 12, 21, 10, 0, 0, 0, time.UTC)
	err := archiver.ArchiveFlows(ctx, []FlowRecord{
		{TenantID: "tenant-a", Timestamp: day1, Bytes: 100, Packets: 1},
		{TenantID: "tenant-b", Timestamp: day2, Bytes: 200, Packets: 2},
	})
	if err != nil {
		t.Fatalf("ArchiveFlows failed: %v", err)
	}

	if err := archiver.Flush(ctx); err == nil {
		t.Fatal("expected first Flush to fail on second partition")
	}
	if len(uploader.keys) != 1 {
		t.Fatalf("expected 1 uploaded key after partial failure, got %d (%v)", len(uploader.keys), uploader.keys)
	}
	firstKey := uploader.keys[0]

	// Retry Flush: only the failed partition should remain and be uploaded.
	if err := archiver.Flush(ctx); err != nil {
		t.Fatalf("second Flush failed: %v", err)
	}
	if len(uploader.keys) != 2 {
		t.Fatalf("expected 2 total uploaded keys after retry, got %d (%v)", len(uploader.keys), uploader.keys)
	}
	if uploader.keys[0] != firstKey {
		t.Fatalf("unexpected first key mutation")
	}
	firstPrefix := strings.SplitN(firstKey, "/", 2)[0]
	secondPrefix := strings.SplitN(uploader.keys[1], "/", 2)[0]
	if firstPrefix == secondPrefix {
		t.Fatalf("first partition was re-uploaded after succeeding: %v", uploader.keys)
	}
}
