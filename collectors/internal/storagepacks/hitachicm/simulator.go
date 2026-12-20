package hitachicm

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
)

const (
	// DefaultStorageDeviceID is the simulated Hitachi VSP serial/device ID.
	DefaultStorageDeviceID = "834000123456"
	// DefaultUsername is the read-only monitor username accepted by the simulator.
	DefaultUsername = "monitor"
	// DefaultPassword is the read-only monitor password accepted by the simulator.
	DefaultPassword = "hitachi-ro"
)

// SimulatorOption customizes a Hitachi Configuration Manager Simulator.
type SimulatorOption func(*Simulator)

// WithTLS configures the simulator to serve over HTTPS using httptest.NewTLSServer.
func WithTLS() SimulatorOption {
	return func(s *Simulator) {
		s.useTLS = true
	}
}

// WithStorageDeviceID overrides the simulated storage device ID.
func WithStorageDeviceID(id string) SimulatorOption {
	return func(s *Simulator) {
		if strings.TrimSpace(id) != "" {
			s.storageDeviceID = strings.TrimSpace(id)
		}
	}
}

// WithCredentials overrides the expected Basic Auth username and password for session login.
func WithCredentials(username, password string) SimulatorOption {
	return func(s *Simulator) {
		s.username = username
		s.password = password
	}
}

// Simulator is a faithful httptest-backed Hitachi Configuration Manager REST API simulator.
// It implements per-array Session login/logout, forced 401 expiry for re-auth testing,
// pools (including -1 unlimited sentinel), ports + port detail, host-groups (including default
// empty group 0 and masked 0-LUN group), host-wwns, luns, and ldevs.
type Simulator struct {
	storageDeviceID string
	username        string
	password        string
	useTLS          bool

	server *httptest.Server

	mu                 sync.Mutex
	loginSeq           int
	callCount          int
	force401Remaining  int
	activeTokens       map[string]int
}

// NewSimulator starts a new Hitachi Configuration Manager HTTP(S) test simulator.
func NewSimulator(opts ...SimulatorOption) *Simulator {
	s := &Simulator{
		storageDeviceID: DefaultStorageDeviceID,
		username:        DefaultUsername,
		password:        DefaultPassword,
		activeTokens:    make(map[string]int),
	}
	for _, opt := range opts {
		if opt != nil {
			opt(s)
		}
	}

	mux := http.NewServeMux()
	mux.HandleFunc("/", s.handleRequest)

	if s.useTLS {
		s.server = httptest.NewTLSServer(mux)
	} else {
		s.server = httptest.NewServer(mux)
	}
	return s
}

// URL returns the base URL of the running simulator server.
func (s *Simulator) URL() string {
	return s.server.URL
}

// Client returns an *http.Client configured to trust the simulator (including TLS if enabled).
func (s *Simulator) Client() *http.Client {
	return s.server.Client()
}

// Close shuts down the simulator server.
func (s *Simulator) Close() {
	s.server.Close()
}

// ForceNextUnauthorized causes the next n authenticated GET requests to return HTTP 401
// so callers can test session expiry and re-authentication.
func (s *Simulator) ForceNextUnauthorized(n int) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if n < 0 {
		n = 0
	}
	s.force401Remaining = n
}

// LoginCount returns the number of successful session logins handled.
func (s *Simulator) LoginCount() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.loginSeq
}

// CallCount returns the total number of HTTP requests received by the simulator.
func (s *Simulator) CallCount() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.callCount
}

