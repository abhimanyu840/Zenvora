package mapper

import (
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"cel.dev/cel-go/cel"
	"cel.dev/cel-go/common/types"
	"cel.dev/cel-go/common/types/ref"
	ingestv1 "github.com/abhimanyu840/Zenvora/proto/gen/go/zenvora/ingest/v1"
	"github.com/tidwall/gjson"
	"google.golang.org/protobuf/types/known/timestamppb"
)

const (
	defaultCELCostLimit uint64 = 10_000
	maxLabelKeyBytes           = 64
)

var isoDurationRe = regexp.MustCompile(`^PT(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?$`)

type compiledRule struct {
	rule      MappingRule
	gjsonOnly bool
	prg       cel.Program
}

// CompiledProfile holds precompiled CEL programs and validated rules for fast evaluation.
type CompiledProfile struct {
	Profile Profile
	rules   []compiledRule
}

// CompileProfile validates p and compiles all non-path CEL expressions with a cost cap.
func CompileProfile(p Profile) (*CompiledProfile, error) {
	norm, err := p.Validate()
	if err != nil {
		return nil, err
	}

	env, err := newCELEnv()
	if err != nil {
		return nil, fmt.Errorf("create cel env: %w", err)
	}

	compiled := make([]compiledRule, len(norm.MappingRules))
	for i, r := range norm.MappingRules {
		cr := compiledRule{rule: r}
		if isSimpleGJSONPath(r.ValueExpr) {
			cr.gjsonOnly = true
		} else {
			ast, iss := env.Compile(r.ValueExpr)
			if iss != nil && iss.Err() != nil {
				return nil, fmt.Errorf("compile rule[%d] (%s) value_expr: %w", i, r.MetricName, iss.Err())
			}
			prg, err := env.Program(ast, cel.CostLimit(defaultCELCostLimit))
			if err != nil {
				return nil, fmt.Errorf("build cel program rule[%d] (%s): %w", i, r.MetricName, err)
			}
			cr.prg = prg
		}
		compiled[i] = cr
	}

	return &CompiledProfile{Profile: norm, rules: compiled}, nil
}

func newCELEnv() (*cel.Env, error) {
	return cel.NewEnv(
		cel.ParserRecursionLimit(32),
		cel.Variable("item", cel.MapType(cel.StringType, cel.DynType)),
		cel.Variable("root", cel.MapType(cel.StringType, cel.DynType)),
		cel.Function(
			"parse_iso_duration_ms",
			cel.Overload(
				"parse_iso_duration_ms_string",
				[]*cel.Type{cel.StringType},
				cel.DoubleType,
				cel.UnaryBinding(func(arg ref.Val) ref.Val {
					s, ok := arg.Value().(string)
					if !ok {
						return types.NewErr("parse_iso_duration_ms expects string")
					}
					ms, err := parseISODurationMS(s)
					if err != nil {
						return types.NewErr("%v", err)
					}
					return types.Double(ms)
				}),
			),
		),
	)
}

func parseISODurationMS(s string) (float64, error) {
	m := isoDurationRe.FindStringSubmatch(strings.TrimSpace(s))
	if m == nil || (m[1] == "" && m[2] == "" && m[3] == "") {
		return 0, fmt.Errorf("invalid ISO-8601 duration %q", s)
	}
	var totalSec float64
	if m[1] != "" {
		h, err := strconv.ParseFloat(m[1], 64)
		if err != nil {
			return 0, err
		}
		totalSec += h * 3600
	}
	if m[2] != "" {
		mins, err := strconv.ParseFloat(m[2], 64)
		if err != nil {
			return 0, err
		}
		totalSec += mins * 60
	}
	if m[3] != "" {
		sec, err := strconv.ParseFloat(m[3], 64)
		if err != nil {
			return 0, err
		}
		totalSec += sec
	}
	return totalSec * 1000.0, nil
}

func isSimpleGJSONPath(expr string) bool {
	return !strings.ContainsAny(expr, " \t\n\r()+*/%?:=!<>!&|\"'[]")
}

