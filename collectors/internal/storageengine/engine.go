package storageengine

import (
	"bytes"
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/abhimanyu840/Zenvora/collectors/internal/restapi"
	"github.com/abhimanyu840/Zenvora/collectors/internal/storageprofile"
	"github.com/abhimanyu840/Zenvora/collectors/internal/vault"
	"github.com/abhimanyu840/Zenvora/mapper"
	"github.com/tidwall/gjson"
)

const (
	defaultRedfishNextPath = "Members@odata.nextLink"
)

var (
	// ErrOperationNotAllowed is returned when an outbound HTTP call is not permitted by the pack allowlist.
	ErrOperationNotAllowed = errors.New("storageengine: operation not allowed by profile allowlist")

	// ErrBudgetExceeded is returned when any of the 5 hard poll budgets is exceeded.
	ErrBudgetExceeded = errors.New("storageengine: poll budget exceeded")
)

// EngineOption customizes Engine runtime behavior.
type EngineOption func(*Engine)

// WithAsyncTiming configures initial poll interval and max exponential backoff for async_job steps.
func WithAsyncTiming(initial, maxBackoff time.Duration) EngineOption {
	return func(e *Engine) {
		if initial > 0 {
			e.asyncPollInterval = initial
		}
		if maxBackoff > 0 {
			e.asyncMaxBackoff = maxBackoff
		}
	}
}

// WithAsyncMaxAttempts configures the maximum number of status polls per async_job step.
func WithAsyncMaxAttempts(n int) EngineOption {
	return func(e *Engine) {
		if n > 0 {
			e.asyncMaxAttempts = n
		}
	}
}

// WithAsyncTimeout sets an optional per-job timeout for async_job steps.
func WithAsyncTimeout(d time.Duration) EngineOption {
	return func(e *Engine) {
		if d > 0 {
			e.asyncTimeout = d
		}
	}
}

// Engine executes declarative zenvora/storage-profile/v1 pipelines against storage arrays.
type Engine struct {
	auth              *restapi.AuthManager
	asyncPollInterval time.Duration
	asyncMaxBackoff   time.Duration
	asyncMaxAttempts  int
	asyncTimeout      time.Duration
}

// NewEngine creates a storage pipeline Engine backed by a Vault CredentialProvider.
func NewEngine(creds vault.CredentialProvider, opts ...EngineOption) *Engine {
	e := &Engine{
		auth:              restapi.NewAuthManager(creds),
		asyncPollInterval: defaultAsyncPollInterval,
		asyncMaxBackoff:   defaultAsyncMaxBackoff,
		asyncMaxAttempts:  defaultAsyncMaxAttempts,
	}
	for _, opt := range opts {
		if opt != nil {
			opt(e)
		}
	}
	return e
}

// PollRequest configures a single execution of a signed ProfilePack against one target.
type PollRequest struct {
	TenantID             string
	SiteID               string
	TargetID             string
	BaseURL              string
	SecretRef            string
	Pack                 *storageprofile.ProfilePack
	Vars                 map[string]any
	AllowPrivate         bool
	AllowHTTP            bool
	AllowLoopbackForTest bool
	RootCAs              *x509.CertPool
	ClientCert           *tls.Certificate
	RequestTimeout       time.Duration

	// Optional budget overrides (can only tighten pack/ceiling limits, never raise them).
	MaxCallsOverride   int
	MaxSecondsOverride int
	MaxFanoutOverride  int
	MaxPagesOverride   int
	MaxBytesOverride   int
	Concurrency        int
}

// EmittedRecord is a typed neutral record emitted by an emit pipeline step.
type EmittedRecord struct {
	Kind string `json:"kind"`
	Data any    `json:"data"`
}

// RunResult summarizes a single pipeline execution.
type RunResult struct {
	PackID     string          `json:"pack_id"`
	TargetID   string          `json:"target_id"`
	APIVersion string          `json:"api_version,omitempty"`
	Calls      int             `json:"calls"`
	Pages      int             `json:"pages"`
	Bytes      int64           `json:"bytes"`
	Elapsed    time.Duration   `json:"elapsed"`
	Emitted    []EmittedRecord `json:"emitted"`
	Steps      map[string]any  `json:"steps,omitempty"`
}

// budgetTracker centrally enforces all 5 hard poll budgets in a concurrency-safe manner.
type budgetTracker struct {
	mu         sync.Mutex
	maxCalls   int
	maxSeconds int
	maxFanout  int
	maxPages   int
	maxBytes   int64
	deadline   time.Time

	calls int
	pages int
	bytes int64
}