func (s *Simulator) handleRequest(w http.ResponseWriter, r *http.Request) {
	s.mu.Lock()
	s.callCount++
	s.mu.Unlock()

	prefix := "/ConfigurationManager/v1/objects/storages/" + s.storageDeviceID
	if !strings.HasPrefix(r.URL.Path, prefix) {
		writeJSON(w, http.StatusNotFound, map[string]any{"message": "unknown storage device"})
		return
	}
	sub := strings.TrimPrefix(r.URL.Path, prefix)

	if sub == "/sessions" && r.Method == http.MethodPost {
		s.handleLogin(w, r)
		return
	}
	if strings.HasPrefix(sub, "/sessions/") && r.Method == http.MethodDelete {
		s.handleLogout(w, r, strings.TrimPrefix(sub, "/sessions/"))
		return
	}

	if !s.requireSession(w, r) {
		return
	}

	if r.Method != http.MethodGet {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"message": "read-only simulator"})
		return
	}

	switch {
	case sub == "/pools":
		writeJSON(w, http.StatusOK, map[string]any{"data": s.poolsData()})
	case sub == "/ports":
		writeJSON(w, http.StatusOK, map[string]any{"data": s.portsData()})
	case strings.HasPrefix(sub, "/ports/"):
		portID := strings.TrimPrefix(sub, "/ports/")
		s.handlePortDetail(w, portID)
	case sub == "/host-groups":
		writeJSON(w, http.StatusOK, map[string]any{"data": s.hostGroupsData()})
	case sub == "/host-wwns":
		writeJSON(w, http.StatusOK, map[string]any{"data": s.hostWWNsData()})
	case sub == "/luns":
		writeJSON(w, http.StatusOK, map[string]any{"data": s.lunsData()})
	case strings.HasPrefix(sub, "/ldevs/"):
		ldevID := strings.TrimPrefix(sub, "/ldevs/")
		s.handleLDEVDetail(w, ldevID)
	default:
		writeJSON(w, http.StatusNotFound, map[string]any{"message": "endpoint not found"})
	}
}

func (s *Simulator) handleLogin(w http.ResponseWriter, r *http.Request) {
	user, pass, ok := r.BasicAuth()
	if !ok || user != s.username || pass != s.password {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"message": "invalid credentials"})
		return
	}

	s.mu.Lock()
	s.loginSeq++
	sessionID := 100 + s.loginSeq
	token := fmt.Sprintf("sim-session-token-%d", s.loginSeq)
	s.activeTokens[token] = sessionID
	s.mu.Unlock()

	writeJSON(w, http.StatusOK, map[string]any{
		"sessionId": sessionID,
		"token":     token,
	})
}

func (s *Simulator) handleLogout(w http.ResponseWriter, r *http.Request, _ string) {
	token, ok := parseSessionToken(r.Header.Get("Authorization"))
	if !ok {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"message": "missing session token"})
		return
	}
	s.mu.Lock()
	_, exists := s.activeTokens[token]
	if exists {
		delete(s.activeTokens, token)
	}
	s.mu.Unlock()
	if !exists {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"message": "unknown session"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"status": "closed"})
}

func (s *Simulator) requireSession(w http.ResponseWriter, r *http.Request) bool {
	token, ok := parseSessionToken(r.Header.Get("Authorization"))
	if !ok {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"message": "missing Authorization: Session <token>"})
		return false
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	if _, exists := s.activeTokens[token]; !exists {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"message": "session token invalid"})
		return false
	}
	if s.force401Remaining > 0 {
		s.force401Remaining--
		delete(s.activeTokens, token)
		writeJSON(w, http.StatusUnauthorized, map[string]any{"message": "session expired"})
		return false
	}
	return true
}

func parseSessionToken(header string) (string, bool) {
	const prefix = "Session "
	if !strings.HasPrefix(header, prefix) {
		return "", false
	}
	tok := strings.TrimSpace(strings.TrimPrefix(header, prefix))
	if tok == "" {
		return "", false
	}
	return tok, true
}

func (s *Simulator) poolsData() []map[string]any {
	return []map[string]any{
		{
			"poolId":                    0,
			"poolName":                  "TIER0_NVME_POOL",
			"poolStatus":                "POLN",
			"usedCapacityRate":          62,
			"virtualVolumeCapacityRate": 78,
			"totalPoolCapacity":         104857600,
			"availableVolumeCapacity":   39845888,
		},
		{
			"poolId":                    1,
			"poolName":                  "TIER1_SAS_POOL",
			"poolStatus":                "POLN",
			"usedCapacityRate":          84,
			"virtualVolumeCapacityRate": 112,
			"totalPoolCapacity":         209715200,
			"availableVolumeCapacity":   33554432,
		},
		{
			"poolId":                    2,
			"poolName":                  "ARCHIVE_UNLIMITED_POOL",
			"poolStatus":                "POLN",
			"usedCapacityRate":          35,
			"virtualVolumeCapacityRate": -1,
			"totalPoolCapacity":         419430400,
			"availableVolumeCapacity":   272629760,
		},
	}
}

