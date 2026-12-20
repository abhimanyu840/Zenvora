package storageengine

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/abhimanyu840/Zenvora/collectors/internal/restapi"
	"github.com/abhimanyu840/Zenvora/collectors/internal/storageprofile"
)

type staticCreds struct {
	data map[string]string
}

func (s staticCreds) GetSecret(_ context.Context, _, _ string) (map[string]string, error) {
	return s.data, nil
}

func defaultBudgets() storageprofile.Budgets {
	return storageprofile.Budgets{
		MaxCalls:   50,
		MaxSeconds: 30,
		MaxFanout:  16,
		MaxPages:   10,
		MaxBytes:   1 << 20,
	}
}

func TestFullPipeline_RequestForeachJoinDeriveEmit(t *testing.T) {
	mux := http.NewServeMux()
	mux.HandleFunc("/api/version", func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]any{"version": "2.4.1"})
	})
	mux.HandleFunc("/api/volumes", func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]any{
			"items": []map[string]any{
				{"id": "vol-1", "name": "db-data"},
				{"id": "vol-2", "name": "logs"},
			},
		})
	})
	mux.HandleFunc("/api/volumes/vol-1/paths", func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]any{
			"id": "vol-1",
			"paths": []map[string]any{
				{"port": "CL1-A", "status": "active"},
				{"port": "CL2-A", "status": "degraded"},
			},
		})
	})
	mux.HandleFunc("/api/volumes/vol-2/paths", func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]any{
			"id": "vol-2",
			"paths": []map[string]any{
				{"port": "CL1-B", "status": "active"},
				{"port": "CL2-B", "status": "online"},
			},
		})
	})

	srv := httptest.NewServer(mux)
	defer srv.Close()

	pack := &storageprofile.ProfilePack{
		APIVersion:  storageprofile.APIVersion,
		ID:          "sim-full",
		Vendor:      "sim",
		Product:     "array",
		SourceLevel: "array",
		Status:      "experimental",
		Auth: storageprofile.AuthSpec{
			Type: "none",
			VersionProbe: &storageprofile.VersionProbeSpec{
				Method:      "GET",
				Path:        "/api/version",
				VersionPath: "version",
			},
		},
		Allowlist: []storageprofile.AllowlistEntry{
			{Method: "GET", Path: "/api/version", Reads: true},
			{Method: "GET", Path: "/api/volumes", Reads: true},
			{Method: "GET", Path: "/api/volumes/{id}/paths", Reads: true},
		},
		Budgets: defaultBudgets(),
		Pipeline: []storageprofile.PipelineStep{
			{
				ID:      "vols",
				Type:    "request",
				Request: &storageprofile.HTTPRequest{Method: "GET", Path: "/api/volumes"},
			},
			{
				ID:        "vol_paths",
				Type:      "foreach",
				From:      "vols",
				ItemsPath: "items",
				Request:   &storageprofile.HTTPRequest{Method: "GET", Path: "/api/volumes/{item.id}/paths"},
			},
			{
				ID:   "joined",
				Type: "join",
				Join: []string{"vols", "vol_paths"},
				On:   []string{"id"},
			},
			{
				ID:   "derived",
				Type: "derive",
				From: "joined",
			},
			{
				ID:   "emit_vols",
				Type: "emit",
				From: "derived",
				Emit: &storageprofile.EmitSpec{Kind: "volume"},
			},
		},
	}

	eng := NewEngine(nil)
	res, err := eng.PollNow(context.Background(), PollRequest{
		TenantID:             "t1",
		SiteID:               "s1",
		TargetID:             "arr-1",
		BaseURL:              srv.URL,
		Pack:                 pack,
		AllowHTTP:            true,
		AllowLoopbackForTest: true,
	})
	if err != nil {
		t.Fatalf("PollNow failed: %v", err)
	}
	if res.APIVersion != "2.4.1" {
		t.Fatalf("expected APIVersion 2.4.1, got %q", res.APIVersion)
	}
	if res.Calls != 4 {
		t.Fatalf("expected 4 calls (version + vols + 2 foreach), got %d", res.Calls)
	}
	if res.Bytes <= 0 {
		t.Fatalf("expected positive Bytes, got %d", res.Bytes)
	}
	if len(res.Emitted) != 2 {
		t.Fatalf("expected 2 emitted records, got %d", len(res.Emitted))
	}
	for _, rec := range res.Emitted {
		if rec.Kind != "volume" {
			t.Fatalf("expected kind volume, got %q", rec.Kind)
		}
		m, ok := rec.Data.(map[string]any)
		if !ok {
			t.Fatalf("expected map record, got %T", rec.Data)
		}
		if m["configured_paths"] != 2 {
			t.Fatalf("expected configured_paths=2, got %v", m["configured_paths"])
		}
		if m["id"] == "vol-1" && m["active_paths"] != 1 {
			t.Fatalf("expected vol-1 active_paths=1, got %v", m["active_paths"])
		}
		if m["id"] == "vol-2" && m["active_paths"] != 2 {
			t.Fatalf("expected vol-2 active_paths=2, got %v", m["active_paths"])
		}
	}
}