func newBudgetTracker(b storageprofile.Budgets, req PollRequest, start time.Time) *budgetTracker {
	maxCalls := clampBudget(b.MaxCalls, req.MaxCallsOverride, storageprofile.MaxCallsCeiling)
	maxSeconds := clampBudget(b.MaxSeconds, req.MaxSecondsOverride, storageprofile.MaxSecondsCeiling)
	maxFanout := clampBudget(b.MaxFanout, req.MaxFanoutOverride, storageprofile.MaxFanoutCeiling)
	maxPages := clampBudget(b.MaxPages, req.MaxPagesOverride, storageprofile.MaxPagesCeiling)
	maxBytes := clampBudget(b.MaxBytes, req.MaxBytesOverride, storageprofile.MaxBytesCeiling)

	return &budgetTracker{
		maxCalls:   maxCalls,
		maxSeconds: maxSeconds,
		maxFanout:  maxFanout,
		maxPages:   maxPages,
		maxBytes:   int64(maxBytes),
		deadline:   start.Add(time.Duration(maxSeconds) * time.Second),
	}
}

func clampBudget(packVal, overrideVal, ceiling int) int {
	v := packVal
	if v <= 0 || v > ceiling {
		v = ceiling
	}
	if overrideVal > 0 && overrideVal < v {
		v = overrideVal
	}
	return v
}

func (bt *budgetTracker) checkTimeLocked() error {
	if time.Now().After(bt.deadline) {
		return fmt.Errorf("%w: max_seconds (%ds) exceeded", ErrBudgetExceeded, bt.maxSeconds)
	}
	return nil
}

func (bt *budgetTracker) takeCall() error {
	bt.mu.Lock()
	defer bt.mu.Unlock()
	if err := bt.checkTimeLocked(); err != nil {
		return err
	}
	if bt.calls+1 > bt.maxCalls {
		return fmt.Errorf("%w: max_calls (%d) exceeded", ErrBudgetExceeded, bt.maxCalls)
	}
	bt.calls++
	return nil
}

func (bt *budgetTracker) takePage() error {
	bt.mu.Lock()
	defer bt.mu.Unlock()
	if err := bt.checkTimeLocked(); err != nil {
		return err
	}
	if bt.pages+1 > bt.maxPages {
		return fmt.Errorf("%w: max_pages (%d) exceeded", ErrBudgetExceeded, bt.maxPages)
	}
	bt.pages++
	return nil
}

func (bt *budgetTracker) addBytes(n int64) error {
	bt.mu.Lock()
	defer bt.mu.Unlock()
	if err := bt.checkTimeLocked(); err != nil {
		return err
	}
	if bt.bytes+n > bt.maxBytes {
		return fmt.Errorf("%w: max_bytes (%d) exceeded", ErrBudgetExceeded, bt.maxBytes)
	}
	bt.bytes += n
	return nil
}

func (bt *budgetTracker) checkFanout(count int) error {
	bt.mu.Lock()
	defer bt.mu.Unlock()
	if err := bt.checkTimeLocked(); err != nil {
		return err
	}
	if count > bt.maxFanout {
		return fmt.Errorf("%w: max_fanout (%d) exceeded by %d items", ErrBudgetExceeded, bt.maxFanout, count)
	}
	return nil
}

func (bt *budgetTracker) snapshot() (calls, pages int, totalBytes int64) {
	bt.mu.Lock()
	defer bt.mu.Unlock()
	return bt.calls, bt.pages, bt.bytes
}

type stepMeta struct {
	req  *storageprofile.HTTPRequest
	body []byte
	data any
}

type pollExecutor struct {
	engine   *Engine
	pack     *storageprofile.ProfilePack
	target   restapi.Target
	authOpts restapi.AuthOptions
	client   *http.Client
	budget   *budgetTracker
	canRetry bool // true for session_login / oauth2_client_credentials
}

// PollNow executes an on-demand poll immediately and returns structured run stats and emitted records.
func (e *Engine) PollNow(ctx context.Context, req PollRequest) (*RunResult, error) {
	return e.Run(ctx, req)
}

