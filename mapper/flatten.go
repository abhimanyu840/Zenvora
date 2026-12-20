package mapper

import (
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"strings"
	"time"
	"unicode"

	ingestv1 "github.com/abhimanyu840/Zenvora/proto/gen/go/zenvora/ingest/v1"
)

type genericJSONSample struct {
	Metric     string            `json:"metric"`
	MetricName string            `json:"metric_name"`
	Name       string            `json:"name"`
	Value      *float64          `json:"value"`
	Unit       string            `json:"unit"`
	Kind       string            `json:"kind"`
	HostID     string            `json:"host_id"`
	Timestamp  any               `json:"timestamp"`
	Labels     map[string]string `json:"labels"`
}

type genericJSONBatch struct {
	HostID    string              `json:"host_id"`
	Source    string              `json:"source"`
	Timestamp any                 `json:"timestamp"`
	Labels    map[string]string   `json:"labels"`
	Metrics   map[string]any      `json:"metrics"`
	Samples   []genericJSONSample `json:"samples"`
}

// FlattenGenericJSON converts profile-less app/storage JSON pushes into MetricSamples grouped by host_id.
// Supported shapes:
//  1. Single sample: {"metric": "...", "value": 42.5, "labels": {...}, "timestamp": "...", "host_id": "..."}
//  2. Metrics map:   {"host_id": "...", "timestamp": "...", "labels": {...}, "metrics": {"iops": 4500.5, "nested": {"x": 1}}}
//  3. Batch list:    {"samples": [...]} or top-level JSON array [...]
func FlattenGenericJSON(
	rawJSON []byte,
	defaultHostID string,
	now time.Time,
) (map[string][]*ingestv1.MetricSample, []string, error) {
	trimmed := strings.TrimSpace(string(rawJSON))
	if trimmed == "" {
		return nil, nil, errors.New("empty JSON payload")
	}
	if strings.TrimSpace(defaultHostID) == "" {
		defaultHostID = DefaultHostID
	}
	if now.IsZero() {
		now = time.Now().UTC()
	}

	budget := LabelBudget{MaxLabels: DefaultMaxLabels, MaxValueBytes: DefaultMaxValueBytes}
	grouped := make(map[string][]*ingestv1.MetricSample)
	var warnings []string

	if strings.HasPrefix(trimmed, "[") {
		var items []genericJSONSample
		if err := json.Unmarshal(rawJSON, &items); err != nil {
			return nil, nil, fmt.Errorf("decode JSON sample array: %w", err)
		}
		appendGenericSamples(items, defaultHostID, now, nil, budget, grouped, &warnings)
		if len(grouped) == 0 {
			return nil, warnings, errors.New("no valid numeric samples found in JSON array")
		}
		return grouped, warnings, nil
	}

	var batch genericJSONBatch
	if err := json.Unmarshal(rawJSON, &batch); err != nil {
		return nil, nil, fmt.Errorf("decode JSON object: %w", err)
	}

	batchHost := strings.TrimSpace(batch.HostID)
	if batchHost == "" {
		batchHost = defaultHostID
	}
	batchTS := parseTimestampAny(batch.Timestamp, now)

	if len(batch.Samples) > 0 {
		appendGenericSamples(batch.Samples, batchHost, batchTS, batch.Labels, budget, grouped, &warnings)
	}

	if len(batch.Metrics) > 0 {
		labels := cloneAndMergeLabels(batch.Labels, nil)
		if strings.TrimSpace(batch.Source) != "" {
			if _, exists := labels["source"]; !exists {
				labels["source"] = batch.Source
			}
		}
		boundedLabels, warn := enforceLabelBudget(labels, budget)
		if warn != "" {
			warnings = append(warnings, warn)
		}
		flat := make(map[string]float64)
		flattenNumericMap("", batch.Metrics, flat, 0)
		for name, val := range flat {
			if len(grouped[batchHost]) >= MaxItemsPerPayload {
				warnings = append(warnings, fmt.Sprintf("truncated metrics map at %d samples", MaxItemsPerPayload))
				break
			}
			cleanName := sanitizeMetricName(name)
			if cleanName == "" {
				continue
			}
			grouped[batchHost] = append(grouped[batchHost], buildMetricSample(cleanName, "", MetricKindGauge, val, batchTS, boundedLabels))
		}
	}

	if len(batch.Samples) == 0 && len(batch.Metrics) == 0 {
		var single genericJSONSample
		if err := json.Unmarshal(rawJSON, &single); err == nil && single.Value != nil {
			appendGenericSamples([]genericJSONSample{single}, defaultHostID, now, nil, budget, grouped, &warnings)
		}
	}

	if len(grouped) == 0 {
		return nil, warnings, errors.New("no valid numeric metrics or samples found in JSON payload")
	}
	return grouped, warnings, nil
}