func TestUnlistedOperationBlockedZeroServerHits(t *testing.T) {
	var hits atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		w.WriteHeader(http.StatusOK)
	}))
	defer srv.Close()

	pack := &storageprofile.ProfilePack{
		APIVersion:  storageprofile.APIVersion,
		ID:          "sim-allowlist",
		Vendor:      "sim",
		Product:     "array",
		SourceLevel: "array",
		Status:      "experimental",
		Auth:        storageprofile.AuthSpec{Type: "none"},
		Allowlist: []storageprofile.AllowlistEntry{
			{Method: "GET", Path: "/api/allowed", Reads: true},
		},
		Budgets: defaultBudgets(),
		Pipeline: []storageprofile.PipelineStep{
			{
				ID:      "ok",
				Type:    "request",
				Request: &storageprofile.HTTPRequest{Method: "GET", Path: "/api/allowed"},
			},
		},
	}

	eng := NewEngine(nil)
	exec := &pollExecutor{
		engine: eng,
		pack:   pack,
		target: restapiTargetForTest(srv.URL),
		client: srv.Client(),
		budget: newBudgetTracker(pack.Budgets, PollRequest{}, time.Now()),
	}

	_, _, err := exec.doHTTP(context.Background(), &storageprofile.HTTPRequest{
		Method: "DELETE",
		Path:   "/api/volumes/123",
	}, nil)
	if !errors.Is(err, ErrOperationNotAllowed) {
		t.Fatalf("expected ErrOperationNotAllowed, got %v", err)
	}
	if hits.Load() != 0 {
		t.Fatalf("expected 0 server hits, got %d", hits.Load())
	}

	_, _, err = exec.doHTTP(context.Background(), &storageprofile.HTTPRequest{
		Method: "GET",
		Path:   "/api/unlisted",
	}, nil)
	if !errors.Is(err, ErrOperationNotAllowed) {
		t.Fatalf("expected ErrOperationNotAllowed for unlisted GET, got %v", err)
	}
	if hits.Load() != 0 {
		t.Fatalf("expected 0 server hits, got %d", hits.Load())
	}
}

func TestBudgetEnforcement_MaxCalls(t *testing.T) {
	var hits atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		_ = json.NewEncoder(w).Encode(map[string]any{"items": []string{"a", "b", "c", "d"}})
	}))
	defer srv.Close()

	budgets := defaultBudgets()
	budgets.MaxCalls = 2

	pack := &storageprofile.ProfilePack{
		APIVersion:  storageprofile.APIVersion,
		ID:          "sim-max-calls",
		Vendor:      "sim",
		Product:     "array",
		SourceLevel: "array",
		Status:      "experimental",
		Auth:        storageprofile.AuthSpec{Type: "none"},
		Allowlist: []storageprofile.AllowlistEntry{
			{Method: "GET", Path: "/api/a", Reads: true},
			{Method: "GET", Path: "/api/b", Reads: true},
			{Method: "GET", Path: "/api/c", Reads: true},
		},
		Budgets: budgets,
		Pipeline: []storageprofile.PipelineStep{
			{ID: "s1", Type: "request", Request: &storageprofile.HTTPRequest{Method: "GET", Path: "/api/a"}},
			{ID: "s2", Type: "request", Request: &storageprofile.HTTPRequest{Method: "GET", Path: "/api/b"}},
			{ID: "s3", Type: "request", Request: &storageprofile.HTTPRequest{Method: "GET", Path: "/api/c"}},
		},
	}

	eng := NewEngine(nil)
	res, err := eng.Run(context.Background(), PollRequest{
		TenantID:             "t1",
		TargetID:             "arr-1",
		BaseURL:              srv.URL,
		Pack:                 pack,
		AllowHTTP:            true,
		AllowLoopbackForTest: true,
	})
	if !errors.Is(err, ErrBudgetExceeded) {
		t.Fatalf("expected ErrBudgetExceeded, got %v", err)
	}
	if res.Calls != 2 || hits.Load() != 2 {
		t.Fatalf("expected exactly 2 calls/hits, got calls=%d hits=%d", res.Calls, hits.Load())
	}
}

