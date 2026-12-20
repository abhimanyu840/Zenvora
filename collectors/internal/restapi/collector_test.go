package restapi

import (
	"context"
	"crypto/x509"
	"encoding/json"
	"errors"
	"math"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"

	"github.com/abhimanyu840/Zenvora/collectors/internal/vault"
	"github.com/abhimanyu840/Zenvora/mapper"
	ingestv1 "github.com/abhimanyu840/Zenvora/proto/gen/go/zenvora/ingest/v1"
)

func TestMockRedfishPaginationAndCEL(t *testing.T) {
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.RequestURI() {
		case "/redfish/v1/Storage/1/Volumes":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"Members": []map[string]any{
					{"Id": "Vol1", "Name": "db_vol_1", "AverageLatencyRead": "PT0.00042S"},
				},
				"@odata.nextLink": "/redfish/v1/Storage/1/Volumes?page=2",
			})
		case "/redfish/v1/Storage/1/Volumes?page=2":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"Members": []map[string]any{
					{"Id": "Vol2", "Name": "db_vol_2", "AverageLatencyRead": "PT0.00125S"},
				},
			})
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	pool := x509.NewCertPool()
	pool.AddCert(srv.Certificate())

	col := NewCollector(vault.NewStaticDevProvider(nil))
	envs, err := col.Collect(context.Background(), Target{
		TenantID:             "t1",
		SiteID:               "dc1",
		TargetID:             "redfish-srv-1",
		BaseURL:              srv.URL,
		EndpointPath:         "/redfish/v1/Storage/1/Volumes",
		AllowLoopbackForTest: true,
		RootCAs:              pool,
		Profile: mapper.Profile{
			Name:             "redfish-vol-latency",
			VendorFamily:     "redfish",
			PaginationConfig: mapper.PaginationConfig{Type: "next_link", NextPath: "@odata.nextLink", MaxPages: 10},
			MappingRules: []mapper.MappingRule{
				{
					ArrayPath:  "Members",
					MetricName: "storage.volume.read_latency_ms",
					Unit:       "ms",
					Kind:       "gauge",
					ValueExpr:  `parse_iso_duration_ms(item.AverageLatencyRead)`,
					Labels:     map[string]string{"volume_id": "Id"},
				},
			},
		},
	})
	if err != nil {
		t.Fatalf("Collect: %v", err)
	}
	if len(envs) != 1 || len(envs[0].GetMetrics().GetSamples()) != 2 {
		t.Fatalf("expected 1 envelope with 2 paginated samples, got %+v", envs)
	}
	samples := envs[0].GetMetrics().GetSamples()
	if math.Abs(samples[0].Value-0.42) > 1e-6 || math.Abs(samples[1].Value-1.25) > 1e-6 {
		t.Fatalf("unexpected CEL values: %v, %v", samples[0].Value, samples[1].Value)
	}
}

func TestMockHitachiOpsCenterSession401RetryAndOffset(t *testing.T) {
	var authCount atomic.Int32
	var forceExpired atomic.Bool
	forceExpired.Store(true)

	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/Baseurl/security/v1/sessions" {
			n := authCount.Add(1)
			_ = json.NewEncoder(w).Encode(map[string]string{"token": "hitachi-tok-" + string(rune('0'+n))})
			return
		}
		if r.URL.Path == "/Analyzer/v1/metrics" {
			// First call fails with 401 to verify automatic re-login.
			if forceExpired.Swap(false) {
				http.Error(w, "expired", http.StatusUnauthorized)
				return
			}
			if r.Header.Get("Authorization") != "Bearer hitachi-tok-2" {
				http.Error(w, "bad token", http.StatusUnauthorized)
				return
			}
			if r.URL.Query().Get("start") == "1" {
				_ = json.NewEncoder(w).Encode(map[string]any{"data": []any{}})
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"data": []map[string]any{
					{"storageSerial": "300123", "resourceId": "vol-1", "iops": 4500.5},
				},
			})
			return
		}
		http.NotFound(w, r)
	}))
	defer srv.Close()

	pool := x509.NewCertPool()
	pool.AddCert(srv.Certificate())

	creds := vault.NewStaticDevProvider(map[string]map[string]string{
		"tenants/t1/hitachi-vsp": {"username": "sysadmin", "password": "pw"},
	})
	col := NewCollector(creds)
	envs, err := col.Collect(context.Background(), Target{
		TenantID:             "t1",
		SiteID:               "dc1",
		TargetID:             "vsp-360",
		BaseURL:              srv.URL,
		EndpointPath:         "/Analyzer/v1/metrics",
		SecretRef:            "hitachi-vsp",
		AllowLoopbackForTest: true,
		RootCAs:              pool,
		Profile: mapper.Profile{
			Name:         "hitachi-ops-center-analyzer",
			VendorFamily: "hitachi_ops_center",
			AuthConfig: mapper.AuthConfig{
				Type:           "session_login",
				LoginPath:      "/Baseurl/security/v1/sessions",
				TokenGJSONPath: "token",
				HeaderName:     "Authorization",
				HeaderPrefix:   "Bearer ",
			},
			PaginationConfig: mapper.PaginationConfig{Type: "offset", OffsetParam: "start", MaxPages: 5},
			MappingRules: []mapper.MappingRule{
				{
					ArrayPath:  "data",
					MetricName: "storage.hitachi.iops",
					Unit:       "iops",
					Kind:       "gauge",
					ValueExpr:  "iops",
					HostIDPath: "storageSerial",
					Labels:     map[string]string{"resource_id": "resourceId"},
				},
			},
		},
	})
	if err != nil {
		t.Fatalf("Collect: %v", err)
	}
	if authCount.Load() != 2 {
		t.Fatalf("expected 2 session logins (initial + 401 refresh), got %d", authCount.Load())
	}
	if len(envs) != 1 || envs[0].HostId != "300123" || envs[0].GetMetrics().GetSamples()[0].Value != 4500.5 {
		t.Fatalf("unexpected hitachi envelopes: %+v", envs)
	}
}