// Evaluate extracts metrics from rawJSON using the compiled profile, returning samples grouped by host_id.
func (cp *CompiledProfile) Evaluate(
	rawJSON []byte,
	defaultHostID string,
	now time.Time,
) (map[string][]*ingestv1.MetricSample, []string, error) {
	if !gjson.ValidBytes(rawJSON) {
		return nil, nil, errors.New("invalid JSON payload")
	}
	if strings.TrimSpace(defaultHostID) == "" {
		defaultHostID = DefaultHostID
	}
	if now.IsZero() {
		now = time.Now().UTC()
	}

	var rootMap map[string]any
	needsRootMap := false
	for _, cr := range cp.rules {
		if !cr.gjsonOnly {
			needsRootMap = true
			break
		}
	}
	if needsRootMap {
		if err := json.Unmarshal(rawJSON, &rootMap); err != nil {
			rootMap = map[string]any{}
		}
	}

	grouped := make(map[string][]*ingestv1.MetricSample)
	var warnings []string

	for _, cr := range cp.rules {
		var items []gjson.Result
		if cr.rule.ArrayPath == "" {
			res := gjson.ParseBytes(rawJSON)
			if res.IsArray() {
				items = res.Array()
			} else if res.IsObject() {
				items = []gjson.Result{res}
			}
		} else {
			res := gjson.GetBytes(rawJSON, cr.rule.ArrayPath)
			if !res.Exists() {
				warnings = append(warnings, fmt.Sprintf("rule %q: array_path %q matched nothing", cr.rule.MetricName, cr.rule.ArrayPath))
				continue
			}
			if res.IsArray() {
				items = res.Array()
			} else {
				items = []gjson.Result{res}
			}
		}

		if len(items) > MaxItemsPerPayload {
			warnings = append(warnings, fmt.Sprintf("rule %q: truncated items from %d to %d", cr.rule.MetricName, len(items), MaxItemsPerPayload))
			items = items[:MaxItemsPerPayload]
		}

		for idx, item := range items {
			val, err := evalRuleValue(cr, item, rootMap)
			if err != nil {
				warnings = append(warnings, fmt.Sprintf("rule %q item[%d]: %v", cr.rule.MetricName, idx, err))
				continue
			}

			rawLabels := make(map[string]string, len(cr.rule.Labels))
			for k, path := range cr.rule.Labels {
				lv := item.Get(path)
				if lv.Exists() && lv.Type != gjson.Null {
					rawLabels[k] = lv.String()
				}
			}
			labels, budgetWarn := enforceLabelBudget(rawLabels, cp.Profile.LabelBudget)
			if budgetWarn != "" {
				warnings = append(warnings, fmt.Sprintf("rule %q item[%d]: %s", cr.rule.MetricName, idx, budgetWarn))
			}

			hostID := defaultHostID
			if cr.rule.HostIDPath != "" {
				if hv := item.Get(cr.rule.HostIDPath); hv.Exists() && strings.TrimSpace(hv.String()) != "" {
					hostID = truncateUTF8(strings.TrimSpace(hv.String()), DefaultMaxValueBytes)
				}
			} else if hv, ok := labels["host_id"]; ok && strings.TrimSpace(hv) != "" {
				hostID = strings.TrimSpace(hv)
			}

			ts := parseTimestampResult(item, cr.rule.TimestampPath, now)
			sample := buildMetricSample(cr.rule.MetricName, cr.rule.Unit, cr.rule.Kind, val, ts, labels)
			grouped[hostID] = append(grouped[hostID], sample)
		}
	}

	return grouped, warnings, nil
}

func evalRuleValue(cr compiledRule, item gjson.Result, rootMap map[string]any) (float64, error) {
	if cr.gjsonOnly {
		v := item.Get(cr.rule.ValueExpr)
		if !v.Exists() {
			return 0, fmt.Errorf("path %q missing", cr.rule.ValueExpr)
		}
		if v.Type != gjson.Number {
			return 0, fmt.Errorf("path %q is not numeric", cr.rule.ValueExpr)
		}
		f := v.Float()
		if math.IsNaN(f) || math.IsInf(f, 0) {
			return 0, errors.New("non-finite float")
		}
		return f, nil
	}

	var itemMap map[string]any
	if err := json.Unmarshal([]byte(item.Raw), &itemMap); err != nil {
		return 0, fmt.Errorf("decode item for cel: %w", err)
	}
	out, _, err := cr.prg.Eval(map[string]any{
		"item": itemMap,
		"root": rootMap,
	})
	if err != nil {
		return 0, fmt.Errorf("cel eval: %w", err)
	}
	f, err := celValToFloat(out)
	if err != nil {
		return 0, err
	}
	if math.IsNaN(f) || math.IsInf(f, 0) {
		return 0, errors.New("non-finite float")
	}
	return f, nil
}