func TestBudgetEnforcement_MaxPages(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		page := r.URL.Query().Get("page")
		if page == "" {
			page = "1"
		}
		next := ""
		if page == "1" {
			next = "/redfish/v1/Storage/Volumes?page=2"
		} else if page == "2" {
			next = "/redfish/v1/Storage/Volumes?page=3"
		}
		body := map[string]any{
			"Members": []map[string]any{{"id": "v-" + page}},
		}
		if next != "" {
			body["Members@odata.nextLink"] = next
		}
		_ = json.NewEncoder(w).Encode(body)
	}))
	defer srv.Close()

	budgets := defaultBudgets()
	budgets.MaxPages = 2

	pack := &storageprofile.ProfilePack{
		APIVersion:  storageprofile.APIVersion,
		ID:          "sim-max-pages",
		Vendor:      "redfish",
		Product:     "swordfish",
		SourceLevel: "array",
		Status:      "experimental",
		Auth:        storageprofile.AuthSpec{Type: "none"},
		Allowlist: []storageprofile.AllowlistEntry{
			{Method: "GET", Path: "/redfish/v1/Storage/Volumes", Reads: true},
		},
		Budgets: budgets,
		Pipeline: []storageprofile.PipelineStep{
			{
				ID:   "vols",
				Type: "paginate",
				Paginate: &storageprofile.PaginationSpec{
					Type:     "next_link",
					NextPath: "Members@odata.nextLink",
				},
				Request: &storageprofile.HTTPRequest{Method: "GET", Path: "/redfish/v1/Storage/Volumes"},
			},
		},
	}

	eng := NewEngine(nil)
	res, err := eng.Run(context.Background(), PollRequest{
		TenantID:             "t1",
		TargetID:             "arr-1",
		BaseURL:              srv.URL,
		Pack:                 pack,
		AllowHTTP:            true,
		AllowLoopbackForTest: true,
	})
	if !errors.Is(err, ErrBudgetExceeded) {
		t.Fatalf("expected ErrBudgetExceeded, got %v", err)
	}
	if res.Pages != 2 {
		t.Fatalf("expected 2 pages fetched before halt, got %d", res.Pages)
	}
}

func TestRedfishPagination_ThreePages(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		page := r.URL.Query().Get("page")
		if page == "" {
			page = "1"
		}
		body := map[string]any{
			"Members": []map[string]any{
				{"id": fmt.Sprintf("vol-%s", page)},
			},
		}
		switch page {
		case "1":
			body["Members@odata.nextLink"] = "/redfish/v1/Storage/Volumes?page=2"
		case "2":
			body["Members@odata.nextLink"] = "/redfish/v1/Storage/Volumes?page=3"
		}
		_ = json.NewEncoder(w).Encode(body)
	}))
	defer srv.Close()

	pack := &storageprofile.ProfilePack{
		APIVersion:  storageprofile.APIVersion,
		ID:          "sim-redfish-3pages",
		Vendor:      "redfish",
		Product:     "swordfish",
		SourceLevel: "array",
		Status:      "experimental",
		Auth:        storageprofile.AuthSpec{Type: "none"},
		Allowlist: []storageprofile.AllowlistEntry{
			{Method: "GET", Path: "/redfish/v1/Storage/Volumes", Reads: true},
		},
		Budgets: defaultBudgets(),
		Pipeline: []storageprofile.PipelineStep{
			{
				ID:   "vols",
				Type: "paginate",
				Paginate: &storageprofile.PaginationSpec{
					Type:     "next_link",
					NextPath: "Members@odata.nextLink",
				},
				Request: &storageprofile.HTTPRequest{Method: "GET", Path: "/redfish/v1/Storage/Volumes"},
			},
			{
				ID:   "emit_vols",
				Type: "emit",
				From: "vols",
				Emit: &storageprofile.EmitSpec{Kind: "volume"},
			},
		},
	}

	eng := NewEngine(nil)
	res, err := eng.PollNow(context.Background(), PollRequest{
		TenantID:             "t1",
		TargetID:             "arr-1",
		BaseURL:              srv.URL,
		Pack:                 pack,
		AllowHTTP:            true,
		AllowLoopbackForTest: true,
	})
	if err != nil {
		t.Fatalf("PollNow failed: %v", err)
	}
	if res.Pages != 3 {
		t.Fatalf("expected 3 pages, got %d", res.Pages)
	}
	if len(res.Emitted) != 3 {
		t.Fatalf("expected 3 emitted volumes, got %d", len(res.Emitted))
	}
}

