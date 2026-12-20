use std::path::PathBuf;

use prost::Message;

use crate::proto::envelope::Payload;
use crate::proto::Envelope;
use crate::sink::{http_post_bytes, parse_http_url, OutputSink, SinkFuture};

#[derive(Clone, PartialEq, Message)]
pub struct PromLabel {
    #[prost(string, tag = "1")]
    pub name: String,
    #[prost(string, tag = "2")]
    pub value: String,
}

#[derive(Clone, PartialEq, Message)]
pub struct PromSample {
    #[prost(double, tag = "1")]
    pub value: f64,
    #[prost(int64, tag = "2")]
    pub timestamp: i64,
}

#[derive(Clone, PartialEq, Message)]
pub struct PromTimeSeries {
    #[prost(message, repeated, tag = "1")]
    pub labels: Vec<PromLabel>,
    #[prost(message, repeated, tag = "2")]
    pub samples: Vec<PromSample>,
}

#[derive(Clone, PartialEq, Message)]
pub struct PromWriteRequest {
    #[prost(message, repeated, tag = "1")]
    pub timeseries: Vec<PromTimeSeries>,
}

#[derive(Debug, Clone)]
pub struct PromRemoteWriteConfig {
    pub dest_id: String,
    pub url: String,
    pub bearer_token: Option<String>,
    pub ca_cert_path: Option<PathBuf>,
}

pub struct PromRemoteWriteSink {
    config: PromRemoteWriteConfig,
}

impl PromRemoteWriteSink {
    pub fn new(config: PromRemoteWriteConfig) -> Result<Self, String> {
        let _ = parse_http_url(&config.url)?;
        Ok(Self { config })
    }
}

pub fn encode_prom_write_snappy(envelope: &Envelope) -> Result<Vec<u8>, String> {
    let sent_ms = envelope
        .sent_at
        .as_ref()
        .map(|ts| ts.seconds.saturating_mul(1000) + i64::from(ts.nanos / 1_000_000))
        .unwrap_or(0);

    let mut timeseries = Vec::new();
    if let Some(Payload::Metrics(batch)) = &envelope.payload {
        for sample in &batch.samples {
            let mut labels = Vec::with_capacity(sample.labels.len() + 3);
            labels.push(PromLabel {
                name: "__name__".to_owned(),
                value: sample.metric_name.replace('.', "_"),
            });
            labels.push(PromLabel {
                name: "tenant_id".to_owned(),
                value: envelope.tenant_id.clone(),
            });
            labels.push(PromLabel {
                name: "host_id".to_owned(),
                value: envelope.host_id.clone(),
            });
            for (k, v) in &sample.labels {
                labels.push(PromLabel {
                    name: k.clone(),
                    value: v.clone(),
                });
            }
            labels.sort_by(|a, b| a.name.cmp(&b.name));

            let ts_ms = sample
                .timestamp
                .as_ref()
                .map(|ts| ts.seconds.saturating_mul(1000) + i64::from(ts.nanos / 1_000_000))
                .unwrap_or(sent_ms);
            let val = if sample.value.is_finite() {
                sample.value
            } else {
                0.0
            };

            timeseries.push(PromTimeSeries {
                labels,
                samples: vec![PromSample {
                    value: val,
                    timestamp: ts_ms,
                }],
            });
        }
    }

    let req = PromWriteRequest { timeseries };
    let raw = req.encode_to_vec();
    let mut encoder = snap::raw::Encoder::new();
    encoder.compress_vec(&raw).map_err(|err| err.to_string())
}

impl OutputSink for PromRemoteWriteSink {
    fn dest_id(&self) -> &str {
        &self.config.dest_id
    }

    fn send_batch(&mut self, _batch_id: &str, envelope: &Envelope) -> SinkFuture<'_> {
        let url = self.config.url.clone();
        let token = self.config.bearer_token.clone();
        let ca = self.config.ca_cert_path.clone();
        let compressed = encode_prom_write_snappy(envelope);
        Box::pin(async move {
            let body = compressed?;
            http_post_bytes(
                &url,
                "application/x-protobuf",
                token.as_deref(),
                ca.as_deref(),
                &[
                    ("Content-Encoding", "snappy"),
                    ("X-Prometheus-Remote-Write-Version", "0.1.0"),
                ],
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
    async fn prom_remote_write_encodes_snappy_and_sends_version_header() {
        let mut labels = HashMap::new();
        labels.insert("zone".to_owned(), "us-east".to_owned());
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
                    metric_name: "system.cpu.utilization".to_owned(),
                    unit: "percent".to_owned(),
                    kind: MetricKind::Gauge as i32,
                    labels,
                    timestamp: Some(Timestamp {
                        seconds: 1_700_000_000,
                        nanos: 0,
                    }),
                    value: 55.5,
                    counter_value: 0,
                }],
            })),
            ..Default::default()
        };

        let compressed = encode_prom_write_snappy(&env).expect("encode snappy");
        let decompressed = snap::raw::Decoder::new()
            .decompress_vec(&compressed)
            .expect("decompress snappy");
        let decoded = PromWriteRequest::decode(decompressed.as_slice()).expect("decode proto");
        assert_eq!(decoded.timeseries.len(), 1);
        assert_eq!(decoded.timeseries[0].samples[0].value, 55.5);

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind");
        let addr = listener.local_addr().expect("addr");
        let server = tokio::spawn(async move {
            let (mut sock, _) = listener.accept().await.expect("accept");
            let mut buf = vec![0u8; 4096];
            let n = sock.read(&mut buf).await.expect("read");
            let text = String::from_utf8_lossy(&buf[..n]).to_string();
            sock.write_all(b"HTTP/1.1 204 No Content\r\nContent-Length: 0\r\n\r\n")
                .await
                .expect("write");
            text
        });

        let mut sink = PromRemoteWriteSink::new(PromRemoteWriteConfig {
            dest_id: "prom-remote-write".to_owned(),
            url: format!("http://{addr}/api/v1/write"),
            bearer_token: None,
            ca_cert_path: None,
        })
        .expect("prom sink");
        sink.send_batch("b-prom", &env).await.expect("send");

        let captured = server.await.expect("join").to_ascii_lowercase();
        assert!(captured.contains("content-encoding: snappy"));
        assert!(captured.contains("x-prometheus-remote-write-version: 0.1.0"));
    }
}