// Run validates the request, enforces budgets and allowlist gates, and executes all pipeline steps.
func (e *Engine) Run(ctx context.Context, req PollRequest) (*RunResult, error) {
	if req.Pack == nil {
		return nil, errors.New("storageengine: profile pack is required")
	}
	if strings.TrimSpace(req.BaseURL) == "" {
		return nil, errors.New("storageengine: base_url is required")
	}
	if err := req.Pack.Validate(); err != nil {
		return nil, err
	}

	start := time.Now()
	budget := newBudgetTracker(req.Pack.Budgets, req, start)

	runCtx, cancel := context.WithDeadline(ctx, budget.deadline)
	defer cancel()

	target, authOpts := buildTargetAndAuth(req)
	policy := restapi.SSRFPolicy{
		AllowPrivate:         req.AllowPrivate,
		AllowHTTP:            req.AllowHTTP,
		AllowLoopbackForTest: req.AllowLoopbackForTest,
		Timeout:              req.RequestTimeout,
		MaxResponseBytes:     budget.maxBytes,
		RootCAs:              req.RootCAs,
		ClientCert:           req.ClientCert,
	}
	client := restapi.NewSSRFClient(policy)
	if authOpts.UseCookieJar {
		client.Jar = e.auth.JarFor(target)
	}

	authType := strings.ToLower(strings.TrimSpace(req.Pack.Auth.Type))
	exec := &pollExecutor{
		engine:   e,
		pack:     req.Pack,
		target:   target,
		authOpts: authOpts,
		client:   client,
		budget:   budget,
		canRetry: authType == "session_login" || authType == "oauth2_client_credentials",
	}

	result := &RunResult{
		PackID:   req.Pack.ID,
		TargetID: req.TargetID,
		Steps:    make(map[string]any, len(req.Pack.Pipeline)),
	}
	metas := make(map[string]stepMeta, len(req.Pack.Pipeline))
	vars := cloneVars(req.Vars)

	// Optional ST-10 version_probe pre-step.
	if vp := req.Pack.Auth.VersionProbe; vp != nil {
		probeReq := &storageprofile.HTTPRequest{
			Method: vp.Method,
			Path:   vp.Path,
		}
		body, _, err := exec.doHTTP(runCtx, probeReq, vars)
		if err != nil {
			result.Calls, result.Pages, result.Bytes = budget.snapshot()
			result.Elapsed = time.Since(start)
			return result, fmt.Errorf("version_probe: %w", err)
		}
		if res := gjson.GetBytes(body, vp.VersionPath); res.Exists() {
			result.APIVersion = res.String()
			vars["api_version"] = result.APIVersion
		}
	}

	var prevStepID string
	for _, step := range req.Pack.Pipeline {
		if err := runCtx.Err(); err != nil {
			result.Calls, result.Pages, result.Bytes = budget.snapshot()
			result.Elapsed = time.Since(start)
			if errors.Is(err, context.DeadlineExceeded) {
				return result, fmt.Errorf("%w: poll deadline exceeded", ErrBudgetExceeded)
			}
			return result, err
		}

		var stepOut any
		var err error

		switch step.Type {
		case "request":
			if step.Paginate != nil && strings.ToLower(strings.TrimSpace(step.Paginate.Type)) != "none" {
				var body []byte
				body, stepOut, err = exec.runPaginate(runCtx, step, metas, prevStepID, vars)
				if err == nil {
					metas[step.ID] = stepMeta{req: step.Request, body: body, data: stepOut}
				}
			} else {
				var body []byte
				body, _, err = exec.doHTTP(runCtx, step.Request, vars)
				if err == nil {
					stepOut = parseJSONOrRaw(body)
					metas[step.ID] = stepMeta{req: step.Request, body: body, data: stepOut}
				}
			}

		case "paginate":
			var body []byte
			body, stepOut, err = exec.runPaginate(runCtx, step, metas, prevStepID, vars)
			if err == nil {
				metas[step.ID] = stepMeta{req: step.Request, body: body, data: stepOut}
			}

		case "foreach":
			stepOut, err = exec.runForeach(runCtx, step, result.Steps, prevStepID, vars, req.Concurrency)
			if err == nil {
				metas[step.ID] = stepMeta{data: stepOut}
			}

		case "async_job":
			stepOut, err = runAsyncJob(runCtx, exec, step, vars)
			if err == nil {
				metas[step.ID] = stepMeta{data: stepOut}
			}

		case "join":
			stepOut, err = runJoin(step, result.Steps)
			if err == nil {
				metas[step.ID] = stepMeta{data: stepOut}
			}

		case "map":
			stepOut, err = runMap(step, result.Steps, prevStepID)
			if err == nil {
				metas[step.ID] = stepMeta{data: stepOut}
			}

		case "derive":
			stepOut, err = runDerive(step, result.Steps, prevStepID)
			if err == nil {
				metas[step.ID] = stepMeta{data: stepOut}
			}

		case "emit":
			emitted := runEmit(step, result.Steps, prevStepID)
			result.Emitted = append(result.Emitted, emitted...)
			stepOut = emitted
			metas[step.ID] = stepMeta{data: stepOut}

		default:
			err = fmt.Errorf("storageengine: unsupported step type %q", step.Type)
		}

		if err != nil {
			result.Calls, result.Pages, result.Bytes = budget.snapshot()
			result.Elapsed = time.Since(start)
			return result, err
		}

		result.Steps[step.ID] = stepOut
		prevStepID = step.ID
	}

	result.Calls, result.Pages, result.Bytes = budget.snapshot()
	result.Elapsed = time.Since(start)
	return result, nil
}

// doHTTP enforces the allowlist gate, budget limits, SSRF client, AuthManager, and single 401 re-auth retry.
func (exec *pollExecutor) doHTTP(ctx context.Context, spec *storageprofile.HTTPRequest, vars map[string]any) ([]byte, *http.Response, error) {
	if spec == nil {
		return nil, nil, errors.New("storageengine: nil HTTP request spec")
	}
	method := strings.ToUpper(strings.TrimSpace(spec.Method))
	if method == "" {
		method = http.MethodGet
	}
	interpolatedPath := interpolateTemplate(spec.Path, vars)

	// Allowlist gate BEFORE any network activity or budget consumption.
	if !exec.pack.Permits(method, interpolatedPath) {
		return nil, nil, fmt.Errorf("%w: %s %s", ErrOperationNotAllowed, method, interpolatedPath)
	}

	fullURL, err := resolveSameOriginURL(exec.target.BaseURL, interpolatedPath)
	if err != nil {
		return nil, nil, err
	}

	return exec.doRawURL(ctx, method, fullURL, spec, vars)
}