func (s *Simulator) portsData() []map[string]any {
	return []map[string]any{
		{
			"portId":         "CL1-A",
			"portType":       "FIBRE",
			"portAttributes": []string{"TAR"},
			"portSpeed":      "32G",
			"loopId":         "00",
			"fabricMode":     true,
			"portConnection": "PtoP",
			"wwn":            "50060e8012345600",
		},
		{
			"portId":         "CL1-B",
			"portType":       "FIBRE",
			"portAttributes": []string{"TAR"},
			"portSpeed":      "32G",
			"loopId":         "00",
			"fabricMode":     true,
			"portConnection": "PtoP",
			"wwn":            "50060e8012345601",
		},
		{
			"portId":         "CL2-A",
			"portType":       "FIBRE",
			"portAttributes": []string{"TAR"},
			"portSpeed":      "32G",
			"loopId":         "00",
			"fabricMode":     true,
			"portConnection": "PtoP",
			"wwn":            "50060e8012345610",
		},
		{
			"portId":         "CL2-B",
			"portType":       "FIBRE",
			"portAttributes": []string{"TAR"},
			"portSpeed":      "32G",
			"loopId":         "00",
			"fabricMode":     true,
			"portConnection": "PtoP",
			"wwn":            "50060e8012345611",
		},
	}
}

func (s *Simulator) handlePortDetail(w http.ResponseWriter, portID string) {
	loginsByPort := map[string][]map[string]any{
		"CL1-A": {
			{"hostWwn": "10000090fa111101", "isLoggedIn": true},
			{"hostWwn": "10000090fa111102", "isLoggedIn": true},
			{"hostWwn": "10000090fa222201", "isLoggedIn": true},
			{"hostWwn": "10000090fa222202", "isLoggedIn": false},
		},
		"CL1-B": {
			{"hostWwn": "10000090fa333301", "isLoggedIn": true},
			{"hostWwn": "10000090fa333302", "isLoggedIn": false},
			{"hostWwn": "10000090fa333303", "isLoggedIn": false},
		},
		"CL2-A": {
			{"hostWwn": "10000090fa444401", "isLoggedIn": false},
			{"hostWwn": "10000090fa444402", "isLoggedIn": false},
		},
		"CL2-B": {
			{"hostWwn": "10000090fa555501", "isLoggedIn": true},
			{"hostWwn": "10000090fa555502", "isLoggedIn": true},
		},
	}

	for _, p := range s.portsData() {
		if p["portId"] == portID {
			p["logins"] = loginsByPort[portID]
			writeJSON(w, http.StatusOK, p)
			return
		}
	}
	writeJSON(w, http.StatusNotFound, map[string]any{"message": "port not found"})
}

func (s *Simulator) hostGroupsData() []map[string]any {
	return []map[string]any{
		{
			"portId":          "CL1-A",
			"hostGroupNumber": 0,
			"hostGroupName":   "1A-G00",
			"hostMode":        "STANDARD",
		},
		{
			"portId":          "CL1-A",
			"hostGroupNumber": 1,
			"hostGroupName":   "esxi-cluster-01",
			"hostMode":        "VMWARE_EX",
		},
		{
			"portId":          "CL1-A",
			"hostGroupNumber": 2,
			"hostGroupName":   "oracle-db-01",
			"hostMode":        "LINUX/IRIX",
		},
		{
			"portId":          "CL1-B",
			"hostGroupNumber": 3,
			"hostGroupName":   "sap-app-01",
			"hostMode":        "LINUX/IRIX",
		},
		{
			"portId":          "CL2-A",
			"hostGroupNumber": 4,
			"hostGroupName":   "backup-media-01",
			"hostMode":        "WIN_EX",
		},
		{
			"portId":          "CL2-B",
			"hostGroupNumber": 5,
			"hostGroupName":   "decomm-host-01",
			"hostMode":        "STANDARD",
		},
	}
}

