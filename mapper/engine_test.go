package mapper

import (
	"math"
	"testing"
	"time"

	ingestv1 "github.com/abhimanyu840/Zenvora/proto/gen/go/zenvora/ingest/v1"
)

func TestCompileAndEvaluateVendorPresets(t *testing.T) {
	now := time.Date(2026, 12, 6, 12, 0, 0, 0, time.UTC)

	t.Run("NetApp ONTAP nested iops.total", func(t *testing.T) {
		cp, err := CompileProfile(Profile{
			Name:         "netapp-ontap-rest",
			VendorFamily: "netapp_ontap",
			MappingRules: []MappingRule{
				{
					ArrayPath:     "records",
					MetricName:    "storage.ontap.iops.total",
					Unit:          "iops",
					Kind:          "gauge",
					ValueExpr:     "iops.total",
					TimestampPath: "timestamp",
					Labels:        map[string]string{"volume_uuid": "uuid", "volume_name": "name"},
				},
			},
		})
		if err != nil {
			t.Fatalf("CompileProfile: %v", err)
		}
		payload := []byte(`{"records":[{"uuid":"vol-1","name":"prod_db","timestamp":"2026-12-06T10:00:00Z","iops":{"total":1692}}]}`)
		grouped, warnings, err := cp.Evaluate(payload, "ontap-cluster-1", now)
		if err != nil {
			t.Fatalf("Evaluate: %v", err)
		}
		if len(warnings) != 0 {
			t.Fatalf("unexpected warnings: %v", warnings)
		}
		samples := grouped["ontap-cluster-1"]
		if len(samples) != 1 || samples[0].Value != 1692 {
			t.Fatalf("unexpected samples: %+v", samples)
		}
		if samples[0].Labels["volume_name"] != "prod_db" {
			t.Fatalf("expected label volume_name=prod_db, got %+v", samples[0].Labels)
		}
	})

	t.Run("Redfish CEL ISO-8601 duration conversion", func(t *testing.T) {
		cp, err := CompileProfile(Profile{
			Name:         "redfish-vol-latency",
			VendorFamily: "redfish",
			MappingRules: []MappingRule{
				{
					MetricName: "storage.volume.read_latency_ms",
					Unit:       "ms",
					Kind:       "gauge",
					ValueExpr:  `parse_iso_duration_ms(item.AverageLatencyRead)`,
					Labels:     map[string]string{"volume_id": "Id"},
				},
			},
		})
		if err != nil {
			t.Fatalf("CompileProfile: %v", err)
		}
		payload := []byte(`{"Id":"Vol1","AverageLatencyRead":"PT0.00042S"}`)
		grouped, warnings, err := cp.Evaluate(payload, "redfish-1", now)
		if err != nil {
			t.Fatalf("Evaluate: %v", err)
		}
		if len(warnings) != 0 {
			t.Fatalf("unexpected warnings: %v", warnings)
		}
		got := grouped["redfish-1"][0].Value
		if math.Abs(got-0.42) > 1e-6 {
			t.Fatalf("expected 0.42 ms, got %v", got)
		}
	})

	t.Run("Brocade FOS hyphenated key counter", func(t *testing.T) {
		cp, err := CompileProfile(Profile{
			Name:         "brocade-fos-rest",
			VendorFamily: "switch_rest",
			MappingRules: []MappingRule{
				{
					ArrayPath:  "Response.fibrechannel-statistics",
					MetricName: "san.fc.rx_frames",
					Unit:       "frames",
					Kind:       "counter",
					ValueExpr:  "in-frames",
					Labels:     map[string]string{"port_name": "name"},
				},
			},
		})
		if err != nil {
			t.Fatalf("CompileProfile: %v", err)
		}
		payload := []byte(`{"Response":{"fibrechannel-statistics":[{"name":"0/1","in-frames":987654}]}}`)
		grouped, _, err := cp.Evaluate(payload, "san-sw-01", now)
		if err != nil {
			t.Fatalf("Evaluate: %v", err)
		}
		s := grouped["san-sw-01"][0]
		if s.Kind != ingestv1.MetricKind_METRIC_KIND_COUNTER || s.CounterValue != 987654 {
			t.Fatalf("unexpected counter sample: %+v", s)
		}
	})

	t.Run("Hitachi Ops Center host_id override & label budget", func(t *testing.T) {
		cp, err := CompileProfile(Profile{
			Name:         "hitachi-ops-center-analyzer",
			VendorFamily: "hitachi_ops_center",
			LabelBudget:  LabelBudget{MaxLabels: 1, MaxValueBytes: 16},
			MappingRules: []MappingRule{
				{
					ArrayPath:  "data",
					MetricName: "storage.hitachi.iops",
					ValueExpr:  "iops",
					HostIDPath: "storageSerial",
					Labels:     map[string]string{"a_serial": "storageSerial", "b_resource": "resourceId"},
				},
			},
		})
		if err != nil {
			t.Fatalf("CompileProfile: %v", err)
		}
		payload := []byte(`{"data":[{"storageSerial":"VSP-360-001122334455","resourceId":"vol-001","iops":4500.5}]}`)
		grouped, warnings, err := cp.Evaluate(payload, "fallback", now)
		if err != nil {
			t.Fatalf("Evaluate: %v", err)
		}
		samples := grouped["VSP-360-001122334455"]
		if len(samples) != 1 || len(samples[0].Labels) != 1 {
			t.Fatalf("expected 1 sample with 1 label, got %+v", samples)
		}
		if len(samples[0].Labels["a_serial"]) > 16 {
			t.Fatalf("expected truncated label <=16B, got %q", samples[0].Labels["a_serial"])
		}
		if len(warnings) == 0 {
			t.Fatal("expected label budget warning")
		}
	})
}