func (exec *pollExecutor) doRawURL(
	ctx context.Context,
	method string,
	fullURL string,
	spec *storageprofile.HTTPRequest,
	vars map[string]any,
) ([]byte, *http.Response, error) {
	// Parse and verify allowlist on the resolved path as well (defense in depth for next_link).
	parsed, err := url.Parse(fullURL)
	if err != nil {
		return nil, nil, fmt.Errorf("storageengine: invalid url %q: %w", fullURL, err)
	}
	if !exec.pack.Permits(method, parsed.Path) {
		return nil, nil, fmt.Errorf("%w: %s %s", ErrOperationNotAllowed, method, parsed.Path)
	}

	maxAttempts := 1
	if exec.canRetry {
		maxAttempts = 2
	}

	for attempt := 0; attempt < maxAttempts; attempt++ {
		if err := exec.budget.takeCall(); err != nil {
			return nil, nil, err
		}

		req, err := buildHTTPRequest(ctx, method, fullURL, spec, exec.pack.Headers, vars)
		if err != nil {
			return nil, nil, err
		}

		if err := exec.engine.auth.ApplyWithOptions(ctx, exec.client, req, exec.target, exec.authOpts); err != nil {
			return nil, nil, err
		}

		resp, err := exec.client.Do(req)
		if err != nil {
			return nil, nil, err
		}

		// Cap individual read to remaining budget + 1 byte so we can detect overflow cleanly.
		readLimit := exec.budget.maxBytes + 1
		body, readErr := io.ReadAll(io.LimitReader(resp.Body, readLimit))
		_ = resp.Body.Close()
		if readErr != nil {
			return nil, resp, readErr
		}
		if err := exec.budget.addBytes(int64(len(body))); err != nil {
			return nil, resp, err
		}

		// ST-11: single 401 re-auth retry for session_login / oauth2_client_credentials.
		if resp.StatusCode == http.StatusUnauthorized && exec.canRetry && attempt == 0 {
			exec.engine.auth.Invalidate(exec.target)
			continue
		}
		if resp.StatusCode < 200 || resp.StatusCode >= 300 {
			return body, resp, fmt.Errorf("storageengine: %s %s returned HTTP %d", method, parsed.Path, resp.StatusCode)
		}
		return body, resp, nil
	}

	return nil, nil, fmt.Errorf("storageengine: %s %s exhausted auth retry", method, parsed.Path)
}

