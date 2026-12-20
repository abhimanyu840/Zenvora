package storageprofile

import (
	"fmt"
	"net/url"
	"regexp"
	"strings"
)

const (
	// APIVersion is the required apiVersion for v1 storage profile packs.
	APIVersion = "zenvora/storage-profile/v1"

	// Engine-enforced hard budget ceilings matching storage-profile.v1.schema.json.
	MaxCallsCeiling   = 5000
	MaxSecondsCeiling = 300
	MaxFanoutCeiling  = 128
	MaxPagesCeiling   = 100
	MaxBytesCeiling   = 16777216 // 16 MiB
)

var (
	packIDRe = regexp.MustCompile(`^[a-z0-9][a-z0-9-]*$`)
	stepIDRe = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]*$`)

	validSourceLevels = map[string]bool{
		"array":   true,
		"manager": true,
	}
	validStatuses = map[string]bool{
		"experimental": true,
		"supported":    true,
		"deprecated":   true,
	}
	validAuthTypes = map[string]bool{
		"none":                      true,
		"basic":                     true,
		"bearer_static":             true,
		"session_login":             true,
		"oauth2_client_credentials": true,
		"client_cert":               true,
	}
	validLoginMethods = map[string]bool{
		"GET":  true,
		"POST": true,
	}
	validAllowlistMethods = map[string]bool{
		"GET":  true,
		"POST": true,
		"HEAD": true,
	}
	validLogoutMethods = map[string]bool{
		"DELETE": true,
		"POST":   true,
	}
	validPaginationTypes = map[string]bool{
		"none":       true,
		"offset":     true,
		"cursor":     true,
		"next_link":  true,
		"page_token": true,
	}
	validStepTypes = map[string]bool{
		"request":   true,
		"paginate":  true,
		"foreach":   true,
		"async_job": true,
		"join":      true,
		"map":       true,
		"derive":    true,
		"emit":      true,
	}
	validEmitKinds = map[string]bool{
		"array":        true,
		"pool":         true,
		"port":         true,
		"access_group": true,
		"initiator":    true,
		"volume":       true,
		"mapping":      true,
		"path":         true,
		"metric":       true,
		"health":       true,
	}
)

// ProfilePack represents a zenvora/storage-profile/v1 declarative profile pack.
type ProfilePack struct {
	APIVersion  string            `json:"apiVersion" yaml:"apiVersion"`
	ID          string            `json:"id" yaml:"id"`
	Vendor      string            `json:"vendor" yaml:"vendor"`
	Product     string            `json:"product" yaml:"product"`
	Description string            `json:"description,omitempty" yaml:"description,omitempty"`
	SourceLevel string            `json:"source_level" yaml:"source_level"`
	Status      string            `json:"status" yaml:"status"`
	MinVersion  string            `json:"min_version,omitempty" yaml:"min_version,omitempty"`
	MaxVersion  string            `json:"max_version,omitempty" yaml:"max_version,omitempty"`
	Headers     map[string]string `json:"headers,omitempty" yaml:"headers,omitempty"`
	Auth        AuthSpec          `json:"auth" yaml:"auth"`
	Allowlist   []AllowlistEntry  `json:"allowlist" yaml:"allowlist"`
	Budgets     Budgets           `json:"budgets" yaml:"budgets"`
	Pagination  *PaginationSpec   `json:"pagination,omitempty" yaml:"pagination,omitempty"`
	Pipeline    []PipelineStep    `json:"pipeline" yaml:"pipeline"`
	HealthRules string            `json:"health_rules,omitempty" yaml:"health_rules,omitempty"`
}

// AuthSpec describes authentication behavior for a storage profile pack.
type AuthSpec struct {
	Type         string            `json:"type" yaml:"type"`
	Login        *LoginSpec        `json:"login,omitempty" yaml:"login,omitempty"`
	OAuth2       *OAuth2Spec       `json:"oauth2,omitempty" yaml:"oauth2,omitempty"`
	Extract      *ExtractSpec      `json:"extract,omitempty" yaml:"extract,omitempty"`
	Apply        *ApplySpec        `json:"apply,omitempty" yaml:"apply,omitempty"`
	ReloginOn    []int             `json:"relogin_on,omitempty" yaml:"relogin_on,omitempty"`
	Logout       *LogoutSpec       `json:"logout,omitempty" yaml:"logout,omitempty"`
	VersionProbe *VersionProbeSpec `json:"version_probe,omitempty" yaml:"version_probe,omitempty"`
}

// LoginSpec describes the login endpoint used for session_login authentication.
type LoginSpec struct {
	Method      string            `json:"method" yaml:"method"`
	Path        string            `json:"path" yaml:"path"`
	Credentials string            `json:"credentials,omitempty" yaml:"credentials,omitempty"`
	Body        map[string]any    `json:"body,omitempty" yaml:"body,omitempty"`
	Headers     map[string]string `json:"headers,omitempty" yaml:"headers,omitempty"`
}

// OAuth2Spec describes oauth2_client_credentials token exchange settings.
type OAuth2Spec struct {
	Method    string `json:"method" yaml:"method"`
	TokenPath string `json:"token_path" yaml:"token_path"`
	Scope     string `json:"scope,omitempty" yaml:"scope,omitempty"`
}

// ExtractSpec describes how session/CSRF tokens and TTL are extracted from auth responses.
type ExtractSpec struct {
	Token         *TokenExtract `json:"token,omitempty" yaml:"token,omitempty"`
	CSRF          *CSRFExtract  `json:"csrf,omitempty" yaml:"csrf,omitempty"`
	ExpiresInPath string        `json:"expires_in_path,omitempty" yaml:"expires_in_path,omitempty"`
}

// TokenExtract specifies where to read an auth token from a login response.
type TokenExtract struct {
	From   string `json:"from" yaml:"from"`
	Path   string `json:"path,omitempty" yaml:"path,omitempty"`
	Header string `json:"header,omitempty" yaml:"header,omitempty"`
}

// CSRFExtract specifies where to read a CSRF token and optionally which header echoes it.
type CSRFExtract struct {
	From       string `json:"from" yaml:"from"`
	Path       string `json:"path,omitempty" yaml:"path,omitempty"`
	Header     string `json:"header,omitempty" yaml:"header,omitempty"`
	EchoHeader string `json:"echo_header,omitempty" yaml:"echo_header,omitempty"`
}

// ApplySpec describes how authenticated session material is attached to outbound requests.
type ApplySpec struct {
	Header         string `json:"header,omitempty" yaml:"header,omitempty"`
	Scheme         string `json:"scheme,omitempty" yaml:"scheme,omitempty"`
	CookieJar      bool   `json:"cookie_jar,omitempty" yaml:"cookie_jar,omitempty"`
	CSRFEchoHeader string `json:"csrf_echo_header,omitempty" yaml:"csrf_echo_header,omitempty"`
}

// LogoutSpec describes an optional lifecycle-only logout endpoint.
type LogoutSpec struct {
	Method string `json:"method" yaml:"method"`
	Path   string `json:"path" yaml:"path"`
}

// VersionProbeSpec describes an optional GET endpoint for detecting firmware/API version.
type VersionProbeSpec struct {
	Method      string `json:"method" yaml:"method"`
	Path        string `json:"path" yaml:"path"`
	VersionPath string `json:"version_path" yaml:"version_path"`
}

// AllowlistEntry permits a single read-only HTTP operation.
type AllowlistEntry struct {
	Method    string `json:"method" yaml:"method"`
	Path      string `json:"path" yaml:"path"`
	Reads     bool   `json:"reads" yaml:"reads"`
	Rationale string `json:"rationale,omitempty" yaml:"rationale,omitempty"`
}

// Budgets enforces per-poll resource ceilings.
type Budgets struct {
	MaxCalls   int `json:"max_calls" yaml:"max_calls"`
	MaxSeconds int `json:"max_seconds" yaml:"max_seconds"`
	MaxFanout  int `json:"max_fanout" yaml:"max_fanout"`
	MaxPages   int `json:"max_pages" yaml:"max_pages"`
	MaxBytes   int `json:"max_bytes" yaml:"max_bytes"`
}

// PaginationSpec describes pagination behavior.
type PaginationSpec struct {
	Type           string `json:"type" yaml:"type"`
	LimitParam     string `json:"limit_param,omitempty" yaml:"limit_param,omitempty"`
	OffsetParam    string `json:"offset_param,omitempty" yaml:"offset_param,omitempty"`
	CursorParam    string `json:"cursor_param,omitempty" yaml:"cursor_param,omitempty"`
	CursorPath     string `json:"cursor_path,omitempty" yaml:"cursor_path,omitempty"`
	NextPath       string `json:"next_path,omitempty" yaml:"next_path,omitempty"`
	PageTokenParam string `json:"page_token_param,omitempty" yaml:"page_token_param,omitempty"`
	PageTokenPath  string `json:"page_token_path,omitempty" yaml:"page_token_path,omitempty"`
	MaxPages       int    `json:"max_pages,omitempty" yaml:"max_pages,omitempty"`
}

// HTTPRequest describes an outbound HTTP call inside a pipeline step.
type HTTPRequest struct {
	Method  string            `json:"method" yaml:"method"`
	Path    string            `json:"path" yaml:"path"`
	Query   map[string]any    `json:"query,omitempty" yaml:"query,omitempty"`
	Headers map[string]string `json:"headers,omitempty" yaml:"headers,omitempty"`
	Body    map[string]any    `json:"body,omitempty" yaml:"body,omitempty"`
}

// AsyncJobSpec defines the HTTP operations for an async_job pipeline step.
type AsyncJobSpec struct {
	Submit     *HTTPRequest `json:"submit" yaml:"submit"`
	Status     *HTTPRequest `json:"status" yaml:"status"`
	Result     *HTTPRequest `json:"result" yaml:"result"`
	Abort      *HTTPRequest `json:"abort,omitempty" yaml:"abort,omitempty"`
	JobIDPath  string       `json:"job_id_path,omitempty" yaml:"job_id_path,omitempty"`
	StatusPath string       `json:"status_path,omitempty" yaml:"status_path,omitempty"`
	DoneValues []string     `json:"done_values,omitempty" yaml:"done_values,omitempty"`
}

// EmitSpec defines the entity/metric/health kind emitted by an emit step.
type EmitSpec struct {
	Kind string `json:"kind" yaml:"kind"`
	Map  string `json:"map,omitempty" yaml:"map,omitempty"`
}

// PipelineStep represents a single step in a storage profile pipeline.
type PipelineStep struct {
	ID        string          `json:"id" yaml:"id"`
	Type      string          `json:"type" yaml:"type"`
	Request   *HTTPRequest    `json:"request,omitempty" yaml:"request,omitempty"`
	Paginate  *PaginationSpec `json:"paginate,omitempty" yaml:"paginate,omitempty"`
	From      string          `json:"from,omitempty" yaml:"from,omitempty"`
	ItemsPath string          `json:"items_path,omitempty" yaml:"items_path,omitempty"`
	MaxFanout int             `json:"max_fanout,omitempty" yaml:"max_fanout,omitempty"`
	AsyncJob  *AsyncJobSpec   `json:"async_job,omitempty" yaml:"async_job,omitempty"`
	Join      []string        `json:"join,omitempty" yaml:"join,omitempty"`
	On        []string        `json:"on,omitempty" yaml:"on,omitempty"`
	Map       string          `json:"map,omitempty" yaml:"map,omitempty"`
	Derive    string          `json:"derive,omitempty" yaml:"derive,omitempty"`
	Emit      *EmitSpec       `json:"emit,omitempty" yaml:"emit,omitempty"`
}

// Validate checks structural validity, required fields, budget ceilings, allowed step types,
// explicit auth.login.method, and allowlist coverage for every pipeline HTTP call.
func (p *ProfilePack) Validate() error {
	if p == nil {
		return fmt.Errorf("storageprofile: profile pack is nil")
	}
	if p.APIVersion != APIVersion {
		return fmt.Errorf("storageprofile: apiVersion must be %q, got %q", APIVersion, p.APIVersion)
	}
	if !packIDRe.MatchString(p.ID) {
		return fmt.Errorf("storageprofile: invalid id %q", p.ID)
	}
	if strings.TrimSpace(p.Vendor) == "" {
		return fmt.Errorf("storageprofile: vendor is required")
	}
	if strings.TrimSpace(p.Product) == "" {
		return fmt.Errorf("storageprofile: product is required")
	}
	if !validSourceLevels[p.SourceLevel] {
		return fmt.Errorf("storageprofile: invalid source_level %q", p.SourceLevel)
	}
	if !validStatuses[p.Status] {
		return fmt.Errorf("storageprofile: invalid status %q", p.Status)
	}

	if err := validateAuth(p.Auth); err != nil {
		return err
	}
	if err := validateAllowlist(p.Allowlist); err != nil {
		return err
	}
	if err := validateBudgets(p.Budgets); err != nil {
		return err
	}
	if p.Pagination != nil {
		if err := validatePagination(p.Pagination); err != nil {
			return err
		}
	}
	if len(p.Pipeline) == 0 {
		return fmt.Errorf("storageprofile: pipeline must contain at least one step")
	}

	seenIDs := make(map[string]bool, len(p.Pipeline))
	for i, step := range p.Pipeline {
		if !stepIDRe.MatchString(step.ID) {
			return fmt.Errorf("storageprofile: pipeline[%d]: invalid id %q", i, step.ID)
		}
		if seenIDs[step.ID] {
			return fmt.Errorf("storageprofile: pipeline[%d]: duplicate step id %q", i, step.ID)
		}
		seenIDs[step.ID] = true

		if !validStepTypes[step.Type] {
			return fmt.Errorf("storageprofile: pipeline[%d] (%s): invalid step type %q", i, step.ID, step.Type)
		}
		if step.MaxFanout != 0 && (step.MaxFanout < 1 || step.MaxFanout > MaxFanoutCeiling) {
			return fmt.Errorf("storageprofile: pipeline[%d] (%s): max_fanout %d outside [1, %d]", i, step.ID, step.MaxFanout, MaxFanoutCeiling)
		}
		if step.Paginate != nil {
			if err := validatePagination(step.Paginate); err != nil {
				return fmt.Errorf("storageprofile: pipeline[%d] (%s): %w", i, step.ID, err)
			}
		}

		switch step.Type {
		case "request":
			if step.Request == nil {
				return fmt.Errorf("storageprofile: pipeline[%d] (%s): request step requires request field", i, step.ID)
			}
			if !p.Permits(step.Request.Method, step.Request.Path) {
				return fmt.Errorf("storageprofile: pipeline[%d] (%s): request %s %s not permitted by allowlist", i, step.ID, step.Request.Method, step.Request.Path)
			}
		case "foreach":
			if strings.TrimSpace(step.From) == "" {
				return fmt.Errorf("storageprofile: pipeline[%d] (%s): foreach step requires from field", i, step.ID)
			}
			if step.Request == nil {
				return fmt.Errorf("storageprofile: pipeline[%d] (%s): foreach step requires request field", i, step.ID)
			}
			if !p.Permits(step.Request.Method, step.Request.Path) {
				return fmt.Errorf("storageprofile: pipeline[%d] (%s): foreach request %s %s not permitted by allowlist", i, step.ID, step.Request.Method, step.Request.Path)
			}
		case "async_job":
			if step.AsyncJob == nil {
				return fmt.Errorf("storageprofile: pipeline[%d] (%s): async_job step requires async_job field", i, step.ID)
			}
			for name, req := range map[string]*HTTPRequest{
				"submit": step.AsyncJob.Submit,
				"status": step.AsyncJob.Status,
				"result": step.AsyncJob.Result,
			} {
				if req == nil {
					return fmt.Errorf("storageprofile: pipeline[%d] (%s): async_job.%s is required", i, step.ID, name)
				}
				if !p.Permits(req.Method, req.Path) {
					return fmt.Errorf("storageprofile: pipeline[%d] (%s): async_job.%s %s %s not permitted by allowlist", i, step.ID, name, req.Method, req.Path)
				}
			}
			if step.AsyncJob.Abort != nil && !p.Permits(step.AsyncJob.Abort.Method, step.AsyncJob.Abort.Path) {
				return fmt.Errorf("storageprofile: pipeline[%d] (%s): async_job.abort %s %s not permitted by allowlist", i, step.ID, step.AsyncJob.Abort.Method, step.AsyncJob.Abort.Path)
			}
		case "join":
			if len(step.Join) < 2 {
				return fmt.Errorf("storageprofile: pipeline[%d] (%s): join step requires at least 2 inputs", i, step.ID)
			}
		case "emit":
			if step.Emit == nil || !validEmitKinds[step.Emit.Kind] {
				return fmt.Errorf("storageprofile: pipeline[%d] (%s): emit step requires a valid emit.kind", i, step.ID)
			}
		}
	}
	return nil
}

func validateAuth(a AuthSpec) error {
	if !validAuthTypes[a.Type] {
		return fmt.Errorf("storageprofile: invalid auth.type %q", a.Type)
	}
	if a.Type == "session_login" {
		if a.Login == nil {
			return fmt.Errorf("storageprofile: auth.login is required for session_login")
		}
		if !validLoginMethods[strings.ToUpper(strings.TrimSpace(a.Login.Method))] {
			return fmt.Errorf("storageprofile: auth.login.method must be GET or POST, got %q", a.Login.Method)
		}
		if !isSafeAbsolutePath(a.Login.Path) {
			return fmt.Errorf("storageprofile: invalid auth.login.path %q", a.Login.Path)
		}
	}
	if a.Type == "oauth2_client_credentials" {
		if a.OAuth2 == nil {
			return fmt.Errorf("storageprofile: auth.oauth2 is required for oauth2_client_credentials")
		}
		if strings.ToUpper(strings.TrimSpace(a.OAuth2.Method)) != "POST" {
			return fmt.Errorf("storageprofile: auth.oauth2.method must be POST, got %q", a.OAuth2.Method)
		}
		if !isSafeAbsolutePath(a.OAuth2.TokenPath) {
			return fmt.Errorf("storageprofile: invalid auth.oauth2.token_path %q", a.OAuth2.TokenPath)
		}
	}
	if a.Logout != nil {
		if !validLogoutMethods[strings.ToUpper(strings.TrimSpace(a.Logout.Method))] {
			return fmt.Errorf("storageprofile: auth.logout.method must be DELETE or POST, got %q", a.Logout.Method)
		}
		if !isSafeAbsolutePath(a.Logout.Path) {
			return fmt.Errorf("storageprofile: invalid auth.logout.path %q", a.Logout.Path)
		}
	}
	if a.VersionProbe != nil {
		if strings.ToUpper(strings.TrimSpace(a.VersionProbe.Method)) != "GET" {
			return fmt.Errorf("storageprofile: auth.version_probe.method must be GET, got %q", a.VersionProbe.Method)
		}
		if !isSafeAbsolutePath(a.VersionProbe.Path) {
			return fmt.Errorf("storageprofile: invalid auth.version_probe.path %q", a.VersionProbe.Path)
		}
		if strings.TrimSpace(a.VersionProbe.VersionPath) == "" {
			return fmt.Errorf("storageprofile: auth.version_probe.version_path is required")
		}
	}
	return nil
}

func validateAllowlist(entries []AllowlistEntry) error {
	if len(entries) == 0 {
		return fmt.Errorf("storageprofile: allowlist must contain at least one entry")
	}
	for i, e := range entries {
		method := strings.ToUpper(strings.TrimSpace(e.Method))
		if !validAllowlistMethods[method] {
			return fmt.Errorf("storageprofile: allowlist[%d]: disallowed method %q", i, e.Method)
		}
		if !isSafeAbsolutePath(e.Path) {
			return fmt.Errorf("storageprofile: allowlist[%d]: invalid path %q", i, e.Path)
		}
		if !e.Reads {
			return fmt.Errorf("storageprofile: allowlist[%d] (%s %s): reads must be true", i, method, e.Path)
		}
	}
	return nil
}

func validateBudgets(b Budgets) error {
	if b.MaxCalls < 1 || b.MaxCalls > MaxCallsCeiling {
		return fmt.Errorf("storageprofile: budgets.max_calls %d outside [1, %d]", b.MaxCalls, MaxCallsCeiling)
	}
	if b.MaxSeconds < 1 || b.MaxSeconds > MaxSecondsCeiling {
		return fmt.Errorf("storageprofile: budgets.max_seconds %d outside [1, %d]", b.MaxSeconds, MaxSecondsCeiling)
	}
	if b.MaxFanout < 1 || b.MaxFanout > MaxFanoutCeiling {
		return fmt.Errorf("storageprofile: budgets.max_fanout %d outside [1, %d]", b.MaxFanout, MaxFanoutCeiling)
	}
	if b.MaxPages < 1 || b.MaxPages > MaxPagesCeiling {
		return fmt.Errorf("storageprofile: budgets.max_pages %d outside [1, %d]", b.MaxPages, MaxPagesCeiling)
	}
	if b.MaxBytes < 1 || b.MaxBytes > MaxBytesCeiling {
		return fmt.Errorf("storageprofile: budgets.max_bytes %d outside [1, %d]", b.MaxBytes, MaxBytesCeiling)
	}
	return nil
}

func validatePagination(pg *PaginationSpec) error {
	if !validPaginationTypes[pg.Type] {
		return fmt.Errorf("storageprofile: invalid pagination.type %q", pg.Type)
	}
	if pg.MaxPages != 0 && (pg.MaxPages < 1 || pg.MaxPages > MaxPagesCeiling) {
		return fmt.Errorf("storageprofile: pagination.max_pages %d outside [1, %d]", pg.MaxPages, MaxPagesCeiling)
	}
	return nil
}

// Permits reports whether (method, path) is explicitly allowed by the profile's allowlist
// with reads == true. Matching is segment-aware: {param} template segments match exactly one
// non-empty path segment. Path traversal segments (including percent-encoded "..") are rejected.
func (p *ProfilePack) Permits(method, path string) bool {
	if p == nil {
		return false
	}
	m := strings.ToUpper(strings.TrimSpace(method))
	if !validAllowlistMethods[m] {
		return false
	}

	reqPath := stripQueryAndFragment(path)
	if !isSafeAbsolutePath(reqPath) {
		return false
	}
	reqSegs := strings.Split(reqPath, "/")

	for _, entry := range p.Allowlist {
		if !entry.Reads {
			continue
		}
		if strings.ToUpper(strings.TrimSpace(entry.Method)) != m {
			continue
		}
		tplPath := stripQueryAndFragment(entry.Path)
		if !isSafeAbsolutePath(tplPath) {
			continue
		}
		if segmentsMatch(strings.Split(tplPath, "/"), reqSegs) {
			return true
		}
	}
	return false
}

func stripQueryAndFragment(p string) string {
	if idx := strings.IndexAny(p, "?#"); idx >= 0 {
		return p[:idx]
	}
	return p
}

func isSafeAbsolutePath(p string) bool {
	if !strings.HasPrefix(p, "/") {
		return false
	}
	if strings.ContainsRune(p, '\x00') || strings.ContainsRune(p, '\\') {
		return false
	}
	for _, seg := range strings.Split(p, "/") {
		if seg == ".." || seg == "." {
			return false
		}
		if unescaped, err := url.PathUnescape(seg); err == nil {
			if unescaped == ".." || unescaped == "." || strings.ContainsRune(unescaped, '/') || strings.ContainsRune(unescaped, '\\') || strings.ContainsRune(unescaped, '\x00') {
				return false
			}
		} else {
			return false
		}
	}
	return true
}

func segmentsMatch(tplSegs, reqSegs []string) bool {
	if len(tplSegs) != len(reqSegs) {
		return false
	}
	for i := range tplSegs {
		t := tplSegs[i]
		r := reqSegs[i]
		if len(t) >= 3 && strings.HasPrefix(t, "{") && strings.HasSuffix(t, "}") {
			if r == "" {
				return false
			}
			continue
		}
		if t != r {
			return false
		}
	}
	return true
}
