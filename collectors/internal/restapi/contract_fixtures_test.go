package restapi

import (
	"context"
	"crypto/x509"
	"io"
	"math"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"github.com/abhimanyu840/Zenvora/collectors/internal/vault"
	"github.com/abhimanyu840/Zenvora/mapper"
	ingestv1 "github.com/abhimanyu840/Zenvora/proto/gen/go/zenvora/ingest/v1"
)

func loadVendorFixture(t *testing.T, rel string) []byte {
	t.Helper()
	path := filepath.Join("..", "..", "..", "tests", "contracts", "fixtures", "v1", "vendors", rel)
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read fixture %s: %v", path, err)
	}
	return data
}

func assertSampleApprox(t *testing.T, samples []*ingestv1.MetricSample, name string, labelKey string, labelVal string, want float64) {
	t.Helper()
	for _, s := range samples {
		if s.MetricName == name && s.Labels[labelKey] == labelVal {
			if math.Abs(s.Value-want) > 1e-6 {
				t.Fatalf("sample %s{%s=%q} = %v, want %v", name, labelKey, labelVal, s.Value, want)
			}
			return
		}
	}
	t.Fatalf("missing sample %s{%s=%q} in %d samples", name, labelKey, labelVal, len(samples))
}

func TestCiscoNXAPIJSONRPCFixture(t *testing.T) {
	fixture := loadVendorFixture(t, filepath.Join("cisco_nxapi", "interfaces.json"))
	const rpcBody = `[{"jsonrpc":"2.0","method":"cli","params":{"cmd":"show interface","version":1},"id":1}]`

	var gotMethod string
	var gotContentType string
	var gotBody string
	var gotAuth string

	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/ins" {
			http.NotFound(w, r)
			return
		}
		gotMethod = r.Method
		gotContentType = r.Header.Get("Content-Type")
		gotAuth = r.Header.Get("Authorization")
		b, _ := io.ReadAll(r.Body)
		gotBody = string(b)
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write(fixture)
	}))
	defer srv.Close()

	pool := x509.NewCertPool()
	pool.AddCert(srv.Certificate())

	creds := vault.NewStaticDevProvider(map[string]map[string]string{
		"tenants/t1/nxapi-secret": {"username": "admin", "password": "pw"},
	})
	col := NewCollector(creds)
	envs, err := col.Collect(context.Background(), Target{
		TenantID:             "t1",
		SiteID:               "dc1",
		TargetID:             "nxos-leaf-01",
		BaseURL:              srv.URL,
		EndpointPath:         "/ins",
		SecretRef:            "nxapi-secret",
		AllowLoopbackForTest: true,
		RootCAs:              pool,
		Profile: mapper.Profile{
			Name:          "switch-cisco-nxapi",
			VendorFamily:  "switch_rest",
			RequestMethod: "POST",
			RequestBody:   rpcBody,
			RequestHeaders: map[string]string{
				"Host":          "evil.example.com",
				"Authorization": "Bearer spoofed",
			},
			AuthConfig: mapper.AuthConfig{Type: "basic"},
			MappingRules: []mapper.MappingRule{
				{
					ArrayPath:  "result.interfaces",
					MetricName: "switch.interface.rx_bps",
					Unit:       "bps",
					Kind:       "gauge",
					ValueExpr:  "rxBitRate",
					Labels:     map[string]string{"interface": "name"},
				},
				{
					ArrayPath:  "result.interfaces",
					MetricName: "switch.interface.tx_bps",
					Unit:       "bps",
					Kind:       "gauge",
					ValueExpr:  "txBitRate",
					Labels:     map[string]string{"interface": "name"},
				},
			},
		},
	})
	if err != nil {
		t.Fatalf("Collect: %v", err)
	}
	if gotMethod != http.MethodPost {
		t.Fatalf("HTTP method = %q, want POST", gotMethod)
	}
	if gotContentType != "application/json" {
		t.Fatalf("Content-Type = %q, want application/json", gotContentType)
	}
	if gotBody != rpcBody {
		t.Fatalf("request body = %q, want %q", gotBody, rpcBody)
	}
	if gotAuth == "Bearer spoofed" || gotAuth == "" {
		t.Fatalf("Authorization header = %q, expected Basic auth from c.auth.Apply", gotAuth)
	}
	if len(envs) != 1 || len(envs[0].GetMetrics().GetSamples()) != 4 {
		t.Fatalf("expected 1 envelope with 4 samples, got %+v", envs)
	}
	samples := envs[0].GetMetrics().GetSamples()
	assertSampleApprox(t, samples, "switch.interface.rx_bps", "interface", "Ethernet1/1", 125000000.0)
	assertSampleApprox(t, samples, "switch.interface.tx_bps", "interface", "Ethernet1/1", 64000000.0)
	assertSampleApprox(t, samples, "switch.interface.rx_bps", "interface", "Ethernet1/2", 48500000.0)
	assertSampleApprox(t, samples, "switch.interface.tx_bps", "interface", "Ethernet1/2", 19200000.0)
}

