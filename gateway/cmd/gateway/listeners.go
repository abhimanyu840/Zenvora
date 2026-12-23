package main

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"strings"

	"github.com/abhimanyu840/Zenvora/gateway/internal/auth"
	"github.com/abhimanyu840/Zenvora/gateway/internal/jsoningest"
	"github.com/abhimanyu840/Zenvora/gateway/internal/live"
	"github.com/abhimanyu840/Zenvora/gateway/internal/otlp"
	"github.com/abhimanyu840/Zenvora/gateway/internal/promwrite"
	"google.golang.org/grpc"
)

// GatewayProfile selects which listener surfaces a gateway process exposes.
type GatewayProfile string

const (
	// ProfileAll runs agent mTLS gRPC, OTLP gRPC, HTTP ingest, and live SSE.
	ProfileAll GatewayProfile = "all"
	// ProfileAgent runs only the native agent mTLS gRPC listener (:9443).
	ProfileAgent GatewayProfile = "agent"
	// ProfileOTLP runs only OTLP gRPC (:4317) and OTLP HTTP (:4318).
	ProfileOTLP GatewayProfile = "otlp"
	// ProfilePromWrite runs only Prometheus remote-write HTTP (:4318 by default).
	ProfilePromWrite GatewayProfile = "promwrite"
	// ProfileJSON runs only Universal JSON push HTTP (:4318 by default).
	ProfileJSON GatewayProfile = "json"
	// ProfileIngest is a deprecated legacy alias enabling otlp + promwrite + json.
	ProfileIngest GatewayProfile = "ingest"
	// ProfileLive runs only the live SSE HTTP listener (:4318 by default).
	ProfileLive GatewayProfile = "live"
)

// isDeprecatedAlias reports whether p is a deprecated legacy profile alias.
func isDeprecatedAlias(p GatewayProfile) bool {
	return p == ProfileIngest
}

// parseGatewayProfile parses ZENVORA_GATEWAY_PROFILE (case-insensitive).
// An empty string defaults to ProfileAll; any unrecognized value returns an error.
func parseGatewayProfile(raw string) (GatewayProfile, error) {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "", string(ProfileAll):
		return ProfileAll, nil
	case string(ProfileAgent):
		return ProfileAgent, nil
	case string(ProfileOTLP):
		return ProfileOTLP, nil
	case string(ProfilePromWrite):
		return ProfilePromWrite, nil
	case string(ProfileJSON):
		return ProfileJSON, nil
	case string(ProfileIngest):
		return ProfileIngest, nil
	case string(ProfileLive):
		return ProfileLive, nil
	default:
		return "", fmt.Errorf("invalid ZENVORA_GATEWAY_PROFILE %q: expected one of all, agent, otlp, promwrite, json, live, ingest", raw)
	}
}

type listenerConfig struct {
	listenAddr        string
	otlpGRPCAddr      string
	otlpHTTPAddr      string
	promwriteHTTPAddr string
	jsonHTTPAddr      string
	liveHTTPAddr      string
	profile           GatewayProfile
	otlpTLSEnabled    bool
}

func (c listenerConfig) enableAgent() bool {
	return c.profile == ProfileAll || c.profile == ProfileAgent
}

func (c listenerConfig) enableOTLP() bool {
	return c.profile == ProfileAll || c.profile == ProfileIngest || c.profile == ProfileOTLP
}

func (c listenerConfig) enablePromWrite() bool {
	return c.profile == ProfileAll || c.profile == ProfileIngest || c.profile == ProfilePromWrite
}

func (c listenerConfig) enableJSON() bool {
	return c.profile == ProfileAll || c.profile == ProfileIngest || c.profile == ProfileJSON
}

func (c listenerConfig) enableLive() bool {
	return c.profile == ProfileAll || c.profile == ProfileLive
}

func (c listenerConfig) enableAnySink() bool {
	return c.enableAgent() || c.enableOTLP() || c.enablePromWrite() || c.enableJSON()
}

func (c listenerConfig) enableAnyPostgres() bool {
	return c.enableOTLP() || c.enablePromWrite() || c.enableJSON() || c.enableLive()
}

