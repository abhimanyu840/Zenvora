package storageengine

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/abhimanyu840/Zenvora/collectors/internal/storageprofile"
	"github.com/tidwall/gjson"
)

const (
	defaultAsyncPollInterval = 25 * time.Millisecond
	defaultAsyncMaxBackoff   = 2 * time.Second
	defaultAsyncMaxAttempts  = 60
	defaultAbortTimeout      = 5 * time.Second
)

// ErrAsyncJobTimeout is returned when an async_job does not complete before timeout or cancellation.
var ErrAsyncJobTimeout = errors.New("storageengine: async job timed out")

func runAsyncJob(
	ctx context.Context,
	exec *pollExecutor,
	step storageprofile.PipelineStep,
	vars map[string]any,
) (any, error) {
	spec := step.AsyncJob
	if spec == nil || spec.Submit == nil || spec.Status == nil || spec.Result == nil {
		return nil, fmt.Errorf("storageengine: async_job step %q is missing required submit/status/result specs", step.ID)
	}

	// 1. Submit the async job (allowlist-checked inside exec.doHTTP).
	submitBody, _, err := exec.doHTTP(ctx, spec.Submit, vars)
	if err != nil {
		return nil, fmt.Errorf("async_job %q submit: %w", step.ID, err)
	}

	jobVars := cloneVars(vars)
	jobIDPath := strings.TrimSpace(spec.JobIDPath)
	if jobIDPath == "" {
		jobIDPath = "job_id"
	}
	if res := gjson.GetBytes(submitBody, jobIDPath); res.Exists() {
		jobVars["job_id"] = res.String()
	} else if res := gjson.GetBytes(submitBody, "id"); res.Exists() {
		jobVars["job_id"] = res.String()
	}
	if res := gjson.GetBytes(submitBody, "status_url"); res.Exists() && res.String() != "" {
		jobVars["status_url"] = res.String()
	}

	// 2. Build completion state lookup set.
	doneSet := make(map[string]bool)
	if len(spec.DoneValues) > 0 {
		for _, v := range spec.DoneValues {
			doneSet[strings.ToLower(strings.TrimSpace(v))] = true
		}
	} else {
		doneSet["completed"] = true
		doneSet["succeeded"] = true
		doneSet["done"] = true
	}

	statusPath := strings.TrimSpace(spec.StatusPath)
	if statusPath == "" {
		statusPath = "status"
	}

	// 3. Configure per-job polling context and bounded exponential backoff.
	jobCtx := ctx
	var cancel context.CancelFunc
	if exec.engine.asyncTimeout > 0 {
		jobCtx, cancel = context.WithTimeout(ctx, exec.engine.asyncTimeout)
		defer cancel()
	}

	pollInterval := exec.engine.asyncPollInterval
	if pollInterval <= 0 {
		pollInterval = defaultAsyncPollInterval
	}
	maxBackoff := exec.engine.asyncMaxBackoff
	if maxBackoff <= 0 {
		maxBackoff = defaultAsyncMaxBackoff
	}
	maxAttempts := exec.engine.asyncMaxAttempts
	if maxAttempts <= 0 {
		maxAttempts = defaultAsyncMaxAttempts
	}

	backoff := pollInterval
	var lastStatusBody []byte

	for attempt := 1; attempt <= maxAttempts; attempt++ {
		if err := jobCtx.Err(); err != nil {
			exec.bestEffortAbort(spec.Abort, jobVars)
			return nil, fmt.Errorf("%w: async_job %q canceled before poll %d: %v", ErrAsyncJobTimeout, step.ID, attempt, err)
		}

		statusBody, _, err := exec.doHTTP(jobCtx, spec.Status, jobVars)
		if err != nil {
			if errors.Is(err, ErrBudgetExceeded) {
				exec.bestEffortAbort(spec.Abort, jobVars)
				return nil, fmt.Errorf("async_job %q status: %w", step.ID, err)
			}
			if errors.Is(err, context.DeadlineExceeded) || errors.Is(err, context.Canceled) || jobCtx.Err() != nil {
				exec.bestEffortAbort(spec.Abort, jobVars)
				return nil, fmt.Errorf("%w: async_job %q timed out while polling: %v", ErrAsyncJobTimeout, step.ID, err)
			}
			return nil, fmt.Errorf("async_job %q status: %w", step.ID, err)
		}
		lastStatusBody = statusBody

		state := strings.ToLower(strings.TrimSpace(gjson.GetBytes(statusBody, statusPath).String()))
		if doneSet[state] {
			// 4. Fetch completion result (or fall back to inline status payload).
			resultBody, _, err := exec.doHTTP(jobCtx, spec.Result, jobVars)
			if err != nil {
				if errors.Is(err, ErrBudgetExceeded) {
					return nil, fmt.Errorf("async_job %q result: %w", step.ID, err)
				}
				return nil, fmt.Errorf("async_job %q result: %w", step.ID, err)
			}
			if len(strings.TrimSpace(string(resultBody))) == 0 {
				return parseJSONOrRaw(lastStatusBody), nil
			}
			return parseJSONOrRaw(resultBody), nil
		}

		if state == "failed" || state == "error" || state == "aborted" || state == "cancelled" || state == "canceled" {
			return nil, fmt.Errorf("storageengine: async_job %q ended with status %q", step.ID, state)
		}

		if attempt == maxAttempts {
			break
		}

		timer := time.NewTimer(backoff)
		select {
		case <-timer.C:
		case <-jobCtx.Done():
			timer.Stop()
			exec.bestEffortAbort(spec.Abort, jobVars)
			return nil, fmt.Errorf("%w: async_job %q timed out waiting for completion", ErrAsyncJobTimeout, step.ID)
		}

		backoff *= 2
		if backoff > maxBackoff {
			backoff = maxBackoff
		}
	}

	exec.bestEffortAbort(spec.Abort, jobVars)
	return nil, fmt.Errorf("%w: async_job %q exceeded %d poll attempts", ErrAsyncJobTimeout, step.ID, maxAttempts)
}

// bestEffortAbort sends the configured abort request (if any and allowlisted) using a short
// independent context so abort still executes after poll timeout, cancellation, or budget exhaustion.
func (exec *pollExecutor) bestEffortAbort(abortSpec *storageprofile.HTTPRequest, vars map[string]any) {
	if abortSpec == nil {
		return
	}
	interpolatedPath := interpolateTemplate(abortSpec.Path, vars)
	method := strings.ToUpper(strings.TrimSpace(abortSpec.Method))
	if method == "" {
		method = http.MethodPost
	}
	if !exec.pack.Permits(method, interpolatedPath) {
		return
	}

	abortCtx, cancel := context.WithTimeout(context.Background(), defaultAbortTimeout)
	defer cancel()

	fullURL, err := resolveSameOriginURL(exec.target.BaseURL, interpolatedPath)
	if err != nil {
		return
	}
	req, err := buildHTTPRequest(abortCtx, method, fullURL, abortSpec, exec.pack.Headers, vars)
	if err != nil {
		return
	}
	if err := exec.engine.auth.ApplyWithOptions(abortCtx, exec.client, req, exec.target, exec.authOpts); err != nil {
		return
	}
	resp, err := exec.client.Do(req)
	if err != nil {
		return
	}
	_ = resp.Body.Close()
}

func parseJSONOrRaw(b []byte) any {
	var v any
	if err := json.Unmarshal(b, &v); err == nil {
		return v
	}
	return string(b)
}