func (exec *pollExecutor) runPaginate(
	ctx context.Context,
	step storageprofile.PipelineStep,
	metas map[string]stepMeta,
	prevStepID string,
	vars map[string]any,
) ([]byte, any, error) {
	pg := step.Paginate
	if pg == nil {
		pg = exec.pack.Pagination
	}
	if pg == nil {
		pg = &storageprofile.PaginationSpec{Type: "none"}
	}
	pgType := strings.ToLower(strings.TrimSpace(pg.Type))
	if pgType == "" {
		pgType = "none"
	}

	maxPages := exec.budget.maxPages
	if pg.MaxPages > 0 && pg.MaxPages < maxPages {
		maxPages = pg.MaxPages
	}

	reqSpec := step.Request
	var firstBody []byte
	var items []any
	var lastRaw []byte

	if reqSpec == nil {
		// Paginate starting from a prior step's response.
		srcID := step.From
		if srcID == "" {
			srcID = prevStepID
		}
		meta, ok := metas[srcID]
		if !ok {
			return nil, nil, fmt.Errorf("storageengine: paginate step %q references missing step %q", step.ID, srcID)
		}
		reqSpec = meta.req
		firstBody = meta.body
	}

	nextPath := strings.TrimSpace(pg.NextPath)
	if pgType == "next_link" && nextPath == "" {
		nextPath = defaultRedfishNextPath
	}

	itemsPath := strings.TrimSpace(step.ItemsPath)
	appendItems := func(b []byte) {
		if itemsPath != "" {
			res := gjson.GetBytes(b, itemsPath)
			if res.IsArray() {
				for _, el := range res.Array() {
					items = append(items, el.Value())
				}
				return
			}
		}
		if res := gjson.GetBytes(b, "Members"); res.IsArray() {
			for _, el := range res.Array() {
				items = append(items, el.Value())
			}
			return
		}
		items = append(items, parseJSONOrRaw(b))
	}

	var curURL string
	if reqSpec != nil {
		method := strings.ToUpper(strings.TrimSpace(reqSpec.Method))
		if method == "" {
			method = http.MethodGet
		}
		interpolated := interpolateTemplate(reqSpec.Path, vars)
		if !exec.pack.Permits(method, interpolated) {
			return nil, nil, fmt.Errorf("%w: %s %s", ErrOperationNotAllowed, method, interpolated)
		}
		var err error
		curURL, err = resolveSameOriginURL(exec.target.BaseURL, interpolated)
		if err != nil {
			return nil, nil, err
		}
	}

	pageNum := 0
	offset := 0

	for {
		var body []byte
		if pageNum == 0 && len(firstBody) > 0 {
			if err := exec.budget.takePage(); err != nil {
				return nil, nil, err
			}
			body = firstBody
		} else {
			if pageNum >= maxPages {
				return nil, nil, fmt.Errorf("%w: max_pages (%d) exceeded", ErrBudgetExceeded, maxPages)
			}
			if err := exec.budget.takePage(); err != nil {
				return nil, nil, err
			}
			method := http.MethodGet
			if reqSpec != nil && strings.TrimSpace(reqSpec.Method) != "" {
				method = strings.ToUpper(strings.TrimSpace(reqSpec.Method))
			}
			var err error
			body, _, err = exec.doRawURL(ctx, method, curURL, reqSpec, vars)
			if err != nil {
				return nil, nil, err
			}
		}

		pageNum++
		lastRaw = body
		appendItems(body)

		if pgType == "none" {
			break
		}

		var hasNext bool
		switch pgType {
		case "next_link":
			nextHref := strings.TrimSpace(gjsonString(body, nextPath))
			if nextHref == "" && nextPath == defaultRedfishNextPath {
				nextHref = strings.TrimSpace(gjsonString(body, "@odata.nextLink"))
			}
			if nextHref == "" {
				break
			}
			resolved, err := resolveSameOriginURL(exec.target.BaseURL, nextHref)
			if err != nil {
				return nil, nil, fmt.Errorf("storageengine: paginate next_link rejected: %w", err)
			}
			curURL = resolved
			hasNext = true

		case "cursor":
			cursorPath := strings.TrimSpace(pg.CursorPath)
			cursorParam := strings.TrimSpace(pg.CursorParam)
			if cursorParam == "" {
				cursorParam = "cursor"
			}
			cursor := strings.TrimSpace(gjson.GetBytes(body, cursorPath).String())
			if cursor == "" {
				break
			}
			u, err := setQueryParam(curURL, cursorParam, cursor)
			if err != nil {
				return nil, nil, err
			}
			curURL = u
			hasNext = true

		case "page_token":
			tokenPath := strings.TrimSpace(pg.PageTokenPath)
			tokenParam := strings.TrimSpace(pg.PageTokenParam)
			if tokenParam == "" {
				tokenParam = "page_token"
			}
			tok := strings.TrimSpace(gjson.GetBytes(body, tokenPath).String())
			if tok == "" {
				break
			}
			u, err := setQueryParam(curURL, tokenParam, tok)
			if err != nil {
				return nil, nil, err
			}
			curURL = u
			hasNext = true

		case "offset":
			limitParam := strings.TrimSpace(pg.LimitParam)
			if limitParam == "" {
				limitParam = "limit"
			}
			offsetParam := strings.TrimSpace(pg.OffsetParam)
			if offsetParam == "" {
				offsetParam = "offset"
			}
			limit := 100
			if reqSpec != nil && reqSpec.Query != nil {
				if lv, ok := reqSpec.Query[limitParam]; ok {
					if parsed, err := strconv.Atoi(fmt.Sprint(lv)); err == nil && parsed > 0 {
						limit = parsed
					}
				}
			}
			// Stop when page returned fewer than limit items.
			pageItemCount := 0
			if itemsPath != "" && gjson.GetBytes(body, itemsPath).IsArray() {
				pageItemCount = len(gjson.GetBytes(body, itemsPath).Array())
			} else if gjson.GetBytes(body, "Members").IsArray() {
				pageItemCount = len(gjson.GetBytes(body, "Members").Array())
			}
			if pageItemCount < limit {
				break
			}
			offset += limit
			u, err := setQueryParam(curURL, offsetParam, strconv.Itoa(offset))
			if err != nil {
				return nil, nil, err
			}
			u, err = setQueryParam(u, limitParam, strconv.Itoa(limit))
			if err != nil {
				return nil, nil, err
			}
			curURL = u
			hasNext = true

		default:
			return nil, nil, fmt.Errorf("storageengine: unsupported pagination type %q", pgType)
		}

		if !hasNext {
			break
		}
		if pageNum >= maxPages {
			return nil, nil, fmt.Errorf("%w: max_pages (%d) exceeded", ErrBudgetExceeded, maxPages)
		}
	}

	return lastRaw, items, nil
}