func (c listenerConfig) useCombinedHTTP() bool {
	return c.profile == ProfileAll && c.promwriteHTTPAddr == "" && c.jsonHTTPAddr == "" && c.liveHTTPAddr == ""
}

func (c listenerConfig) resolvedPromWriteHTTPAddr() string {
	if c.promwriteHTTPAddr != "" {
		return c.promwriteHTTPAddr
	}
	return c.otlpHTTPAddr
}

func (c listenerConfig) resolvedJSONHTTPAddr() string {
	if c.jsonHTTPAddr != "" {
		return c.jsonHTTPAddr
	}
	return c.otlpHTTPAddr
}

func (c listenerConfig) resolvedLiveHTTPAddr() string {
	if c.liveHTTPAddr != "" {
		return c.liveHTTPAddr
	}
	return c.otlpHTTPAddr
}

// ReadinessChecker reports the standardized readiness state ("ready", "degraded",
// or "not_ready") and any failing dependency names without self-monitoring recursion.
type ReadinessChecker func(ctx context.Context) (status string, failing []string)

// readyStatus represents the bounded, secret-free /readyz payload.
type readyStatus struct {
	Status       string   `json:"status"`
	QueueBackend string   `json:"queue_backend,omitempty"`
	Failing      []string `json:"failing,omitempty"`
}

func writeReadyzResponse(w http.ResponseWriter, status, queueBackend string, failing []string) {
	w.Header().Set("Content-Type", "application/json")
	switch strings.ToLower(strings.TrimSpace(status)) {
	case "", "ready", "healthy":
		w.WriteHeader(http.StatusOK)
		_ = json.NewEncoder(w).Encode(readyStatus{
			Status:       "ready",
			QueueBackend: queueBackend,
		})
	case "degraded":
		w.WriteHeader(http.StatusOK)
		_ = json.NewEncoder(w).Encode(readyStatus{
			Status:       "degraded",
			QueueBackend: queueBackend,
			Failing:      failing,
		})
	default:
		w.WriteHeader(http.StatusServiceUnavailable)
		_ = json.NewEncoder(w).Encode(readyStatus{
			Status:       "not_ready",
			QueueBackend: queueBackend,
			Failing:      failing,
		})
	}
}