func TestMockOntapAndBrocadeSwitchesAndAsync202Boundary(t *testing.T) {
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/storage/volumes/metrics":
			u, p, ok := r.BasicAuth()
			if !ok || u != "admin" || p != "ontap-pw" {
				http.Error(w, "unauthorized", http.StatusUnauthorized)
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"records": []map[string]any{
					{"uuid": "v1", "name": "vol_a", "iops": map[string]any{"total": 2200}},
				},
			})
		case "/rest/login":
			w.Header().Set("Authorization", "Custom_Basic brocade-sess-1")
			w.WriteHeader(http.StatusNoContent)
		case "/rest/running/brocade-interface/fibrechannel-statistics":
			if r.Header.Get("Authorization") != "Custom_Basic brocade-sess-1" {
				http.Error(w, "unauthorized", http.StatusUnauthorized)
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"Response": map[string]any{
					"fibrechannel-statistics": []map[string]any{
						{"name": "0/1", "in-frames": 55000},
					},
				},
			})
		case "/async/export":
			w.WriteHeader(http.StatusAccepted)
			_, _ = w.Write([]byte(`{"job_id":"job-99"}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	pool := x509.NewCertPool()
	pool.AddCert(srv.Certificate())

	creds := vault.NewStaticDevProvider(map[string]map[string]string{
		"tenants/t1/ontap":   {"username": "admin", "password": "ontap-pw"},
		"tenants/t1/brocade": {"username": "admin", "password": "san-pw"},
	})
	col := NewCollector(creds)

	// 1. NetApp ONTAP
	ontapEnvs, err := col.Collect(context.Background(), Target{
		TenantID: "t1", SiteID: "dc1", TargetID: "ontap-1", BaseURL: srv.URL,
		EndpointPath: "/api/storage/volumes/metrics", SecretRef: "ontap",
		AllowLoopbackForTest: true, RootCAs: pool,
		Profile: mapper.Profile{
			Name: "netapp-ontap-rest", VendorFamily: "netapp_ontap",
			AuthConfig: mapper.AuthConfig{Type: "basic"},
			MappingRules: []mapper.MappingRule{{
				ArrayPath: "records", MetricName: "storage.ontap.iops.total", ValueExpr: "iops.total",
				Labels: map[string]string{"volume_name": "name"},
			}},
		},
	})
	if err != nil || len(ontapEnvs) != 1 || ontapEnvs[0].GetMetrics().GetSamples()[0].Value != 2200 {
		t.Fatalf("ontap failed: err=%v envs=%+v", err, ontapEnvs)
	}

	// 2. Brocade FOS SAN switch (Authorization header login + hyphenated in-frames counter)
	sanEnvs, err := col.Collect(context.Background(), Target{
		TenantID: "t1", SiteID: "dc1", TargetID: "brocade-1", BaseURL: srv.URL,
		EndpointPath: "/rest/running/brocade-interface/fibrechannel-statistics", SecretRef: "brocade",
		AllowLoopbackForTest: true, RootCAs: pool,
		Profile: mapper.Profile{
			Name: "brocade-fos-rest", VendorFamily: "switch_rest",
			AuthConfig: mapper.AuthConfig{Type: "session_login", LoginPath: "/rest/login", TokenGJSONPath: "Authorization", HeaderName: "Authorization"},
			MappingRules: []mapper.MappingRule{{
				ArrayPath: "Response.fibrechannel-statistics", MetricName: "san.fc.rx_frames", Kind: "counter", ValueExpr: "in-frames",
				Labels: map[string]string{"port_name": "name"},
			}},
		},
	})
	if err != nil || len(sanEnvs) != 1 || sanEnvs[0].GetMetrics().GetSamples()[0].Kind != ingestv1.MetricKind_METRIC_KIND_COUNTER {
		t.Fatalf("brocade failed: err=%v envs=%+v", err, sanEnvs)
	}

	// 3. Explicit 202 Accepted async export boundary
	_, err = col.Collect(context.Background(), Target{
		TenantID: "t1", SiteID: "dc1", TargetID: "async-1", BaseURL: srv.URL,
		EndpointPath: "/async/export", AllowLoopbackForTest: true, RootCAs: pool,
		Profile: mapper.Profile{
			Name: "async-test", VendorFamily: "custom_json",
			MappingRules: []mapper.MappingRule{{MetricName: "x", ValueExpr: "x"}},
		},
	})
	if !errors.Is(err, ErrAsyncJobUnsupported) {
		t.Fatalf("expected ErrAsyncJobUnsupported on 202, got %v", err)
	}
}