func (exec *pollExecutor) runForeach(
	ctx context.Context,
	step storageprofile.PipelineStep,
	steps map[string]any,
	prevStepID string,
	baseVars map[string]any,
	reqConcurrency int,
) (any, error) {
	srcID := step.From
	if srcID == "" {
		srcID = prevStepID
	}
	srcVal, ok := steps[srcID]
	if !ok {
		return nil, fmt.Errorf("storageengine: foreach step %q references missing step %q", step.ID, srcID)
	}

	items := extractSlice(srcVal, step.ItemsPath)
	if len(items) == 0 {
		return []any{}, nil
	}

	effectiveFanout := exec.budget.maxFanout
	if step.MaxFanout > 0 && step.MaxFanout < effectiveFanout {
		effectiveFanout = step.MaxFanout
	}
	if len(items) > effectiveFanout {
		return nil, fmt.Errorf("%w: foreach %q has %d items exceeding max_fanout %d", ErrBudgetExceeded, step.ID, len(items), effectiveFanout)
	}

	workers := reqConcurrency
	if workers <= 0 || workers > effectiveFanout {
		workers = effectiveFanout
	}
	if workers > len(items) {
		workers = len(items)
	}

	results := make([]any, len(items))
	jobs := make(chan int, len(items))
	for i := range items {
		jobs <- i
	}
	close(jobs)

	workerCtx, cancel := context.WithCancel(ctx)
	defer cancel()

	var (
		wg       sync.WaitGroup
		errOnce  sync.Once
		firstErr error
	)

	for w := 0; w < workers; w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for idx := range jobs {
				if workerCtx.Err() != nil {
					return
				}
				childVars := buildItemVars(baseVars, items[idx])
				body, _, err := exec.doHTTP(workerCtx, step.Request, childVars)
				if err != nil {
					errOnce.Do(func() {
						firstErr = err
						cancel()
					})
					return
				}
				results[idx] = parseJSONOrRaw(body)
			}
		}()
	}
	wg.Wait()

	if firstErr != nil {
		return nil, firstErr
	}
	return results, nil
}

func runJoin(step storageprofile.PipelineStep, steps map[string]any) (any, error) {
	if len(step.Join) < 2 {
		return nil, fmt.Errorf("storageengine: join step %q requires at least 2 inputs", step.ID)
	}
	leftSlice := toMapSlice(steps[step.Join[0]])
	rightSlice := toMapSlice(steps[step.Join[1]])

	leftKey, rightKey := "id", "id"
	if len(step.On) > 0 && strings.TrimSpace(step.On[0]) != "" {
		raw := strings.TrimSpace(step.On[0])
		if parts := strings.SplitN(raw, "=", 2); len(parts) == 2 {
			leftKey = strings.TrimSpace(parts[0])
			rightKey = strings.TrimSpace(parts[1])
		} else {
			leftKey = raw
			rightKey = raw
		}
	}

	index := make(map[string]map[string]any, len(rightSlice))
	for _, r := range rightSlice {
		if v, ok := lookupPath(r, rightKey); ok {
			index[fmt.Sprint(v)] = r
		}
	}

	isLeft := strings.EqualFold(strings.TrimSpace(step.Map), "left")
	out := make([]any, 0, len(leftSlice))
	for _, l := range leftSlice {
		lv, ok := lookupPath(l, leftKey)
		if !ok {
			if isLeft {
				out = append(out, cloneMap(l))
			}
			continue
		}
		if r, matched := index[fmt.Sprint(lv)]; matched {
			merged := cloneMap(l)
			for k, v := range r {
				if _, exists := merged[k]; !exists {
					merged[k] = v
				}
			}
			out = append(out, merged)
		} else if isLeft {
			out = append(out, cloneMap(l))
		}
	}
	return out, nil
}

func runMap(step storageprofile.PipelineStep, steps map[string]any, prevStepID string) (any, error) {
	srcID := step.From
	if srcID == "" {
		srcID = prevStepID
	}
	src := steps[srcID]
	spec := strings.TrimSpace(step.Map)
	if spec == "" {
		return src, nil
	}

	mapping := make(map[string]string)
	if strings.HasPrefix(spec, "{") {
		if err := json.Unmarshal([]byte(spec), &mapping); err != nil {
			return nil, fmt.Errorf("storageengine: map step %q invalid JSON mapping: %w", step.ID, err)
		}
	} else {
		for _, part := range strings.FieldsFunc(spec, func(r rune) bool { return r == ',' || r == '\n' }) {
			part = strings.TrimSpace(part)
			if part == "" {
				continue
			}
			kv := strings.SplitN(part, "=", 2)
			if len(kv) != 2 {
				continue
			}
			mapping[strings.TrimSpace(kv[0])] = strings.TrimSpace(kv[1])
		}
	}

	applyToOne := func(item any) map[string]any {
		raw, err := json.Marshal(item)
		if err != nil {
			return map[string]any{}
		}
		res := make(map[string]any, len(mapping))
		for outKey, path := range mapping {
			g := gjson.GetBytes(raw, path)
			if g.Exists() {
				res[outKey] = g.Value()
			}
		}
		return res
	}

	if items := extractSlice(src, step.ItemsPath); len(items) > 0 {
		out := make([]any, 0, len(items))
		for _, item := range items {
			out = append(out, applyToOne(item))
		}
		return out, nil
	}
	return applyToOne(src), nil
}

