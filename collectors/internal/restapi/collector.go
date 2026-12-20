package restapi

import (
	"context"
	"crypto/x509"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/abhimanyu840/Zenvora/collectors/internal/vault"
	"github.com/abhimanyu840/Zenvora/mapper"
	ingestv1 "github.com/abhimanyu840/Zenvora/proto/gen/go/zenvora/ingest/v1"
	"github.com/tidwall/gjson"
	"google.golang.org/protobuf/types/known/timestamppb"
)

const (
	defaultMaxPages = 25
	hardMaxPages    = 100
)

// ErrAsyncJobUnsupported marks the explicit v1 boundary for 202 Accepted async export APIs.
var ErrAsyncJobUnsupported = errors.New("async export jobs (202 Accepted) are unsupported in generic v1 restapi profiles")

// Target describes a remote REST/Redfish/Swordfish API polling target.
type Target struct {
	TenantID             string
	SiteID               string
	TargetID             string
	BaseURL              string
	EndpointPath         string
	SecretRef            string
	AllowPrivate         bool
	AllowHTTP            bool
	AllowLoopbackForTest bool
	RootCAs              *x509.CertPool
	Profile              mapper.Profile
}

func (t Target) ssrfPolicy() SSRFPolicy {
	return SSRFPolicy{
		AllowPrivate:         t.AllowPrivate,
		AllowHTTP:            t.AllowHTTP,
		AllowLoopbackForTest: t.AllowLoopbackForTest,
		RootCAs:              t.RootCAs,
	}
}

// Collector polls arbitrary REST/Redfish JSON APIs using declarative Mapping Profiles.
type Collector struct {
	auth *AuthManager

	mu       sync.RWMutex
	compiled map[string]*mapper.CompiledProfile
}

// NewCollector creates a universal restapi/Redfish Collector.
func NewCollector(creds vault.CredentialProvider) *Collector {
	return &Collector{
		auth:     NewAuthManager(creds),
		compiled: make(map[string]*mapper.CompiledProfile),
	}
}

func (c *Collector) getCompiled(p mapper.Profile) (*mapper.CompiledProfile, error) {
	key := fmt.Sprintf("%s:%s:%d", p.ID, p.Name, p.Version)
	c.mu.RLock()
	if cp, ok := c.compiled[key]; ok {
		c.mu.RUnlock()
		return cp, nil
	}
	c.mu.RUnlock()

	cp, err := mapper.CompileProfile(p)
	if err != nil {
		return nil, err
	}
	c.mu.Lock()
	if len(c.compiled) >= 1024 {
		clear(c.compiled)
	}
	c.compiled[key] = cp
	c.mu.Unlock()
	return cp, nil
}

// Collect polls target (following configured auth and pagination) and emits normalized metric Envelopes.
func (c *Collector) Collect(ctx context.Context, target Target) ([]*ingestv1.Envelope, error) {
	if strings.TrimSpace(target.TenantID) == "" || strings.TrimSpace(target.TargetID) == "" {
		return nil, errors.New("tenant_id and target_id are required")
	}
	cp, err := c.getCompiled(target.Profile)
	if err != nil {
		return nil, fmt.Errorf("compile profile: %w", err)
	}

	policy := target.ssrfPolicy().normalized()
	client := NewSSRFClient(policy)

	startURL, err := resolveURL(target.BaseURL, target.EndpointPath)
	if err != nil {
		return nil, fmt.Errorf("resolve start url: %w", err)
	}

	maxPages := target.Profile.PaginationConfig.MaxPages
	if maxPages <= 0 {
		maxPages = defaultMaxPages
	}
	if maxPages > hardMaxPages {
		maxPages = hardMaxPages
	}

	pageType := strings.ToLower(strings.TrimSpace(target.Profile.PaginationConfig.Type))
	if pageType == "" {
		pageType = "none"
	}

	groupedAll := make(map[string][]*ingestv1.MetricSample)
	nextURL := startURL
	offset := 0
	seenURLs := make(map[string]struct{})
	now := time.Now().UTC()

	for page := 0; page < maxPages && nextURL != ""; page++ {
		if _, visited := seenURLs[nextURL]; visited {
			break
		}
		seenURLs[nextURL] = struct{}{}

		body, err := c.fetchPageWithAuthRetry(ctx, client, nextURL, target, policy.MaxResponseBytes)
		if err != nil {
			return nil, err
		}

		grouped, _, err := cp.Evaluate(body, target.TargetID, now)
		if err != nil {
			return nil, fmt.Errorf("evaluate page %d: %w", page+1, err)
		}

		pageSamples := 0
		for hostID, samples := range grouped {
			groupedAll[hostID] = append(groupedAll[hostID], samples...)
			pageSamples += len(samples)
		}

		if pageType == "none" || pageSamples == 0 {
			break
		}

		next, err := computeNextPageURL(target, startURL, nextURL, body, &offset, pageSamples)
		if err != nil {
			return nil, err
		}
		nextURL = next
	}

	if len(groupedAll) == 0 {
		return nil, nil
	}

	hosts := make([]string, 0, len(groupedAll))
	for h := range groupedAll {
		hosts = append(hosts, h)
	}
	sort.Strings(hosts)

	sentAt := timestamppb.New(now)
	envelopes := make([]*ingestv1.Envelope, 0, len(hosts))
	for _, hostID := range hosts {
		envelopes = append(envelopes, &ingestv1.Envelope{
			TenantId:      target.TenantID,
			HostId:        hostID,
			SchemaVersion: 1,
			SentAt:        sentAt,
			Payload: &ingestv1.Envelope_Metrics{
				Metrics: &ingestv1.MetricBatch{Samples: groupedAll[hostID]},
			},
		})
	}
	return envelopes, nil
}

