# Phase 13–14 Security Sandbox Design (`SEC-13` & `SEC-14`)

**Status:** Audited against on-disk implementation (Phase 16-02)  
**Requirements:** `SEC-13` (Collector Connect-Time SSRF), `SEC-14` (`cel-go` Sandbox & Label Budgets)

---

## 1. `SEC-13` — REST/Redfish Collector Connect-Time SSRF Defense

**Scope:** `collectors/internal/restapi/`

### Controls Verified

1. **Scheme & Host Validation (`collectors/internal/restapi/ssrf.go:58-71`)**
   - `ValidateAndResolveURL` defaults to `https`-only (`scheme != "https" && !(p.AllowHTTP && scheme == "http")`) and rejects empty hosts with `ErrSSRFBlocked` (`ssrf.go:24`).
2. **IP Blocklist (`collectors/internal/restapi/ssrf.go:98-118`)**
   - `checkIPAllowed` normalizes IPv4-mapped IPv6 addresses via `ip.To4()` (`ssrf.go:102-104`) so addresses like `::ffff:169.254.169.254` are evaluated against IPv4 rules.
   - Loopback (`127.0.0.0/8`, `::1`) is blocked unless `AllowLoopbackForTest` is explicitly set (`ssrf.go:105-110`).
   - Link-local unicast (`169.254.0.0/16` cloud metadata, `fe80::/10`), link-local multicast, multicast, and unspecified (`0.0.0.0`, `::`) are unconditionally blocked (`ssrf.go:111-113`).
   - RFC1918 / IPv6 ULA private ranges (`ip.IsPrivate()`) are blocked unless `AllowPrivate` is explicitly enabled (`ssrf.go:114-116`).
3. **DNS Rebinding / TOCTOU Prevention (`collectors/internal/restapi/ssrf.go:140-176`)**
   - `NewSSRFClient` overrides `http.Transport.DialContext` to re-resolve DNS at connect time via `p.Resolver.LookupIPAddr`, validate every returned IP through `checkIPAllowed`, and dial the validated IP directly (`net.JoinHostPort(ip.String(), port)`) rather than re-resolving inside `net.Dialer`.
   - TLS minimum version is pinned to `tls.VersionTLS12` (`ssrf.go:129`).
4. **Redirect Re-Validation (`collectors/internal/restapi/ssrf.go:182-190`)**
   - `CheckRedirect` caps redirects at `DefaultMaxRedirects = 5` (`ssrf.go:19`) and re-runs `ValidateAndResolveURL` on every redirect target, blocking redirects to metadata/loopback/private IPs.
5. **Bounded Timeouts & Response Sizes**
   - `DefaultRequestTimeout = 15 * time.Second` (`ssrf.go:17`) and `DefaultMaxResponseBytes = 16 << 20` (16 MiB, `ssrf.go:18`).
   - `fetchPageWithAuthRetry` (`collectors/internal/restapi/collector.go:197,216-223`) validates each page URL and reads at most `io.LimitReader(resp.Body, maxBytes+1)`.
   - Auth login/logout calls (`collectors/internal/restapi/auth.go:293,372,429`) validate URLs and cap responses at 1 MiB; profile sync (`collectors/internal/restapi/sync.go:113`) caps responses at 8 MiB.

### Test Coverage (`collectors/internal/restapi/ssrf_auth_test.go`)
- `TestConnectTimeSSRFDefense` (`ssrf_auth_test.go:18-102`) verifies blocking of `169.254.169.254`, `127.0.0.1`, `::1`, `::ffff:169.254.169.254`, `http://` when `AllowHTTP=false`, `10.1.2.3` when `AllowPrivate=false`, redirect to `169.254.169.254`, and redirect chains exceeding `MaxRedirects`.
- `TestSessionLoginCacheAndRedaction` (`ssrf_auth_test.go:104-169`) verifies secret redaction in error strings.

---

## 2. `SEC-14` — Universal Mapper `cel-go` Sandbox & Label Budgets

**Scope:** `mapper/`

### Controls Verified

1. **Restricted CEL Environment (`mapper/engine.go:76-101`)**
   - `newCELEnv()` configures `cel.ParserRecursionLimit(32)` (`engine.go:78`) to bound AST depth.
   - Only two read-only map variables are exposed: `item` and `root` (`engine.go:79-80`).
   - Only one custom pure function is registered: `parse_iso_duration_ms(string) -> double` (`engine.go:81-99`). Zero filesystem, network, environment, or OS I/O bindings exist.
2. **AST Validation & Cost Cap (`mapper/engine.go:24,43-74`)**
   - `CompileProfile` compiles every non-GJSON `ValueExpr` via `env.Compile` (`engine.go:60`) and builds programs with `cel.CostLimit(defaultCELCostLimit)` where `defaultCELCostLimit = 10_000` (`engine.go:24,64`), preventing unbounded loops or CPU exhaustion during `cr.prg.Eval` (`engine.go:254`).
   - Note: Evaluation relies on `cel.CostLimit(10_000)` rather than wall-clock context cancellation; this is deterministic and sufficient given the absence of I/O bindings.
3. **Payload & Rule Cardinality Caps (`mapper/profile.go:9-18`, `mapper/engine.go:192-195`)**
   - `MaxRulesPerProfile = 128` (`profile.go:13,92-94`).
   - `MaxItemsPerPayload = 10_000` (`profile.go:14`), enforced with truncation in `Evaluate` (`engine.go:192-195`).
   - Metric names are sanitized (`[A-Za-z0-9._-]`, max 128 bytes) in `sanitizeMetricName` (`profile.go:123-143`).
4. **Engine-Level Label Budget Enforcement (`mapper/profile.go:10-12,69-85`, `mapper/engine.go:346-384`)**
   - `LabelBudget.Normalize()` clamps `MaxLabels` to `<= 16` (`DefaultMaxLabels = 16`) and `MaxValueBytes` to `[16, 128]` (`DefaultMaxValueBytes = 128`).
   - `enforceLabelBudget` (`engine.go:346-373`) sorts keys deterministically, drops labels beyond `MaxLabels`, and truncates keys (`maxLabelKeyBytes = 64`) and values (`MaxValueBytes`) on valid UTF-8 boundaries via `truncateUTF8` (`engine.go:375-384`).

### Test & Fuzz Coverage (`mapper/engine_test.go`)
- `FuzzMapPayload` (`engine_test.go:178-220`) fuzzes arbitrary JSON payloads and `ValueExpr` strings, asserting that `len(s.Labels) <= 16` and `len(v) <= 128` for every emitted `MetricSample`.