func appendGenericSamples(
	items []genericJSONSample,
	defaultHost string,
	defaultTS time.Time,
	sharedLabels map[string]string,
	budget LabelBudget,
	grouped map[string][]*ingestv1.MetricSample,
	warnings *[]string,
) {
	if len(items) > MaxItemsPerPayload {
		*warnings = append(*warnings, fmt.Sprintf("truncated sample array from %d to %d", len(items), MaxItemsPerPayload))
		items = items[:MaxItemsPerPayload]
	}
	for i, s := range items {
		rawName := firstNonEmpty(s.MetricName, s.Metric, s.Name)
		name := sanitizeMetricName(rawName)
		if name == "" || s.Value == nil || math.IsNaN(*s.Value) || math.IsInf(*s.Value, 0) {
			*warnings = append(*warnings, fmt.Sprintf("sample[%d]: missing metric name or finite value", i))
			continue
		}
		kind := strings.ToLower(strings.TrimSpace(s.Kind))
		if kind != MetricKindCounter {
			kind = MetricKindGauge
		}
		hostID := firstNonEmpty(s.HostID, defaultHost)
		ts := parseTimestampAny(s.Timestamp, defaultTS)
		merged := cloneAndMergeLabels(sharedLabels, s.Labels)
		bounded, warn := enforceLabelBudget(merged, budget)
		if warn != "" {
			*warnings = append(*warnings, fmt.Sprintf("sample[%d]: %s", i, warn))
		}
		grouped[hostID] = append(grouped[hostID], buildMetricSample(name, s.Unit, kind, *s.Value, ts, bounded))
	}
}

func flattenNumericMap(prefix string, obj map[string]any, out map[string]float64, depth int) {
	if depth > 6 {
		return
	}
	for k, v := range obj {
		key := sanitizeSegment(k)
		if key == "" {
			continue
		}
		fullKey := key
		if prefix != "" {
			fullKey = prefix + "." + key
		}
		switch val := v.(type) {
		case float64:
			if !math.IsNaN(val) && !math.IsInf(val, 0) {
				out[fullKey] = val
			}
		case bool:
			if val {
				out[fullKey] = 1
			} else {
				out[fullKey] = 0
			}
		case map[string]any:
			flattenNumericMap(fullKey, val, out, depth+1)
		}
	}
}

func sanitizeSegment(raw string) string {
	var b strings.Builder
	for _, r := range strings.TrimSpace(raw) {
		if unicode.IsLetter(r) || unicode.IsDigit(r) || r == '_' || r == '-' {
			b.WriteRune(r)
		} else if r == '.' || r == ' ' {
			b.WriteByte('_')
		}
	}
	return b.String()
}

func cloneAndMergeLabels(base, override map[string]string) map[string]string {
	out := make(map[string]string, len(base)+len(override))
	for k, v := range base {
		out[k] = v
	}
	for k, v := range override {
		out[k] = v
	}
	return out
}

func firstNonEmpty(vals ...string) string {
	for _, v := range vals {
		if t := strings.TrimSpace(v); t != "" {
			return t
		}
	}
	return ""
}