func TestFlattenGenericJSONVariants(t *testing.T) {
	now := time.Date(2026, 12, 6, 12, 0, 0, 0, time.UTC)

	opsCenterPush := []byte(`{
		"source": "Hitachi-OpsCenter",
		"host_id": "vsp-360-array-01",
		"timestamp": "2026-12-06T12:00:00Z",
		"metrics": {
			"iops": 4500.5,
			"throughput_mbps": 320.4,
			"response_time_ms": 1.2
		},
		"labels": {"storageSerial": "300123", "resourceType": "Volume"}
	}`)
	grouped, _, err := FlattenGenericJSON(opsCenterPush, "fallback", now)
	if err != nil {
		t.Fatalf("FlattenGenericJSON metrics map: %v", err)
	}
	if len(grouped["vsp-360-array-01"]) != 3 {
		t.Fatalf("expected 3 flattened metrics, got %d", len(grouped["vsp-360-array-01"]))
	}

	single := []byte(`{"metric":"app.queue.depth","value":17,"host_id":"worker-2","labels":{"queue":"orders"}}`)
	grouped2, _, err := FlattenGenericJSON(single, "fallback", now)
	if err != nil {
		t.Fatalf("FlattenGenericJSON single: %v", err)
	}
	if grouped2["worker-2"][0].MetricName != "app.queue.depth" || grouped2["worker-2"][0].Value != 17 {
		t.Fatalf("unexpected single sample: %+v", grouped2["worker-2"][0])
	}
}

func FuzzMapPayload(f *testing.F) {
	f.Add([]byte(`{"volumes":[{"id":"v1","iops":100,"labels":{"tier":"gold"}}]}`), "item.iops * 2.0")
	f.Add([]byte(`{"metric":"app.depth","value":42}`), "item.value")
	f.Add([]byte(`not-json`), "1 + 1")

	now := time.Date(2026, 12, 6, 12, 0, 0, 0, time.UTC)
	f.Fuzz(func(t *testing.T, payload []byte, expr string) {
		p := Profile{
			Name:         "fuzz-profile",
			VendorFamily: "custom_json",
			LabelBudget:  LabelBudget{MaxLabels: 16, MaxValueBytes: 128},
			MappingRules: []MappingRule{
				{
					ArrayPath:  "volumes",
					MetricName: "fuzz.metric",
					Kind:       "gauge",
					ValueExpr:  expr,
					Labels:     map[string]string{"id": "id"},
				},
			},
		}
		compiled, err := CompileProfile(p)
		if err != nil {
			return
		}
		grouped, _, err := compiled.Evaluate(payload, "fuzz-host", now)
		if err != nil {
			return
		}
		for _, samples := range grouped {
			for _, s := range samples {
				if len(s.Labels) > 16 {
					t.Fatalf("label budget exceeded: %d > 16", len(s.Labels))
				}
				for _, v := range s.Labels {
					if len(v) > 128 {
						t.Fatalf("label value exceeded 128 bytes: %d", len(v))
					}
				}
			}
		}
	})
}
