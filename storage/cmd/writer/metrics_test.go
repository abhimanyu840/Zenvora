package main

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestWriterHealthReadyzAndMetrics(t *testing.T) {
	metrics := newWriterMetrics()
	ready := true
	mux := buildWriterHealthMux(func() (bool, string) {
		return ready, "kafka"
	}, metrics)

	for _, path := range []string{"/healthz", "/readyz", "/metrics"} {
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, path, nil))
		if rec.Code != http.StatusMethodNotAllowed {
			t.Fatalf("POST %s status = %d, want 405", path, rec.Code)
		}
	}

	hRec := httptest.NewRecorder()
	mux.ServeHTTP(hRec, httptest.NewRequest(http.MethodGet, "/healthz", nil))
	if hRec.Code != http.StatusOK || !strings.Contains(hRec.Body.String(), `"status":"ok"`) {
		t.Fatalf("GET /healthz unexpected: %d %s", hRec.Code, hRec.Body.String())
	}

	rRec := httptest.NewRecorder()
	mux.ServeHTTP(rRec, httptest.NewRequest(http.MethodGet, "/readyz", nil))
	if rRec.Code != http.StatusOK || !strings.Contains(rRec.Body.String(), `"status":"ready"`) {
		t.Fatalf("GET /readyz ready unexpected: %d %s", rRec.Code, rRec.Body.String())
	}

	ready = false
	nrRec := httptest.NewRecorder()
	mux.ServeHTTP(nrRec, httptest.NewRequest(http.MethodGet, "/readyz", nil))
	if nrRec.Code != http.StatusServiceUnavailable || !strings.Contains(nrRec.Body.String(), `"status":"not_ready"`) {
		t.Fatalf("GET /readyz not_ready unexpected: %d %s", nrRec.Code, nrRec.Body.String())
	}

	metrics.RecordBatchWritten(42)
	metrics.IncInsertError()
	metrics.IncKafkaFetchError()

	mRec := httptest.NewRecorder()
	mux.ServeHTTP(mRec, httptest.NewRequest(http.MethodGet, "/metrics", nil))
	if mRec.Code != http.StatusOK {
		t.Fatalf("GET /metrics status = %d, want 200", mRec.Code)
	}
	if ct := mRec.Header().Get("Content-Type"); ct != "text/plain; version=0.0.4; charset=utf-8" {
		t.Fatalf("GET /metrics Content-Type = %q", ct)
	}
	body := mRec.Body.String()
	for _, want := range []string{
		"zenvora_pipeline_writer_up 1",
		"zenvora_pipeline_writer_batch_rows_total 42",
		"zenvora_pipeline_writer_insert_errors_total 1",
		"zenvora_pipeline_writer_kafka_fetch_errors_total 1",
		"zenvora_pipeline_writer_last_batch_timestamp_seconds ",
	} {
		if !strings.Contains(body, want) {
			t.Fatalf("/metrics missing %q in:\n%s", want, body)
		}
	}

	forbidden := []string{
		"host_id", "entity_id", "external_id", "target_ip",
		"endpoint_url", "request_id", "series_id", "error_message", "secret_ref",
	}
	for _, label := range forbidden {
		if strings.Contains(body, label) {
			t.Fatalf("/metrics emitted forbidden label %q", label)
		}
		if strings.Contains(rRec.Body.String(), label) {
			t.Fatalf("/readyz emitted forbidden label %q", label)
		}
	}
}