func TestRedfishVolumesExpandAndISODurationFixture(t *testing.T) {
	fixture := loadVendorFixture(t, filepath.Join("redfish", "volumes.json"))

	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			t.Fatalf("unexpected method %s", r.Method)
		}
		if r.URL.Path != "/redfish/v1/Storage/1/Volumes" {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write(fixture)
	}))
	defer srv.Close()

	pool := x509.NewCertPool()
	pool.AddCert(srv.Certificate())

	col := NewCollector(vault.NewStaticDevProvider(nil))
	envs, err := col.Collect(context.Background(), Target{
		TenantID:             "t1",
		SiteID:               "dc1",
		TargetID:             "redfish-array-01",
		BaseURL:              srv.URL,
		EndpointPath:         "/redfish/v1/Storage/1/Volumes?$expand=.($levels=1)",
		AllowLoopbackForTest: true,
		RootCAs:              pool,
		Profile: mapper.Profile{
			Name:             "dmtf-redfish-volume-metrics",
			VendorFamily:     "redfish",
			PaginationConfig: mapper.PaginationConfig{Type: "next_link", NextPath: "@odata.nextLink", MaxPages: 10},
			MappingRules: []mapper.MappingRule{
				{
					ArrayPath:  "Members",
					MetricName: "storage.volume.read_iops",
					Unit:       "iops",
					Kind:       "gauge",
					ValueExpr:  "ReadIOPS",
					Labels:     map[string]string{"volume_id": "Id", "volume_name": "Name"},
				},
				{
					ArrayPath:  "Members",
					MetricName: "storage.volume.write_iops",
					Unit:       "iops",
					Kind:       "gauge",
					ValueExpr:  "WriteIOPS",
					Labels:     map[string]string{"volume_id": "Id", "volume_name": "Name"},
				},
				{
					ArrayPath:  "Members",
					MetricName: "storage.volume.read_latency_ms",
					Unit:       "ms",
					Kind:       "gauge",
					ValueExpr:  "parse_iso_duration_ms(item.AverageLatencyRead)",
					Labels:     map[string]string{"volume_id": "Id", "volume_name": "Name"},
				},
			},
		},
	})
	if err != nil {
		t.Fatalf("Collect: %v", err)
	}
	if len(envs) != 1 || len(envs[0].GetMetrics().GetSamples()) != 6 {
		t.Fatalf("expected 1 envelope with 6 samples, got %+v", envs)
	}
	samples := envs[0].GetMetrics().GetSamples()
	assertSampleApprox(t, samples, "storage.volume.read_iops", "volume_name", "sanitized-vol-1", 1420.5)
	assertSampleApprox(t, samples, "storage.volume.write_iops", "volume_name", "sanitized-vol-1", 680.25)
	assertSampleApprox(t, samples, "storage.volume.read_latency_ms", "volume_name", "sanitized-vol-1", 2.5)
	assertSampleApprox(t, samples, "storage.volume.read_iops", "volume_name", "sanitized-vol-2", 3100.0)
	assertSampleApprox(t, samples, "storage.volume.write_iops", "volume_name", "sanitized-vol-2", 950.75)
	assertSampleApprox(t, samples, "storage.volume.read_latency_ms", "volume_name", "sanitized-vol-2", 1.2)
}