func (s *Simulator) hostWWNsData() []map[string]any {
	return []map[string]any{
		{"portId": "CL1-A", "hostGroupNumber": 1, "hostWwn": "10000090fa111101", "wwnNickname": "esxi01-hba0"},
		{"portId": "CL1-A", "hostGroupNumber": 1, "hostWwn": "10000090fa111102", "wwnNickname": "esxi01-hba1"},
		{"portId": "CL1-A", "hostGroupNumber": 2, "hostWwn": "10000090fa222201", "wwnNickname": "ora01-hba0"},
		{"portId": "CL1-A", "hostGroupNumber": 2, "hostWwn": "10000090fa222202", "wwnNickname": "ora01-hba1"},
		{"portId": "CL1-B", "hostGroupNumber": 3, "hostWwn": "10000090fa333301", "wwnNickname": "sap01-hba0"},
		{"portId": "CL1-B", "hostGroupNumber": 3, "hostWwn": "10000090fa333302", "wwnNickname": "sap01-hba1"},
		{"portId": "CL1-B", "hostGroupNumber": 3, "hostWwn": "10000090fa333303", "wwnNickname": "sap01-hba2"},
		{"portId": "CL2-A", "hostGroupNumber": 4, "hostWwn": "10000090fa444401", "wwnNickname": "bkp01-hba0"},
		{"portId": "CL2-A", "hostGroupNumber": 4, "hostWwn": "10000090fa444402", "wwnNickname": "bkp01-hba1"},
		{"portId": "CL2-B", "hostGroupNumber": 5, "hostWwn": "10000090fa555501", "wwnNickname": "decomm-hba0"},
		{"portId": "CL2-B", "hostGroupNumber": 5, "hostWwn": "10000090fa555502", "wwnNickname": "decomm-hba1"},
	}
}

func (s *Simulator) lunsData() []map[string]any {
	return []map[string]any{
		{"portId": "CL1-A", "hostGroupNumber": 1, "lun": 0, "ldevId": 100},
		{"portId": "CL1-A", "hostGroupNumber": 1, "lun": 1, "ldevId": 101},
		{"portId": "CL1-A", "hostGroupNumber": 2, "lun": 0, "ldevId": 200},
		{"portId": "CL1-B", "hostGroupNumber": 3, "lun": 0, "ldevId": 300},
		{"portId": "CL1-B", "hostGroupNumber": 3, "lun": 1, "ldevId": 301},
		{"portId": "CL2-A", "hostGroupNumber": 4, "lun": 0, "ldevId": 400},
	}
}

func (s *Simulator) handleLDEVDetail(w http.ResponseWriter, ldevID string) {
	ldevs := map[string]map[string]any{
		"100": {"ldevId": 100, "poolId": 0, "byteFormatCapacity": "2.00 T", "blockCapacity": 4294967296, "numOfPorts": 2, "status": "NML", "attributes": []string{"CVS"}},
		"101": {"ldevId": 101, "poolId": 0, "byteFormatCapacity": "2.00 T", "blockCapacity": 4294967296, "numOfPorts": 2, "status": "NML", "attributes": []string{"CVS"}},
		"200": {"ldevId": 200, "poolId": 1, "byteFormatCapacity": "4.00 T", "blockCapacity": 8589934592, "numOfPorts": 1, "status": "NML", "attributes": []string{"CVS"}},
		"300": {"ldevId": 300, "poolId": 1, "byteFormatCapacity": "1.00 T", "blockCapacity": 2147483648, "numOfPorts": 1, "status": "NML", "attributes": []string{"CVS"}},
		"301": {"ldevId": 301, "poolId": 1, "byteFormatCapacity": "1.00 T", "blockCapacity": 2147483648, "numOfPorts": 1, "status": "NML", "attributes": []string{"CVS"}},
		"400": {"ldevId": 400, "poolId": 2, "byteFormatCapacity": "8.00 T", "blockCapacity": 17179869184, "numOfPorts": 1, "status": "NML", "attributes": []string{"CVS"}},
	}
	if d, ok := ldevs[ldevID]; ok {
		writeJSON(w, http.StatusOK, d)
		return
	}
	writeJSON(w, http.StatusNotFound, map[string]any{"message": "ldev not found"})
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}