func registerHealthz(mux *http.ServeMux) {
	mux.HandleFunc("/healthz", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"status":"ok"}`))
	})
}

// registerReadyz mounts GET /readyz using a non-recursive ReadinessChecker.
// Returns 200 {"status":"ready"}, 200 {"status":"degraded","failing":[...]},
// or 503 {"status":"not_ready","failing":[...]}. Nil checker defaults to ready.
func registerReadyz(mux *http.ServeMux, checker ReadinessChecker) {
	mux.HandleFunc("/readyz", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		status := "ready"
		var failing []string
		if checker != nil {
			status, failing = checker(r.Context())
		}
		writeReadyzResponse(w, status, "", failing)
	})
}

// buildOTLPHTTPMuxWithObs mounts only OTLP HTTP routes and observability endpoints.
func buildOTLPHTTPMuxWithObs(otlpSrv *otlp.Server, readyFn ReadyFunc, metrics *gatewayMetrics) *http.ServeMux {
	mux := http.NewServeMux()
	if otlpSrv != nil {
		otlpSrv.RegisterHTTP(mux)
	}
	registerObservability(mux, readyFn, metrics)
	return mux
}

// buildPromWriteHTTPMuxWithObs mounts only Prometheus remote-write HTTP routes and observability endpoints.
func buildPromWriteHTTPMuxWithObs(promHandler *promwrite.Handler, readyFn ReadyFunc, metrics *gatewayMetrics) *http.ServeMux {
	mux := http.NewServeMux()
	if promHandler != nil {
		promHandler.RegisterHTTP(mux)
	}
	registerObservability(mux, readyFn, metrics)
	return mux
}

// buildJSONHTTPMuxWithObs mounts only Universal JSON push HTTP routes and observability endpoints.
func buildJSONHTTPMuxWithObs(jsonHandler *jsoningest.Handler, readyFn ReadyFunc, metrics *gatewayMetrics) *http.ServeMux {
	mux := http.NewServeMux()
	if jsonHandler != nil {
		jsonHandler.RegisterHTTP(mux)
	}
	registerObservability(mux, readyFn, metrics)
	return mux
}

// buildIngestHTTPMux mounts only HTTP telemetry ingest routes and observability endpoints.
func buildIngestHTTPMux(otlpSrv *otlp.Server, promHandler *promwrite.Handler, jsonHandler *jsoningest.Handler) *http.ServeMux {
	return buildIngestHTTPMuxWithObs(otlpSrv, promHandler, jsonHandler, nil, nil)
}

func buildIngestHTTPMuxWithObs(otlpSrv *otlp.Server, promHandler *promwrite.Handler, jsonHandler *jsoningest.Handler, readyFn ReadyFunc, metrics *gatewayMetrics) *http.ServeMux {
	mux := http.NewServeMux()
	if otlpSrv != nil {
		otlpSrv.RegisterHTTP(mux)
	}
	if promHandler != nil {
		promHandler.RegisterHTTP(mux)
	}
	if jsonHandler != nil {
		jsonHandler.RegisterHTTP(mux)
	}
	registerObservability(mux, readyFn, metrics)
	return mux
}

// buildLiveHTTPMux mounts only the live SSE stream route and observability endpoints.
func buildLiveHTTPMux(liveHub *live.Hub, dualAuth *auth.DualAuthenticator) *http.ServeMux {
	return buildLiveHTTPMuxWithObs(liveHub, dualAuth, nil, nil)
}

func buildLiveHTTPMuxWithObs(liveHub *live.Hub, dualAuth *auth.DualAuthenticator, readyFn ReadyFunc, metrics *gatewayMetrics) *http.ServeMux {
	mux := http.NewServeMux()
	if liveHub != nil {
		liveHub.RegisterHTTP(mux, dualAuth)
	}
	registerObservability(mux, readyFn, metrics)
	return mux
}

// buildCombinedHTTPMux mounts both ingest and live SSE routes for single-listener dev mode.
func buildCombinedHTTPMux(
	otlpSrv *otlp.Server,
	promHandler *promwrite.Handler,
	jsonHandler *jsoningest.Handler,
	liveHub *live.Hub,
	dualAuth *auth.DualAuthenticator,
) *http.ServeMux {
	return buildCombinedHTTPMuxWithObs(otlpSrv, promHandler, jsonHandler, liveHub, dualAuth, nil, nil)
}

func buildCombinedHTTPMuxWithObs(
	otlpSrv *otlp.Server,
	promHandler *promwrite.Handler,
	jsonHandler *jsoningest.Handler,
	liveHub *live.Hub,
	dualAuth *auth.DualAuthenticator,
	readyFn ReadyFunc,
	metrics *gatewayMetrics,
) *http.ServeMux {
	mux := buildIngestHTTPMuxWithObs(otlpSrv, promHandler, jsonHandler, readyFn, metrics)
	if liveHub != nil {
		liveHub.RegisterHTTP(mux, dualAuth)
	}
	return mux
}

type httpListenerSpec struct {
	addr  string
	label string
	mux   *http.ServeMux
}

// buildHTTPListenerSpecs returns the non-colliding HTTP server specs for lcfg.
func buildHTTPListenerSpecs(
	lcfg listenerConfig,
	otlpSrv *otlp.Server,
	promHandler *promwrite.Handler,
	jsonHandler *jsoningest.Handler,
	liveHub *live.Hub,
	dualAuth *auth.DualAuthenticator,
	readyFn ReadyFunc,
	metrics *gatewayMetrics,
) []httpListenerSpec {
	switch lcfg.profile {
	case ProfileAgent:
		return nil
	case ProfileOTLP:
		return []httpListenerSpec{{
			addr:  lcfg.otlpHTTPAddr,
			label: "gateway OTLP HTTP",
			mux:   buildOTLPHTTPMuxWithObs(otlpSrv, readyFn, metrics),
		}}
	case ProfilePromWrite:
		return []httpListenerSpec{{
			addr:  lcfg.resolvedPromWriteHTTPAddr(),
			label: "gateway Prometheus remote-write HTTP",
			mux:   buildPromWriteHTTPMuxWithObs(promHandler, readyFn, metrics),
		}}
	case ProfileJSON:
		return []httpListenerSpec{{
			addr:  lcfg.resolvedJSONHTTPAddr(),
			label: "gateway Universal JSON HTTP",
			mux:   buildJSONHTTPMuxWithObs(jsonHandler, readyFn, metrics),
		}}
	case ProfileLive:
		return []httpListenerSpec{{
			addr:  lcfg.resolvedLiveHTTPAddr(),
			label: "gateway live SSE HTTP",
			mux:   buildLiveHTTPMuxWithObs(liveHub, dualAuth, readyFn, metrics),
		}}
	case ProfileIngest:
		if lcfg.promwriteHTTPAddr == "" && lcfg.jsonHTTPAddr == "" {
			return []httpListenerSpec{{
				addr:  lcfg.otlpHTTPAddr,
				label: "gateway ingest HTTP",
				mux:   buildIngestHTTPMuxWithObs(otlpSrv, promHandler, jsonHandler, readyFn, metrics),
			}}
		}
	case ProfileAll:
		if lcfg.useCombinedHTTP() {
			return []httpListenerSpec{{
				addr:  lcfg.otlpHTTPAddr,
				label: "gateway OTLP HTTP + Prometheus remote-write + Universal JSON + live SSE",
				mux:   buildCombinedHTTPMuxWithObs(otlpSrv, promHandler, jsonHandler, liveHub, dualAuth, readyFn, metrics),
			}}
		}
	}

	// Split-override mode for ProfileAll or ProfileIngest: group surfaces by resolved address
	// so partial overrides (e.g. only ZENVORA_LIVE_HTTP_LISTEN=:4319) never collide on :4318.
	type grouped struct {
		addr   string
		labels []string
		mux    *http.ServeMux
	}
	var order []*grouped
	byAddr := make(map[string]*grouped)
	getGroup := func(addr string) *grouped {
		if g, ok := byAddr[addr]; ok {
			return g
		}
		g := &grouped{addr: addr, mux: http.NewServeMux()}
		registerObservability(g.mux, readyFn, metrics)
		byAddr[addr] = g
		order = append(order, g)
		return g
	}
	if lcfg.enableOTLP() && otlpSrv != nil {
		g := getGroup(lcfg.otlpHTTPAddr)
		otlpSrv.RegisterHTTP(g.mux)
		g.labels = append(g.labels, "OTLP HTTP")
	}
	if lcfg.enablePromWrite() && promHandler != nil {
		g := getGroup(lcfg.resolvedPromWriteHTTPAddr())
		promHandler.RegisterHTTP(g.mux)
		g.labels = append(g.labels, "Prometheus remote-write")
	}
	if lcfg.enableJSON() && jsonHandler != nil {
		g := getGroup(lcfg.resolvedJSONHTTPAddr())
		jsonHandler.RegisterHTTP(g.mux)
		g.labels = append(g.labels, "Universal JSON")
	}
	if lcfg.enableLive() && liveHub != nil {
		g := getGroup(lcfg.resolvedLiveHTTPAddr())
		liveHub.RegisterHTTP(g.mux, dualAuth)
		g.labels = append(g.labels, "live SSE")
	}
	specs := make([]httpListenerSpec, 0, len(order))
	for _, g := range order {
		specs = append(specs, httpListenerSpec{
			addr:  g.addr,
			label: "gateway " + strings.Join(g.labels, " + "),
			mux:   g.mux,
		})
	}
	return specs
}

func shutdownServers(ctx context.Context, grpcServers []*grpc.Server, httpServers []*http.Server) {
	for _, srv := range grpcServers {
		if srv != nil {
			srv.GracefulStop()
		}
	}
	for _, srv := range httpServers {
		if srv == nil {
			continue
		}
		if err := srv.Shutdown(ctx); err != nil {
			log.Printf("http server (%s) shutdown error: %v", srv.Addr, err)
		}
	}
}
