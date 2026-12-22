# storageengine

## Overview

Executes declarative `zenvora/storage-profile/v1` REST collection pipelines against storage arrays, enforcing profile allowlists, SSRF protection, same-origin resolution, five hard concurrency-safe poll budgets, authentication retries, pagination, bounded fan-out, and asynchronous job polling.

Files: [engine.go](./engine.go), [async_job.go](./async_job.go).

## Interface

- **Constructor & Options:**
  - `NewEngine(creds vault.CredentialProvider, opts ...EngineOption) *Engine` `[engine.go:NewEngine]`
  - `EngineOption` `[engine.go:EngineOption]`
  - `WithAsyncTiming(initial, maxBackoff time.Duration) EngineOption` `[engine.go:WithAsyncTiming]`
  - `WithAsyncMaxAttempts(n int) EngineOption` `[engine.go:WithAsyncMaxAttempts]`
  - `WithAsyncTimeout(d time.Duration) EngineOption` `[engine.go:WithAsyncTimeout]`
- **Core Types:**
  - `Engine` `[engine.go:Engine]`
  - `PollRequest` (`TenantID`, `SiteID`, `TargetID`, `BaseURL`, `SecretRef`, `Pack`, `Vars`, `AllowPrivate`, `AllowHTTP`, `AllowLoopbackForTest`, `RootCAs`, `ClientCert`, `RequestTimeout`, `MaxCallsOverride`, `MaxSecondsOverride`, `MaxFanoutOverride`, `MaxPagesOverride`, `MaxBytesOverride`, `Concurrency`) `[engine.go:PollRequest]`
  - `EmittedRecord` (`Kind`, `Data`) `[engine.go:EmittedRecord]`
  - `RunResult` (`PackID`, `TargetID`, `APIVersion`, `Calls`, `Pages`, `Bytes`, `Elapsed`, `Emitted`, `Steps`) `[engine.go:RunResult]`
- **Execution Methods:**
  - `(*Engine).PollNow(ctx context.Context, req PollRequest) (*RunResult, error)` `[engine.go:PollNow]`
  - `(*Engine).Run(ctx context.Context, req PollRequest) (*RunResult, error)` `[engine.go:Run]`
- **Pipeline Step Types:** `request` (with optional inline `paginate`), `paginate`, `foreach`, `async_job`, `join`, `map`, `derive`, `emit` `[engine.go:Run]`.
- **Pagination Modes:** `none`, `next_link` (default `Members@odata.nextLink`, fallback `@odata.nextLink`), `cursor` (default param `cursor`), `page_token` (default param `page_token`), `offset` (default params `limit`/`offset`, default limit `100`) `[engine.go:runPaginate]`.
- **Sentinel Errors:**
  - `ErrOperationNotAllowed` `[engine.go:ErrOperationNotAllowed]`
  - `ErrBudgetExceeded` `[engine.go:ErrBudgetExceeded]`
  - `ErrAsyncJobTimeout` `[async_job.go:ErrAsyncJobTimeout]`
- **Async Defaults:** `defaultAsyncPollInterval = 25ms`, `defaultAsyncMaxBackoff = 2s`, `defaultAsyncMaxAttempts = 60`, `defaultAbortTimeout = 5s` `[async_job.go:defaultAsyncPollInterval]`.

## Invariants

- **Mandatory pack validation:** `Run` rejects nil `req.Pack`, blank `req.BaseURL`, and packs failing `req.Pack.Validate()` before executing any step `[engine.go:Run]`.
- **Allowlist gate before I/O:** `doHTTP` checks `exec.pack.Permits(method, interpolatedPath)` before budget consumption or network calls `[engine.go:doHTTP]`, and `doRawURL` re-checks `exec.pack.Permits(method, parsed.Path)` as defense in depth `[engine.go:doRawURL]`.
- **Same-origin enforcement:** `resolveSameOriginURL` rejects cross-origin scheme or host targets with `restapi.ErrSSRFBlocked` `[engine.go:resolveSameOriginURL]`, and outbound clients are constructed via `restapi.NewSSRFClient` `[engine.go:Run]`.
- **Hard monotonic budgets:** `newBudgetTracker` and `clampBudget` enforce `max_calls`, `max_seconds`, `max_fanout`, `max_pages`, and `max_bytes` using a mutex-protected `budgetTracker`; overrides may only tighten limits and never exceed `storageprofile` ceilings `[engine.go:newBudgetTracker]`.
- **Response byte cap:** `doRawURL` reads each response with `io.LimitReader(resp.Body, exec.budget.maxBytes+1)` and records cumulative bytes via `budget.addBytes` `[engine.go:doRawURL]`.
- **Single 401 re-auth retry:** Only `session_login` and `oauth2_client_credentials` packs retry once on HTTP `401` after calling `exec.engine.auth.Invalidate(exec.target)` `[engine.go:Run]`, `[engine.go:doRawURL]`.
- **Bounded `foreach` fan-out:** `runForeach` rejects item counts exceeding `min(budget.maxFanout, step.MaxFanout)` and bounds worker goroutines to `min(workers, effectiveFanout, len(items))`, canceling sibling workers on the first error `[engine.go:runForeach]`.
- **Async job completion & abort:** `runAsyncJob` requires non-nil `Submit`, `Status`, and `Result` specs; uses exponential backoff capped at `maxBackoff`; defaults `DoneValues` to `completed`/`succeeded`/`done` and `StatusPath` to `status`; fails on `failed`/`error`/`aborted`/`cancelled`/`canceled` without aborting; falls back to `lastStatusBody` if `resultBody` is blank; and triggers `bestEffortAbort` (with independent `context.Background()` and `5s` timeout, still allowlist- and same-origin-checked) on timeout, cancellation, `ErrBudgetExceeded`, or exhausted attempts `[async_job.go:runAsyncJob]`, `[async_job.go:bestEffortAbort]`.
- **Join & derive semantics:** `runJoin` merges right-side keys only where absent on the left object and performs a left join when `step.Map` equals `"left"` (case-insensitive) `[engine.go:runJoin]`. `runDerive` computes `configured_paths` and `active_paths` from `row["paths"]` (`active`/`up`/`online`) or single-row `status` (`active`/`up`/`online`/`ok`) `[engine.go:deriveRow]`.

## Side Effects

- Executes outbound HTTP/HTTPS requests to target storage arrays through `restapi.NewSSRFClient` `[engine.go:Run]`, `[engine.go:doRawURL]`, `[async_job.go:bestEffortAbort]`.
- Reads tenant credentials via `restapi.AuthManager` backed by `vault.CredentialProvider`, attaches cookie jars (`e.auth.JarFor(target)`) when `Apply.CookieJar` is enabled, and invalidates cached auth state on HTTP `401` `[engine.go:NewEngine]`, `[engine.go:Run]`, `[engine.go:doRawURL]`.
- Spawns bounded worker goroutines for `foreach` steps `[engine.go:runForeach]`.

## Verification

- Windows (PowerShell): `cd collectors; go test ./...`
- Linux/CI: `cd collectors && go test ./...`