func TestAsyncJob_CompletesOnThirdPoll(t *testing.T) {
	var polls atomic.Int32
	mux := http.NewServeMux()
	mux.HandleFunc("/api/jobs", func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]any{"job_id": "j-42"})
	})
	mux.HandleFunc("/api/jobs/j-42/status", func(w http.ResponseWriter, r *http.Request) {
		n := polls.Add(1)
		status := "running"
		if n >= 3 {
			status = "completed"
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"status": status})
	})
	mux.HandleFunc("/api/jobs/j-42/result", func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]any{"iops": 12345})
	})

	srv := httptest.NewServer(mux)
	defer srv.Close()

	pack := &storageprofile.ProfilePack{
		APIVersion:  storageprofile.APIVersion,
		ID:          "sim-async-ok",
		Vendor:      "sim",
		Product:     "array",
		SourceLevel: "array",
		Status:      "experimental",
		Auth:        storageprofile.AuthSpec{Type: "none"},
		Allowlist: []storageprofile.AllowlistEntry{
			{Method: "POST", Path: "/api/jobs", Reads: true, Rationale: "read-only export"},
			{Method: "GET", Path: "/api/jobs/{job_id}/status", Reads: true},
			{Method: "GET", Path: "/api/jobs/{job_id}/result", Reads: true},
		},
		Budgets: defaultBudgets(),
		Pipeline: []storageprofile.PipelineStep{
			{
				ID:   "export",
				Type: "async_job",
				AsyncJob: &storageprofile.AsyncJobSpec{
					Submit:    &storageprofile.HTTPRequest{Method: "POST", Path: "/api/jobs"},
					Status:    &storageprofile.HTTPRequest{Method: "GET", Path: "/api/jobs/{job_id}/status"},
					Result:    &storageprofile.HTTPRequest{Method: "GET", Path: "/api/jobs/{job_id}/result"},
					JobIDPath: "job_id",
				},
			},
			{
				ID:   "emit_metric",
				Type: "emit",
				From: "export",
				Emit: &storageprofile.EmitSpec{Kind: "metric"},
			},
		},
	}

	eng := NewEngine(nil, WithAsyncTiming(2*time.Millisecond, 10*time.Millisecond))
	res, err := eng.PollNow(context.Background(), PollRequest{
		TenantID:             "t1",
		TargetID:             "arr-1",
		BaseURL:              srv.URL,
		Pack:                 pack,
		AllowHTTP:            true,
		AllowLoopbackForTest: true,
	})
	if err != nil {
		t.Fatalf("PollNow failed: %v", err)
	}
	if polls.Load() != 3 {
		t.Fatalf("expected 3 status polls, got %d", polls.Load())
	}
	if len(res.Emitted) != 1 {
		t.Fatalf("expected 1 emitted metric, got %d", len(res.Emitted))
	}
	if res.Calls != 5 {
		t.Fatalf("expected 5 calls (submit + 3 status + result), got %d", res.Calls)
	}
}

func TestAsyncJob_TimeoutAbortsJob(t *testing.T) {
	var aborted atomic.Bool
	mux := http.NewServeMux()
	mux.HandleFunc("/api/jobs", func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]any{"job_id": "j-99"})
	})
	mux.HandleFunc("/api/jobs/j-99/status", func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]any{"status": "running"})
	})
	mux.HandleFunc("/api/jobs/j-99/result", func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusNotFound)
	})
	mux.HandleFunc("/api/jobs/j-99/abort", func(w http.ResponseWriter, r *http.Request) {
		aborted.Store(true)
		w.WriteHeader(http.StatusOK)
	})

	srv := httptest.NewServer(mux)
	defer srv.Close()

	pack := &storageprofile.ProfilePack{
		APIVersion:  storageprofile.APIVersion,
		ID:          "sim-async-timeout",
		Vendor:      "sim",
		Product:     "array",
		SourceLevel: "array",
		Status:      "experimental",
		Auth:        storageprofile.AuthSpec{Type: "none"},
		Allowlist: []storageprofile.AllowlistEntry{
			{Method: "POST", Path: "/api/jobs", Reads: true, Rationale: "read-only export"},
			{Method: "GET", Path: "/api/jobs/{job_id}/status", Reads: true},
			{Method: "GET", Path: "/api/jobs/{job_id}/result", Reads: true},
			{Method: "POST", Path: "/api/jobs/{job_id}/abort", Reads: true, Rationale: "cancel read-only job"},
		},
		Budgets: defaultBudgets(),
		Pipeline: []storageprofile.PipelineStep{
			{
				ID:   "export",
				Type: "async_job",
				AsyncJob: &storageprofile.AsyncJobSpec{
					Submit:    &storageprofile.HTTPRequest{Method: "POST", Path: "/api/jobs"},
					Status:    &storageprofile.HTTPRequest{Method: "GET", Path: "/api/jobs/{job_id}/status"},
					Result:    &storageprofile.HTTPRequest{Method: "GET", Path: "/api/jobs/{job_id}/result"},
					Abort:     &storageprofile.HTTPRequest{Method: "POST", Path: "/api/jobs/{job_id}/abort"},
					JobIDPath: "job_id",
				},
			},
		},
	}

	eng := NewEngine(
		nil,
		WithAsyncTiming(5*time.Millisecond, 10*time.Millisecond),
		WithAsyncTimeout(25*time.Millisecond),
	)
	_, err := eng.PollNow(context.Background(), PollRequest{
		TenantID:             "t1",
		TargetID:             "arr-1",
		BaseURL:              srv.URL,
		Pack:                 pack,
		AllowHTTP:            true,
		AllowLoopbackForTest: true,
	})
	if !errors.Is(err, ErrAsyncJobTimeout) {
		t.Fatalf("expected ErrAsyncJobTimeout, got %v", err)
	}
	if !aborted.Load() {
		t.Fatalf("expected abort endpoint to be called on timeout")
	}
}