func celValToFloat(v ref.Val) (float64, error) {
	switch x := v.Value().(type) {
	case float64:
		return x, nil
	case float32:
		return float64(x), nil
	case int64:
		return float64(x), nil
	case uint64:
		return float64(x), nil
	case int:
		return float64(x), nil
	case bool:
		if x {
			return 1, nil
		}
		return 0, nil
	default:
		return 0, fmt.Errorf("cel result type %T is not numeric", v.Value())
	}
}

func parseTimestampResult(item gjson.Result, path string, fallback time.Time) time.Time {
	if path == "" {
		return fallback
	}
	res := item.Get(path)
	if !res.Exists() {
		return fallback
	}
	return parseTimestampAny(res.Value(), fallback)
}

func parseTimestampAny(val any, fallback time.Time) time.Time {
	switch v := val.(type) {
	case string:
		s := strings.TrimSpace(v)
		if s == "" {
			return fallback
		}
		if t, err := time.Parse(time.RFC3339Nano, s); err == nil {
			return t.UTC()
		}
		if t, err := time.Parse(time.RFC3339, s); err == nil {
			return t.UTC()
		}
		if num, err := strconv.ParseFloat(s, 64); err == nil {
			return unixNumberToTime(num, fallback)
		}
	case float64:
		return unixNumberToTime(v, fallback)
	case int64:
		return unixNumberToTime(float64(v), fallback)
	}
	return fallback
}

func unixNumberToTime(num float64, fallback time.Time) time.Time {
	if num <= 0 || math.IsNaN(num) || math.IsInf(num, 0) {
		return fallback
	}
	switch {
	case num >= 1e18:
		return time.Unix(0, int64(num)).UTC()
	case num >= 1e15:
		return time.UnixMicro(int64(num)).UTC()
	case num >= 1e12:
		return time.UnixMilli(int64(num)).UTC()
	default:
		sec := int64(num)
		nsec := int64((num - float64(sec)) * 1e9)
		return time.Unix(sec, nsec).UTC()
	}
}

func enforceLabelBudget(raw map[string]string, budget LabelBudget) (map[string]string, string) {
	b := budget.Normalize()
	if len(raw) == 0 {
		return map[string]string{}, ""
	}
	keys := make([]string, 0, len(raw))
	for k := range raw {
		if strings.TrimSpace(k) != "" {
			keys = append(keys, k)
		}
	}
	sort.Strings(keys)

	out := make(map[string]string, min(len(keys), b.MaxLabels))
	var warn string
	for _, k := range keys {
		if len(out) >= b.MaxLabels {
			warn = fmt.Sprintf("label budget max_labels=%d reached; dropped extra labels", b.MaxLabels)
			break
		}
		cleanKey := truncateUTF8(strings.TrimSpace(k), maxLabelKeyBytes)
		cleanVal := truncateUTF8(raw[k], b.MaxValueBytes)
		if cleanKey != "" {
			out[cleanKey] = cleanVal
		}
	}
	return out, warn
}

func truncateUTF8(s string, maxBytes int) string {
	if len(s) <= maxBytes {
		return s
	}
	b := []byte(s)[:maxBytes]
	for len(b) > 0 && !utf8.Valid(b) {
		b = b[:len(b)-1]
	}
	return string(b)
}

func buildMetricSample(
	name string,
	unit string,
	kind string,
	val float64,
	ts time.Time,
	labels map[string]string,
) *ingestv1.MetricSample {
	pbKind := ingestv1.MetricKind_METRIC_KIND_GAUGE
	var counterVal uint64
	if strings.EqualFold(kind, MetricKindCounter) {
		pbKind = ingestv1.MetricKind_METRIC_KIND_COUNTER
		if val >= 0 {
			counterVal = uint64(val)
		}
	}
	return &ingestv1.MetricSample{
		MetricName:   name,
		Unit:         truncateUTF8(strings.TrimSpace(unit), 32),
		Kind:         pbKind,
		Labels:       labels,
		Timestamp:    timestamppb.New(ts.UTC()),
		Value:        val,
		CounterValue: counterVal,
	}
}