func (c *Collector) fetchPageWithAuthRetry(
	ctx context.Context,
	client *http.Client,
	pageURL string,
	target Target,
	maxBytes int64,
) ([]byte, error) {
	// [HUMAN REVIEW] Connect-time SSRF validation on every GET/POST and paginated next_link URL.
	if _, _, err := ValidateAndResolveURL(ctx, pageURL, target.ssrfPolicy()); err != nil {
		return nil, err
	}

	method := strings.ToUpper(strings.TrimSpace(target.Profile.RequestMethod))
	if method == "" {
		method = http.MethodGet
	}

	for attempt := 0; attempt < 2; attempt++ {
		var bodyReader io.Reader
		if method == http.MethodPost {
			bodyReader = strings.NewReader(target.Profile.RequestBody)
		}
		req, err := http.NewRequestWithContext(ctx, method, pageURL, bodyReader)
		if err != nil {
			return nil, err
		}
		req.Header.Set("Accept", "application/json")
		for k, v := range target.Profile.RequestHeaders {
			key := strings.TrimSpace(k)
			if key == "" || strings.EqualFold(key, "Host") || strings.EqualFold(key, "Content-Length") {
				continue
			}
			req.Header.Set(key, v)
		}
		if method == http.MethodPost && req.Header.Get("Content-Type") == "" {
			req.Header.Set("Content-Type", "application/json")
		}
		// Apply auth after custom RequestHeaders so credentials/tokens cannot be overwritten.
		if err := c.auth.Apply(ctx, client, req, target); err != nil {
			return nil, err
		}

		resp, err := client.Do(req)
		if err != nil {
			return nil, fmt.Errorf("http %s failed: %w", strings.ToLower(method), err)
		}

		body, readErr := io.ReadAll(io.LimitReader(resp.Body, maxBytes+1))
		_ = resp.Body.Close()
		if readErr != nil {
			return nil, fmt.Errorf("read response body: %w", readErr)
		}
		if int64(len(body)) > maxBytes {
			return nil, fmt.Errorf("response body exceeded %d byte limit", maxBytes)
		}

		if resp.StatusCode == http.StatusUnauthorized && attempt == 0 {
			authType := strings.ToLower(strings.TrimSpace(target.Profile.AuthConfig.Type))
			if authType == "session_login" || authType == "oauth2_client_credentials" {
				c.auth.Invalidate(target)
				continue
			}
		}
		if resp.StatusCode == http.StatusAccepted {
			return nil, ErrAsyncJobUnsupported
		}
		if resp.StatusCode < 200 || resp.StatusCode >= 300 {
			return nil, fmt.Errorf("target %s returned HTTP %d", target.TargetID, resp.StatusCode)
		}
		return body, nil
	}
	return nil, fmt.Errorf("target %s unauthorized after token refresh", target.TargetID)
}

func gjsonGetPathOrLiteral(body []byte, path string) gjson.Result {
	res := gjson.GetBytes(body, path)
	if res.Exists() {
		return res
	}
	if strings.Contains(path, ".") && !strings.Contains(path, `\.`) {
		escaped := strings.ReplaceAll(path, ".", `\.`)
		if lit := gjson.GetBytes(body, escaped); lit.Exists() {
			return lit
		}
	}
	return res
}

func computeNextPageURL(
	target Target,
	startURL string,
	currentURL string,
	body []byte,
	offset *int,
	pageSamples int,
) (string, error) {
	pcfg := target.Profile.PaginationConfig
	switch strings.ToLower(strings.TrimSpace(pcfg.Type)) {
	case "next_link":
		path := strings.TrimSpace(pcfg.NextPath)
		if path == "" {
			path = "@odata.nextLink"
		}
		res := gjsonGetPathOrLiteral(body, path)
		if !res.Exists() || strings.TrimSpace(res.String()) == "" {
			return "", nil
		}
		resolved, err := resolveURL(currentURL, res.String())
		if err != nil {
			return "", err
		}
		// Ensure pagination links stay on the same scheme+host as BaseURL.
		baseU, err := url.Parse(target.BaseURL)
		if err != nil {
			return "", err
		}
		nextU, err := url.Parse(resolved)
		if err != nil {
			return "", err
		}
		if !strings.EqualFold(baseU.Scheme, nextU.Scheme) || !strings.EqualFold(baseU.Host, nextU.Host) {
			return "", fmt.Errorf("%w: pagination next_link escaped origin %s", ErrSSRFBlocked, nextU.Host)
		}
		return resolved, nil

	case "cursor":
		path := strings.TrimSpace(pcfg.NextPath)
		if path == "" {
			return "", nil
		}
		res := gjsonGetPathOrLiteral(body, path)
		if !res.Exists() || strings.TrimSpace(res.String()) == "" {
			return "", nil
		}
		u, err := url.Parse(startURL)
		if err != nil {
			return "", err
		}
		param := strings.TrimSpace(pcfg.OffsetParam)
		if param == "" {
			param = "cursor"
		}
		q := u.Query()
		q.Set(param, res.String())
		u.RawQuery = q.Encode()
		return u.String(), nil

	case "offset":
		*offset += pageSamples
		u, err := url.Parse(startURL)
		if err != nil {
			return "", err
		}
		param := strings.TrimSpace(pcfg.OffsetParam)
		if param == "" {
			param = "offset"
		}
		q := u.Query()
		q.Set(param, strconv.Itoa(*offset))
		u.RawQuery = q.Encode()
		return u.String(), nil

	default:
		return "", nil
	}
}
