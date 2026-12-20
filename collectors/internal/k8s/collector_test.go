package k8s

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/abhimanyu840/Zenvora/collectors/internal/vault"
)

func TestCollector_Collect(t *testing.T) {
	t.Parallel()

	const bearerSecret = "k8s-bearer-token-secret"
	var gotAuth string

	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotAuth = r.Header.Get("Authorization")
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/api/v1/nodes":
			_, _ = w.Write([]byte(`{"items":[{"status":{"conditions":[{"type":"Ready","status":"True"}]}},{"status":{"conditions":[{"type":"Ready","status":"False"}]}}]}`))
		case "/api/v1/pods":
			_, _ = w.Write([]byte(`{"items":[{"status":{"phase":"Running"}},{"status":{"phase":"Running"}},{"status":{"phase":"Pending"}}]}`))
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()

	creds := vault.NewStaticDevProvider(map[string]map[string]string{
		"tenants/t1/k8s/prod-cluster": {
			"bearer_token": bearerSecret,
		},
	})

	c := NewCollector(creds, srv.Client())
	env, err := c.Collect(context.Background(), Target{
		TenantID:  "t1",
		SiteID:    "us-east",
		TargetID:  "prod-cluster",
		APIServer: srv.URL,
		SecretRef: "k8s/prod-cluster",
	})
	if err != nil {
		t.Fatalf("Collect: %v", err)
	}
	if gotAuth != "Bearer "+bearerSecret {
		t.Fatalf("expected Bearer auth header")
	}
	samples := env.GetMetrics().GetSamples()
	if len(samples) != 4 {
		t.Fatalf("got %d samples, want 4", len(samples))
	}
	want := map[string]float64{
		"k8s.nodes.total":   2,
		"k8s.nodes.ready":   1,
		"k8s.pods.total":    3,
		"k8s.pods.running":  2,
	}
	for _, s := range samples {
		if v, ok := want[s.GetMetricName()]; !ok || s.GetValue() != v {
			t.Fatalf("unexpected sample %s = %v", s.GetMetricName(), s.GetValue())
		}
	}

	// Ensure errors do not leak bearer token.
	_, err = c.Collect(context.Background(), Target{
		TenantID:  "t1",
		TargetID:  "prod-cluster",
		APIServer: "http://127.0.0.1:1",
		SecretRef: "k8s/prod-cluster",
	})
	if err == nil || strings.Contains(err.Error(), bearerSecret) {
		t.Fatalf("expected non-leaking error, got %v", err)
	}
}