func runDerive(step storageprofile.PipelineStep, steps map[string]any, prevStepID string) (any, error) {
	srcID := step.From
	if srcID == "" {
		srcID = prevStepID
	}
	rows := toMapSlice(steps[srcID])
	if len(rows) == 0 {
		if m, ok := steps[srcID].(map[string]any); ok {
			return deriveRow(m), nil
		}
		return map[string]any{"count": 0, "configured_paths": 0, "active_paths": 0}, nil
	}

	out := make([]any, 0, len(rows))
	for _, r := range rows {
		out = append(out, deriveRow(r))
	}
	return out, nil
}

func deriveRow(row map[string]any) map[string]any {
	d := cloneMap(row)
	if pathsRaw, ok := row["paths"]; ok {
		paths := toMapSlice(pathsRaw)
		configured := len(paths)
		active := 0
		for _, p := range paths {
			status := strings.ToLower(fmt.Sprint(p["status"]))
			state := strings.ToLower(fmt.Sprint(p["state"]))
			if status == "active" || status == "up" || status == "online" ||
				state == "active" || state == "up" || state == "online" {
				active++
			}
		}
		d["configured_paths"] = configured
		d["active_paths"] = active
	} else {
		if _, ok := d["configured_paths"]; !ok {
			d["configured_paths"] = 1
		}
		if _, ok := d["active_paths"]; !ok {
			status := strings.ToLower(fmt.Sprint(row["status"]))
			if status == "active" || status == "up" || status == "online" || status == "ok" {
				d["active_paths"] = 1
			} else {
				d["active_paths"] = 0
			}
		}
	}
	return d
}

func runEmit(step storageprofile.PipelineStep, steps map[string]any, prevStepID string) []EmittedRecord {
	kind := ""
	if step.Emit != nil {
		kind = step.Emit.Kind
	}
	srcID := step.From
	if srcID == "" {
		srcID = prevStepID
	}
	src := steps[srcID]
	if items, ok := src.([]any); ok {
		out := make([]EmittedRecord, 0, len(items))
		for _, item := range items {
			out = append(out, EmittedRecord{Kind: kind, Data: item})
		}
		return out
	}
	if src == nil {
		return nil
	}
	return []EmittedRecord{{Kind: kind, Data: src}}
}

func buildTargetAndAuth(req PollRequest) (restapi.Target, restapi.AuthOptions) {
	a := req.Pack.Auth
	cfg := mapper.AuthConfig{
		Type: a.Type,
	}
	opts := restapi.AuthOptions{}

	if a.Login != nil {
		cfg.LoginPath = a.Login.Path
		opts.LoginMethod = a.Login.Method
	}
	if a.OAuth2 != nil {
		cfg.LoginPath = a.OAuth2.TokenPath
		if opts.LoginMethod == "" {
			opts.LoginMethod = a.OAuth2.Method
		}
	}
	if a.Extract != nil {
		if a.Extract.Token != nil {
			opts.TokenFrom = a.Extract.Token.From
			if strings.EqualFold(a.Extract.Token.From, "header") {
				cfg.TokenGJSONPath = a.Extract.Token.Header
			} else {
				cfg.TokenGJSONPath = a.Extract.Token.Path
			}
		}
		if a.Extract.CSRF != nil {
			opts.CaptureHeader = a.Extract.CSRF.Header
			opts.EchoHeader = a.Extract.CSRF.EchoHeader
		}
	}
	if a.Apply != nil {
		cfg.HeaderName = a.Apply.Header
		if strings.TrimSpace(a.Apply.Scheme) != "" {
			cfg.HeaderPrefix = strings.TrimSpace(a.Apply.Scheme) + " "
		}
		opts.UseCookieJar = a.Apply.CookieJar
		if opts.EchoHeader == "" && a.Apply.CSRFEchoHeader != "" {
			opts.EchoHeader = a.Apply.CSRFEchoHeader
		}
	}
	if a.Logout != nil {
		opts.LogoutPath = a.Logout.Path
	}

	target := restapi.Target{
		TenantID:             req.TenantID,
		SiteID:               req.SiteID,
		TargetID:             req.TargetID,
		BaseURL:              req.BaseURL,
		SecretRef:            req.SecretRef,
		AllowPrivate:         req.AllowPrivate,
		AllowHTTP:            req.AllowHTTP,
		AllowLoopbackForTest: req.AllowLoopbackForTest,
		RootCAs:              req.RootCAs,
		Profile: mapper.Profile{
			ID:         req.Pack.ID,
			Name:       req.Pack.Product,
			AuthConfig: cfg,
		},
	}
	return target, opts
}