func TestSessionLogin_Single401ReauthRetry(t *testing.T) {
	var logins atomic.Int32
	var dataCalls atomic.Int32

	mux := http.NewServeMux()
	mux.HandleFunc("/api/login", func(w http.ResponseWriter, r *http.Request) {
		n := logins.Add(1)
		_ = json.NewEncoder(w).Encode(map[string]any{"token": fmt.Sprintf("tok-%d", n)})
	})
	mux.HandleFunc("/api/health", func(w http.ResponseWriter, r *http.Request) {
		c := dataCalls.Add(1)
		auth := r.Header.Get("Authorization")
		if c == 1 || strings.TrimSpace(auth) == "Session tok-1" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"status": "ok"})
	})

	srv := httptest.NewServer(mux)
	defer srv.Close()

	pack := &storageprofile.ProfilePack{
		APIVersion:  storageprofile.APIVersion,
		ID:          "sim-reauth",
		Vendor:      "sim",
		Product:     "array",
		SourceLevel: "array",
		Status:      "experimental",
		Auth: storageprofile.AuthSpec{
			Type:  "session_login",
			Login: &storageprofile.LoginSpec{Method: "POST", Path: "/api/login"},
			Extract: &storageprofile.ExtractSpec{
				Token: &storageprofile.TokenExtract{From: "body", Path: "token"},
			},
			Apply: &storageprofile.ApplySpec{Header: "Authorization", Scheme: "Session"},
		},
		Allowlist: []storageprofile.AllowlistEntry{
			{Method: "GET", Path: "/api/health", Reads: true},
		},
		Budgets: defaultBudgets(),
		Pipeline: []storageprofile.PipelineStep{
			{ID: "h", Type: "request", Request: &storageprofile.HTTPRequest{Method: "GET", Path: "/api/health"}},
			{ID: "e", Type: "emit", From: "h", Emit: &storageprofile.EmitSpec{Kind: "health"}},
		},
	}

	eng := NewEngine(staticCreds{data: map[string]string{"username": "u", "password": "p"}})
	res, err := eng.PollNow(context.Background(), PollRequest{
		TenantID:             "t1",
		SiteID:               "s1",
		TargetID:             "arr-1",
		BaseURL:              srv.URL,
		SecretRef:            "ref-1",
		Pack:                 pack,
		AllowHTTP:            true,
		AllowLoopbackForTest: true,
	})
	if err != nil {
		t.Fatalf("PollNow failed: %v", err)
	}
	if logins.Load() != 2 {
		t.Fatalf("expected 2 logins after 401 invalidation, got %d", logins.Load())
	}
	if dataCalls.Load() != 2 {
		t.Fatalf("expected 2 data calls (initial 401 + retry), got %d", dataCalls.Load())
	}
	if len(res.Emitted) != 1 {
		t.Fatalf("expected 1 emitted health record, got %d", len(res.Emitted))
	}
}

func restapiTargetForTest(baseURL string) restapi.Target {
	return restapi.Target{
		TenantID:             "t1",
		TargetID:             "arr-1",
		BaseURL:              baseURL,
		AllowHTTP:            true,
		AllowLoopbackForTest: true,
	}
}
