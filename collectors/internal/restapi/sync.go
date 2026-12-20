package restapi

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/abhimanyu840/Zenvora/mapper"
)

type apiProfilesResponse struct {
	Profiles []mapper.Profile `json:"profiles"`
}

type apiTargetRow struct {
	ID           string `json:"id"`
	SiteID       string `json:"site_id"`
	TargetID     string `json:"target_id"`
	ProfileID    string `json:"profile_id"`
	BaseURL      string `json:"base_url"`
	EndpointPath string `json:"endpoint_path"`
	SecretRef    string `json:"secret_ref"`
	AllowPrivate bool   `json:"allow_private"`
	IntervalSec  int    `json:"interval_sec"`
	Enabled      bool   `json:"enabled"`
}

type apiTargetsResponse struct {
	Targets []apiTargetRow `json:"targets"`
}

// ControlPlaneSyncer fetches active REST/Redfish targets and Mapping Profiles from the FastAPI control plane.
type ControlPlaneSyncer struct {
	BaseURL  string
	APIToken string
	TenantID string
	Client   *http.Client
}

// NewControlPlaneSyncer builds a syncer for ZENVORA_API_URL.
func NewControlPlaneSyncer(baseURL, apiToken, tenantID string) *ControlPlaneSyncer {
	return &ControlPlaneSyncer{
		BaseURL:  strings.TrimRight(strings.TrimSpace(baseURL), "/"),
		APIToken: strings.TrimSpace(apiToken),
		TenantID: strings.TrimSpace(tenantID),
		Client:   &http.Client{Timeout: 10 * time.Second},
	}
}

// FetchTargets downloads enabled targets joined with their Mapping Profiles.
func (s *ControlPlaneSyncer) FetchTargets(ctx context.Context) ([]Target, error) {
	if s == nil || s.BaseURL == "" || s.APIToken == "" {
		return nil, nil
	}

	var profResp apiProfilesResponse
	if err := s.getJSON(ctx, s.BaseURL+"/api/v1/telemetry/profiles", &profResp); err != nil {
		return nil, fmt.Errorf("fetch telemetry profiles: %w", err)
	}
	byID := make(map[string]mapper.Profile, len(profResp.Profiles))
	for _, p := range profResp.Profiles {
		byID[p.ID] = p
	}

	var tgtResp apiTargetsResponse
	if err := s.getJSON(ctx, s.BaseURL+"/api/v1/telemetry/targets", &tgtResp); err != nil {
		return nil, fmt.Errorf("fetch telemetry targets: %w", err)
	}

	out := make([]Target, 0, len(tgtResp.Targets))
	for _, row := range tgtResp.Targets {
		if !row.Enabled {
			continue
		}
		prof, ok := byID[row.ProfileID]
		if !ok {
			continue
		}
		out = append(out, Target{
			TenantID:     s.TenantID,
			SiteID:       row.SiteID,
			TargetID:     row.TargetID,
			BaseURL:      row.BaseURL,
			EndpointPath: row.EndpointPath,
			SecretRef:    row.SecretRef,
			AllowPrivate: row.AllowPrivate,
			Profile:      prof,
		})
	}
	return out, nil
}

func (s *ControlPlaneSyncer) getJSON(ctx context.Context, url string, dst any) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+s.APIToken)
	req.Header.Set("Accept", "application/json")

	resp, err := s.Client.Do(req)
	if err != nil {
		return err
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("GET %s returned HTTP %d", url, resp.StatusCode)
	}
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 8<<20))
	if err != nil {
		return err
	}
	return json.Unmarshal(raw, dst)
}
