use std::path::PathBuf;

use opentelemetry_proto::tonic::collector::logs::v1::ExportLogsServiceRequest;
use opentelemetry_proto::tonic::collector::metrics::v1::ExportMetricsServiceRequest;
use opentelemetry_proto::tonic::common::v1::{any_value, AnyValue, KeyValue};
use opentelemetry_proto::tonic::logs::v1::{LogRecord as OtlpLogRecord, ResourceLogs, ScopeLogs};
use opentelemetry_proto::tonic::metrics::v1::{
    metric::Data, number_data_point::Value, Gauge, Metric, NumberDataPoint, ResourceMetrics,
    ScopeMetrics,
};
use opentelemetry_proto::tonic::resource::v1::Resource;
use prost::Message;

use crate::proto::envelope::Payload;
use crate::proto::Envelope;
use crate::sink::{http_post_bytes, parse_http_url, OutputSink, SinkFuture};

#[derive(Debug, Clone)]
pub struct OtlpSinkConfig {
    pub dest_id: String,
    pub endpoint: String,
    pub bearer_token: Option<String>,
    pub ca_cert_path: Option<PathBuf>,
}

pub struct OtlpSink {
    config: OtlpSinkConfig,
}

impl OtlpSink {
    pub fn new(config: OtlpSinkConfig) -> Result<Self, String> {
        let _ = parse_http_url(&config.endpoint)?;
        Ok(Self { config })
    }
}

fn kv(key: &str, value: &str) -> KeyValue {
    KeyValue {
        key: key.to_owned(),
        value: Some(AnyValue {
            value: Some(any_value::Value::StringValue(value.to_owned())),
        }),
        key_strindex: 0,
    }
}

fn ts_nanos(seconds: i64, nanos: i32) -> u64 {
    let s = u64::try_from(seconds.max(0)).unwrap_or(0);
    let n = u64::try_from(nanos.max(0)).unwrap_or(0);
    s.saturating_mul(1_000_000_000).saturating_add(n)
}

pub fn envelope_to_otlp_metrics(envelope: &Envelope) -> ExportMetricsServiceRequest {
    let mut metrics = Vec::new();
    let default_ns = envelope
        .sent_at
        .as_ref()
        .map(|ts| ts_nanos(ts.seconds, ts.nanos))
        .unwrap_or(0);

    if let Some(Payload::Metrics(batch)) = &envelope.payload {
        for sample in &batch.samples {
            let mut attrs = Vec::with_capacity(sample.labels.len());
            for (k, v) in &sample.labels {
                attrs.push(kv(k, v));
            }
            let time_unix_nano = sample
                .timestamp
                .as_ref()
                .map(|ts| ts_nanos(ts.seconds, ts.nanos))
                .unwrap_or(default_ns);
            let val = if sample.value.is_finite() {
                sample.value
            } else {
                0.0
            };

            metrics.push(Metric {
                name: sample.metric_name.clone(),
                description: String::new(),
                unit: sample.unit.clone(),
                metadata: Vec::new(),
                data: Some(Data::Gauge(Gauge {
                    data_points: vec![NumberDataPoint {
                        attributes: attrs,
                        start_time_unix_nano: time_unix_nano,
                        time_unix_nano,
                        exemplars: Vec::new(),
                        flags: 0,
                        value: Some(Value::AsDouble(val)),
                    }],
                })),
            });
        }
    }

    ExportMetricsServiceRequest {
        resource_metrics: vec![ResourceMetrics {
            resource: Some(Resource {
                attributes: vec![
                    kv("service.name", "zenvora-agent"),
                    kv("host.id", &envelope.host_id),
                    kv("tenant.id", &envelope.tenant_id),
                ],
                dropped_attributes_count: 0,
                entity_refs: Vec::new(),
            }),
            scope_metrics: vec![ScopeMetrics {
                scope: None,
                metrics,
                schema_url: String::new(),
            }],
            schema_url: String::new(),
        }],
    }
}