func TestNetAppONTAPVolumesPaginationFixture(t *testing.T) {
	fixture := loadVendorFixture(t, filepath.Join("ontap", "volumes.json"))

	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.RequestURI() {
		case "/api/storage/volumes?fields=statistics.*":
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write(fixture)
		case "/api/storage/volumes?fields=statistics.*&page=2":
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{
				"records": [{
					"uuid": "22222222-2222-4222-8222-222222222222",
					"name": "sanitized_ontap_vol_02",
					"timestamp": "2026-12-20T00:01:00Z",
					"iops": {"total": 2400},
					"latency": {"total": 610}
				}],
				"num_records": 1
			}`))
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
		TargetID:             "ontap-cluster-01",
		BaseURL:              srv.URL,
		EndpointPath:         "/api/storage/volumes?fields=statistics.*",
		AllowLoopbackForTest: true,
		RootCAs:              pool,
		Profile: mapper.Profile{
			Name:             "netapp-ontap-rest",
			VendorFamily:     "netapp_ontap",
			PaginationConfig: mapper.PaginationConfig{Type: "next_link", NextPath: "_links.next.href", MaxPages: 10},
			MappingRules: []mapper.MappingRule{
				{
					ArrayPath:     "records",
					MetricName:    "storage.ontap.iops.total",
					Unit:          "iops",
					Kind:          "gauge",
					ValueExpr:     "iops.total",
					TimestampPath: "timestamp",
					Labels:        map[string]string{"volume_uuid": "uuid", "volume_name": "name"},
				},
				{
					ArrayPath:     "records",
					MetricName:    "storage.ontap.latency.total_us",
					Unit:          "us",
					Kind:          "gauge",
					ValueExpr:     "latency.total",
					TimestampPath: "timestamp",
					Labels:        map[string]string{"volume_uuid": "uuid", "volume_name": "name"},
				},
			},
		},
	})
	if err != nil {
		t.Fatalf("Collect: %v", err)
	}
	if len(envs) != 1 || len(envs[0].GetMetrics().GetSamples()) != 4 {
		t.Fatalf("expected 1 envelope with 4 samples across 2 pages, got %+v", envs)
	}
	samples := envs[0].GetMetrics().GetSamples()
	assertSampleApprox(t, samples, "storage.ontap.iops.total", "volume_name", "sanitized_ontap_vol_01", 1650.0)
	assertSampleApprox(t, samples, "storage.ontap.latency.total_us", "volume_name", "sanitized_ontap_vol_01", 415.0)
	assertSampleApprox(t, samples, "storage.ontap.iops.total", "volume_name", "sanitized_ontap_vol_02", 2400.0)
	assertSampleApprox(t, samples, "storage.ontap.latency.total_us", "volume_name", "sanitized_ontap_vol_02", 610.0)
}

func TestAristaEAPIJSONRPCFixture(t *testing.T) {
	fixture := loadVendorFixture(t, filepath.Join("arista_eapi", "interfaces.json"))
	const rpcBody = `{"jsonrpc":"2.0","method":"runCmds","params":{"version":1,"cmds":["show interfaces"],"format":"json"},"id":"eapi-1"}`

	var gotMethod string
	var gotBody string

	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/command-api" {
			http.NotFound(w, r)
			return
		}
		gotMethod = r.Method
		b, _ := io.ReadAll(r.Body)
		gotBody = string(b)
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write(fixture)
	}))
	defer srv.Close()

	pool := x509.NewCertPool()
	pool.AddCert(srv.Certificate())

	col := NewCollector(vault.NewStaticDevProvider(nil))
	envs, err := col.Collect(context.Background(), Target{
		TenantID:             "t1",
		SiteID:               "dc1",
		TargetID:             "arista-spine-01",
		BaseURL:              srv.URL,
		EndpointPath:         "/command-api",
		AllowLoopbackForTest: true,
		RootCAs:              pool,
		Profile: mapper.Profile{
			Name:          "switch-arista-eapi",
			VendorFamily:  "switch_rest",
			RequestMethod: "POST",
			RequestBody:   rpcBody,
			MappingRules: []mapper.MappingRule{
				{
					ArrayPath:  "result.interfaces",
					MetricName: "switch.interface.rx_bps",
					Unit:       "bps",
					Kind:       "gauge",
					ValueExpr:  "rxBitRate",
					Labels:     map[string]string{"interface": "name"},
				},
				{
					ArrayPath:  "result.interfaces",
					MetricName: "switch.interface.tx_bps",
					Unit:       "bps",
					Kind:       "gauge",
					ValueExpr:  "txBitRate",
					Labels:     map[string]string{"interface": "name"},
				},
			},
		},
	})
	if err != nil {
		t.Fatalf("Collect: %v", err)
	}
	if gotMethod != http.MethodPost {
		t.Fatalf("HTTP method = %q, want POST", gotMethod)
	}
	if gotBody != rpcBody {
		t.Fatalf("request body = %q, want %q", gotBody, rpcBody)
	}
	if len(envs) != 1 || len(envs[0].GetMetrics().GetSamples()) != 4 {
		t.Fatalf("expected 1 envelope with 4 samples, got %+v", envs)
	}
	samples := envs[0].GetMetrics().GetSamples()
	assertSampleApprox(t, samples, "switch.interface.rx_bps", "interface", "Ethernet1", 210000000.0)
	assertSampleApprox(t, samples, "switch.interface.tx_bps", "interface", "Ethernet1", 95000000.0)
	assertSampleApprox(t, samples, "switch.interface.rx_bps", "interface", "Ethernet2", 14500000.0)
	assertSampleApprox(t, samples, "switch.interface.tx_bps", "interface", "Ethernet2", 8200000.0)
}
