package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"sync/atomic"
	"time"
)

// writerMetrics holds bounded-cardinality, lock-free pipeline self-monitoring
// counters and gauges for the storage-writer service.
// Forbidden labels (never emit): host_id, entity_id, external_id, target_ip,
// endpoint_url, request_id, series_id, error_message, secret_ref.
type writerMetrics struct {
	up                  atomic.Int64
	batchRowsTotal      atomic.Uint64
	insertErrorsTotal   atomic.Uint64
	kafkaFetchErrors    atomic.Uint64
	lastBatchTimestampS atomic.Int64
}

func newWriterMetrics() *writerMetrics {
	m := &writerMetrics{}
	m.up.Store(1)
	return m
}

func (m *writerMetrics) SetUp(up bool) {
	if up {
		m.up.Store(1)
	} else {
		m.up.Store(0)
	}
}

func (m *writerMetrics) RecordBatchWritten(rows int) {
	if rows > 0 {
		m.batchRowsTotal.Add(uint64(rows))
	}
	m.lastBatchTimestampS.Store(time.Now().Unix())
}

func (m *writerMetrics) IncInsertError() {
	m.insertErrorsTotal.Add(1)
}

func (m *writerMetrics) IncKafkaFetchError() {
	m.kafkaFetchErrors.Add(1)
}

// ServeMetrics writes Prometheus text exposition format 0.0.4.
func (m *writerMetrics) ServeMetrics(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	w.Header().Set("Content-Type", "text/plain; version=0.0.4; charset=utf-8")
	w.WriteHeader(http.StatusOK)

	_, _ = fmt.Fprintf(w,
		"# HELP zenvora_pipeline_writer_up Whether the Zenvora storage-writer process is up (1 = up, 0 = down).\n"+
			"# TYPE zenvora_pipeline_writer_up gauge\n"+
			"zenvora_pipeline_writer_up %d\n"+
			"# HELP zenvora_pipeline_writer_batch_rows_total Total telemetry rows flushed to ClickHouse.\n"+
			"# TYPE zenvora_pipeline_writer_batch_rows_total counter\n"+
			"zenvora_pipeline_writer_batch_rows_total %d\n"+
			"# HELP zenvora_pipeline_writer_insert_errors_total Total ClickHouse batch insert errors.\n"+
			"# TYPE zenvora_pipeline_writer_insert_errors_total counter\n"+
			"zenvora_pipeline_writer_insert_errors_total %d\n"+
			"# HELP zenvora_pipeline_writer_kafka_fetch_errors_total Total Kafka consumer fetch errors.\n"+
			"# TYPE zenvora_pipeline_writer_kafka_fetch_errors_total counter\n"+
			"zenvora_pipeline_writer_kafka_fetch_errors_total %d\n"+
			"# HELP zenvora_pipeline_writer_last_batch_timestamp_seconds Unix timestamp of the last successful batch flush.\n"+
			"# TYPE zenvora_pipeline_writer_last_batch_timestamp_seconds gauge\n"+
			"zenvora_pipeline_writer_last_batch_timestamp_seconds %d\n",
		m.up.Load(),
		m.batchRowsTotal.Load(),
		m.insertErrorsTotal.Load(),
		m.kafkaFetchErrors.Load(),
		m.lastBatchTimestampS.Load(),
	)
}

type writerReadyStatus struct {
	Status       string `json:"status"`
	QueueBackend string `json:"queue_backend,omitempty"`
}

// WriterReadyFunc reports whether storage-writer dependencies are ready.
type WriterReadyFunc func() (ready bool, queueBackend string)

func buildWriterHealthMux(readyFn WriterReadyFunc, metrics *writerMetrics) *http.ServeMux {
	mux := http.NewServeMux()
	mux.HandleFunc("/healthz", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"status":"ok"}`))
	})
	mux.HandleFunc("/readyz", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		ready := true
		backend := "kafka"
		if readyFn != nil {
			ready, backend = readyFn()
		}
		w.Header().Set("Content-Type", "application/json")
		if !ready {
			w.WriteHeader(http.StatusServiceUnavailable)
			_ = json.NewEncoder(w).Encode(writerReadyStatus{
				Status:       "not_ready",
				QueueBackend: backend,
			})
			return
		}
		w.WriteHeader(http.StatusOK)
		_ = json.NewEncoder(w).Encode(writerReadyStatus{
			Status:       "ready",
			QueueBackend: backend,
		})
	})
	if metrics == nil {
		metrics = newWriterMetrics()
	}
	mux.HandleFunc("/metrics", metrics.ServeMetrics)
	return mux
}