pub fn envelope_to_otlp_logs(envelope: &Envelope) -> ExportLogsServiceRequest {
    let mut log_records = Vec::new();
    let default_ns = envelope
        .sent_at
        .as_ref()
        .map(|ts| ts_nanos(ts.seconds, ts.nanos))
        .unwrap_or(0);

    if let Some(Payload::Logs(batch)) = &envelope.payload {
        for rec in &batch.records {
            let time_unix_nano = rec
                .timestamp
                .as_ref()
                .map(|ts| ts_nanos(ts.seconds, ts.nanos))
                .unwrap_or(default_ns);
            let mut attrs = vec![kv("log.file.path", &rec.source)];
            for (k, v) in &rec.attributes {
                attrs.push(kv(k, v));
            }
            log_records.push(OtlpLogRecord {
                time_unix_nano,
                observed_time_unix_nano: time_unix_nano,
                severity_number: rec.severity,
                severity_text: String::new(),
                body: Some(AnyValue {
                    value: Some(any_value::Value::StringValue(rec.body.clone())),
                }),
                attributes: attrs,
                dropped_attributes_count: 0,
                flags: 0,
                trace_id: Vec::new(),
                span_id: Vec::new(),
                event_name: String::new(),
            });
        }
    }

    ExportLogsServiceRequest {
        resource_logs: vec![ResourceLogs {
            resource: Some(Resource {
                attributes: vec![
                    kv("service.name", "zenvora-agent"),
                    kv("host.id", &envelope.host_id),
                    kv("tenant.id", &envelope.tenant_id),
                ],
                dropped_attributes_count: 0,
                entity_refs: Vec::new(),
            }),
            scope_logs: vec![ScopeLogs {
                scope: None,
                log_records,
                schema_url: String::new(),
            }],
            schema_url: String::new(),
        }],
    }
}

impl OutputSink for OtlpSink {
    fn dest_id(&self) -> &str {
        &self.config.dest_id
    }

    fn send_batch(&mut self, _batch_id: &str, envelope: &Envelope) -> SinkFuture<'_> {
        let base = self.config.endpoint.trim_end_matches('/').to_owned();
        let token = self.config.bearer_token.clone();
        let ca = self.config.ca_cert_path.clone();

        let (path_suffix, body) = match &envelope.payload {
            Some(Payload::Logs(_)) => ("/v1/logs", envelope_to_otlp_logs(envelope).encode_to_vec()),
            _ => (
                "/v1/metrics",
                envelope_to_otlp_metrics(envelope).encode_to_vec(),
            ),
        };
        let url = format!("{base}{path_suffix}");

        Box::pin(async move {
            http_post_bytes(
                &url,
                "application/x-protobuf",
                token.as_deref(),
                ca.as_deref(),
                &[],
                body,
            )
            .await
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::proto::{MetricBatch, MetricKind, MetricSample};
    use prost_types::Timestamp;
    use std::collections::HashMap;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    #[tokio::test(flavor = "current_thread")]
    async fn otlp_sink_exports_metrics_protobuf_over_http() {
        let env = Envelope {
            tenant_id: "t1".to_owned(),
            host_id: "h1".to_owned(),
            schema_version: 1,
            sent_at: Some(Timestamp {
                seconds: 1_700_000_000,
                nanos: 0,
            }),
            payload: Some(Payload::Metrics(MetricBatch {
                samples: vec![MetricSample {
                    metric_name: "system.mem.utilization".to_owned(),
                    unit: "percent".to_owned(),
                    kind: MetricKind::Gauge as i32,
                    labels: HashMap::new(),
                    timestamp: Some(Timestamp {
                        seconds: 1_700_000_000,
                        nanos: 0,
                    }),
                    value: 64.0,
                    counter_value: 0,
                }],
            })),
            ..Default::default()
        };

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind");
        let addr = listener.local_addr().expect("addr");
        let server = tokio::spawn(async move {
            let (mut sock, _) = listener.accept().await.expect("accept");
            let mut buf = vec![0u8; 4096];
            let n = sock.read(&mut buf).await.expect("read");
            let text = String::from_utf8_lossy(&buf[..n]).to_string();
            sock.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n")
                .await
                .expect("write");
            text
        });

        let mut sink = OtlpSink::new(OtlpSinkConfig {
            dest_id: "otlp".to_owned(),
            endpoint: format!("http://{addr}"),
            bearer_token: Some("otlp-tok".to_owned()),
            ca_cert_path: None,
        })
        .expect("otlp sink");
        sink.send_batch("b-otlp", &env).await.expect("send otlp");

        let captured = server.await.expect("join");
        assert!(captured.starts_with("POST /v1/metrics HTTP/1.1"));
        assert!(captured
            .to_ascii_lowercase()
            .contains("content-type: application/x-protobuf"));
    }
}