func buildHTTPRequest(
	ctx context.Context,
	method string,
	fullURL string,
	spec *storageprofile.HTTPRequest,
	packHeaders map[string]string,
	vars map[string]any,
) (*http.Request, error) {
	u, err := url.Parse(fullURL)
	if err != nil {
		return nil, err
	}
	if spec != nil && len(spec.Query) > 0 {
		q := u.Query()
		for k, v := range spec.Query {
			q.Set(k, interpolateTemplate(fmt.Sprint(v), vars))
		}
		u.RawQuery = q.Encode()
	}

	var bodyReader io.Reader
	if spec != nil && len(spec.Body) > 0 {
		raw, err := json.Marshal(spec.Body)
		if err != nil {
			return nil, err
		}
		bodyReader = bytes.NewReader(raw)
	}

	req, err := http.NewRequestWithContext(ctx, method, u.String(), bodyReader)
	if err != nil {
		return nil, err
	}
	if bodyReader != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	for k, v := range packHeaders {
		req.Header.Set(k, v)
	}
	if spec != nil {
		for k, v := range spec.Headers {
			req.Header.Set(k, interpolateTemplate(v, vars))
		}
	}
	return req, nil
}

func resolveSameOriginURL(baseURL, pathOrURL string) (string, error) {
	base, err := url.Parse(strings.TrimSpace(baseURL))
	if err != nil {
		return "", err
	}
	ref, err := url.Parse(strings.TrimSpace(pathOrURL))
	if err != nil {
		return "", err
	}
	resolved := base.ResolveReference(ref)
	if !strings.EqualFold(base.Scheme, resolved.Scheme) || !strings.EqualFold(base.Host, resolved.Host) {
		return "", fmt.Errorf("%w: cross-origin url %q blocked", restapi.ErrSSRFBlocked, resolved.String())
	}
	return resolved.String(), nil
}

func setQueryParam(rawURL, key, val string) (string, error) {
	u, err := url.Parse(rawURL)
	if err != nil {
		return "", err
	}
	q := u.Query()
	q.Set(key, val)
	u.RawQuery = q.Encode()
	return u.String(), nil
}

func interpolateTemplate(tpl string, vars map[string]any) string {
	out := tpl
	for k, v := range vars {
		placeholder := "{" + k + "}"
		if strings.Contains(out, placeholder) {
			out = strings.ReplaceAll(out, placeholder, fmt.Sprint(v))
		}
	}
	return out
}

func cloneVars(in map[string]any) map[string]any {
	out := make(map[string]any, len(in))
	for k, v := range in {
		out[k] = v
	}
	return out
}

func buildItemVars(base map[string]any, item any) map[string]any {
	out := cloneVars(base)
	out["item"] = item
	if m, ok := item.(map[string]any); ok {
		for k, v := range m {
			out["item."+k] = v
			if _, exists := out[k]; !exists {
				out[k] = v
			}
		}
	}
	return out
}

func extractSlice(src any, itemsPath string) []any {
	if src == nil {
		return nil
	}
	if strings.TrimSpace(itemsPath) != "" {
		raw, err := json.Marshal(src)
		if err == nil {
			res := gjson.GetBytes(raw, itemsPath)
			if res.IsArray() {
				out := make([]any, 0, len(res.Array()))
				for _, el := range res.Array() {
					out = append(out, el.Value())
				}
				return out
			}
		}
		return nil
	}
	switch v := src.(type) {
	case []any:
		return v
	case map[string]any:
		if members, ok := v["Members"].([]any); ok {
			return members
		}
		if items, ok := v["items"].([]any); ok {
			return items
		}
	}
	return nil
}

func toMapSlice(src any) []map[string]any {
	items := extractSlice(src, "")
	if len(items) == 0 {
		return nil
	}
	out := make([]map[string]any, 0, len(items))
	for _, item := range items {
		if m, ok := item.(map[string]any); ok {
			out = append(out, m)
		}
	}
	return out
}

func lookupPath(m map[string]any, key string) (any, bool) {
	if v, ok := m[key]; ok {
		return v, true
	}
	raw, err := json.Marshal(m)
	if err != nil {
		return nil, false
	}
	res := gjson.GetBytes(raw, key)
	if res.Exists() {
		return res.Value(), true
	}
	return nil, false
}

func cloneMap(in map[string]any) map[string]any {
	out := make(map[string]any, len(in))
	for k, v := range in {
		out[k] = v
	}
	return out
}

// gjsonString resolves a gjson path and falls back to escaping dots for literal
// JSON keys such as Redfish's "Members@odata.nextLink" or "@odata.nextLink".
func gjsonString(raw []byte, path string) string {
	if res := gjson.GetBytes(raw, path); res.Exists() {
		return res.String()
	}
	if strings.Contains(path, ".") && !strings.Contains(path, `\.`) {
		escaped := strings.ReplaceAll(path, ".", `\.`)
		if res := gjson.GetBytes(raw, escaped); res.Exists() {
			return res.String()
		}
	}
	return ""
}
