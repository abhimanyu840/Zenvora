package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"sync/atomic"
)

// collectorMetrics holds bounded-cardinality, lock-free pipeline self-monitoring
// counters and gauges for the agentless collectors service.
// Forbidden labels (never emit): host_id, entity_id, external_id, target_ip,
// endpoint_url, request_id, series_id, error_message, secret_ref.
type collectorMetrics struct {
	up                  atomic.Int64
	sitebufBytesUsed    atomic.Int64
	sitebufItemsQueued  atomic.Int64
	sitebufDroppedTotal atomic.Uint64
	targetPollOK        atomic.Uint64
	targetPollError     atomic.Uint64
	consecutiveFailures atomic.Int64
}

func newCollectorMetrics() *collectorMetrics {
	m := &collectorMetrics{}
	m.up.Store(1)
	return m
}

func (m *collectorMetrics) SetUp(up bool) {
	if up {
		m.up.Store(1)
	} else {
		m.up.Store(0)
	}
}

func (m *collectorMetrics) SetSitebufStats(bytesUsed, itemsQueued int64, droppedTotal uint64) {
	m.sitebufBytesUsed.Store(bytesUsed)
	m.sitebufItemsQueued.Store(itemsQueued)
	m.sitebufDroppedTotal.Store(droppedTotal)
}

func (m *collectorMetrics) RecordPollResult(ok bool) {
	if ok {
		m.targetPollOK.Add(1)
		m.consecutiveFailures.Store(0)
		return
	}
	m.targetPollError.Add(1)
	m.consecutiveFailures.Add(1)
}

// ServeMetrics writes Prometheus text exposition format 0.0.4.
func (m *collectorMetrics) ServeMetrics(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	w.Header().Set("Content-Type", "text/plain; version=0.0.4; charset=utf-8")
	w.WriteHeader(http.StatusOK)

	_, _ = fmt.Fprintf(w,
		"# HELP zenvora_pipeline_collector_up Whether the Zenvora collectors process is up (1 = up, 0 = down).\n"+
			"# TYPE zenvora_pipeline_collector_up gauge\n"+
			"zenvora_pipeline_collector_up %d\n"+
			"# HELP zenvora_pipeline_collector_sitebuf_bytes_used Current bytes buffered in the collector on-disk sitebuf.\n"+
			"# TYPE zenvora_pipeline_collector_sitebuf_bytes_used gauge\n"+
			"zenvora_pipeline_collector_sitebuf_bytes_used %d\n"+
			"# HELP zenvora_pipeline_collector_sitebuf_items_queued Current items queued in the collector on-disk sitebuf.\n"+
			"# TYPE zenvora_pipeline_collector_sitebuf_items_queued gauge\n"+
			"zenvora_pipeline_collector_sitebuf_items_queued %d\n"+
			"# HELP zenvora_pipeline_collector_sitebuf_dropped_total Total items evicted/dropped from the collector sitebuf.\n"+
			"# TYPE zenvora_pipeline_collector_sitebuf_dropped_total counter\n"+
			"zenvora_pipeline_collector_sitebuf_dropped_total %d\n"+
			"# HELP zenvora_pipeline_collector_target_poll_total Total target polls executed by result.\n"+
			"# TYPE zenvora_pipeline_collector_target_poll_total counter\n"+
			"zenvora_pipeline_collector_target_poll_total{result=\"ok\"} %d\n"+
			"zenvora_pipeline_collector_target_poll_total{result=\"error\"} %d\n"+
			"# HELP zenvora_pipeline_collector_target_consecutive_failures Consecutive failed target polls since last success.\n"+
			"# TYPE zenvora_pipeline_collector_target_consecutive_failures gauge\n"+
			"zenvora_pipeline_collector_target_consecutive_failures %d\n",
		m.up.Load(),
		m.sitebufBytesUsed.Load(),
		m.sitebufItemsQueued.Load(),
		m.sitebufDroppedTotal.Load(),
		m.targetPollOK.Load(),
		m.targetPollError.Load(),
		m.consecutiveFailures.Load(),
	)
}

type collectorReadyStatus struct {
	Status         string `json:"status"`
	OwnedTargets   int    `json:"owned_targets,omitempty"`
	Fenced         bool   `json:"fenced"`
	SitebufHealthy bool   `json:"sitebuf_healthy"`
	HAScope        string `json:"ha_scope,omitempty"`
}

// CollectorReadyState holds bounded-cardinality readiness fields for /readyz.
// Must never contain high-cardinality or sensitive identifiers (see metrics_test.go).
type CollectorReadyState struct {
	Ready          bool
	OwnedTargets   int
	Fenced         bool
	SitebufHealthy bool
	HAScope        string
}

// CollectorReadyFunc reports whether collectors are ready and the number of owned targets.
type CollectorReadyFunc func() (ready bool, ownedTargets int)

// CollectorReadyStateFunc reports full bounded readiness state for /readyz.
type CollectorReadyStateFunc func() CollectorReadyState

func buildCollectorHealthMux(readyFn CollectorReadyFunc, metrics *collectorMetrics) *http.ServeMux {
	return buildCollectorHealthMuxWithState(func() CollectorReadyState {
		ready := true
		owned := 0
		if readyFn != nil {
			ready, owned = readyFn()
		}
		return CollectorReadyState{
			Ready:          ready,
			OwnedTargets:   owned,
			Fenced:         false,
			SitebufHealthy: true,
		}
	}, metrics)
}

func buildCollectorHealthMuxWithState(stateFn CollectorReadyStateFunc, metrics *collectorMetrics) *http.ServeMux {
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
		st := CollectorReadyState{
			Ready:          true,
			SitebufHealthy: true,
		}
		if stateFn != nil {
			st = stateFn()
		}
		ready := st.Ready && !st.Fenced && st.SitebufHealthy
		w.Header().Set("Content-Type", "application/json")
		if !ready {
			w.WriteHeader(http.StatusServiceUnavailable)
			_ = json.NewEncoder(w).Encode(collectorReadyStatus{
				Status:         "not_ready",
				OwnedTargets:   st.OwnedTargets,
				Fenced:         st.Fenced,
				SitebufHealthy: st.SitebufHealthy,
				HAScope:        st.HAScope,
			})
			return
		}
		w.WriteHeader(http.StatusOK)
		_ = json.NewEncoder(w).Encode(collectorReadyStatus{
			Status:         "ready",
			OwnedTargets:   st.OwnedTargets,
			Fenced:         st.Fenced,
			SitebufHealthy: st.SitebufHealthy,
			HAScope:        st.HAScope,
		})
	})
	if metrics == nil {
		metrics = newCollectorMetrics()
	}
	mux.HandleFunc("/metrics", metrics.ServeMetrics)
	return mux
}
