use std::collections::BTreeMap;
use std::sync::Arc;

use rskafka::client::partition::{Compression, PartitionClient, UnknownTopicHandling};
use rskafka::client::ClientBuilder;
use rskafka::record::Record;

use crate::proto::Envelope;
use crate::sink::{envelope_to_ndjson, OutputSink, SinkFuture};

#[derive(Debug, Clone)]
pub struct KafkaSinkConfig {
    pub dest_id: String,
    pub brokers: Vec<String>,
    pub topic: String,
    pub partition: i32,
}

pub struct KafkaSink {
    config: KafkaSinkConfig,
    partition_client: Option<Arc<PartitionClient>>,
}

impl KafkaSink {
    pub fn new(config: KafkaSinkConfig) -> Result<Self, String> {
        if config.brokers.is_empty() {
            return Err("kafka brokers must not be empty".to_owned());
        }
        if config.topic.trim().is_empty() {
            return Err("kafka topic must not be empty".to_owned());
        }
        Ok(Self {
            config,
            partition_client: None,
        })
    }

    pub fn build_record(batch_id: &str, envelope: &Envelope) -> Record {
        let payload = envelope_to_ndjson(batch_id, envelope).into_bytes();
        let mut headers = BTreeMap::new();
        headers.insert(
            "tenant_id".to_owned(),
            envelope.tenant_id.as_bytes().to_vec(),
        );
        let ts = envelope
            .sent_at
            .as_ref()
            .and_then(|t| rskafka::chrono::DateTime::from_timestamp(t.seconds.max(0), 0))
            .unwrap_or_default();
        Record {
            key: Some(envelope.host_id.as_bytes().to_vec()),
            value: Some(payload),
            headers,
            timestamp: ts,
        }
    }
}

impl OutputSink for KafkaSink {
    fn dest_id(&self) -> &str {
        &self.config.dest_id
    }

    fn send_batch(&mut self, batch_id: &str, envelope: &Envelope) -> SinkFuture<'_> {
        let record = Self::build_record(batch_id, envelope);
        Box::pin(async move {
            if self.partition_client.is_none() {
                let client = ClientBuilder::new(self.config.brokers.clone())
                    .build()
                    .await
                    .map_err(|err| err.to_string())?;
                let part = client
                    .partition_client(
                        self.config.topic.clone(),
                        self.config.partition,
                        UnknownTopicHandling::Retry,
                    )
                    .await
                    .map_err(|err| err.to_string())?;
                self.partition_client = Some(Arc::new(part));
            }

            if let Some(part) = self.partition_client.as_ref() {
                if let Err(err) = part.produce(vec![record], Compression::NoCompression).await {
                    self.partition_client = None;
                    return Err(err.to_string());
                }
            }
            Ok(())
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::proto::{envelope::Payload, MetricBatch, MetricKind, MetricSample};
    use prost_types::Timestamp;
    use std::collections::HashMap;

    #[test]
    fn kafka_sink_validates_config_and_builds_record() {
        assert!(KafkaSink::new(KafkaSinkConfig {
            dest_id: "kafka".to_owned(),
            brokers: Vec::new(),
            topic: "telemetry".to_owned(),
            partition: 0,
        })
        .is_err());

        let sink = KafkaSink::new(KafkaSinkConfig {
            dest_id: "kafka".to_owned(),
            brokers: vec!["127.0.0.1:9092".to_owned()],
            topic: "zenvora.telemetry".to_owned(),
            partition: 0,
        })
        .expect("valid kafka sink");
        assert_eq!(sink.dest_id(), "kafka");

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
                    metric_name: "cpu.util".to_owned(),
                    unit: "percent".to_owned(),
                    kind: MetricKind::Gauge as i32,
                    labels: HashMap::new(),
                    timestamp: None,
                    value: 12.3,
                    counter_value: 0,
                }],
            })),
            ..Default::default()
        };
        let rec = KafkaSink::build_record("b-kafka", &env);
        assert_eq!(rec.key.as_deref(), Some(b"h1".as_slice()));
        let val = String::from_utf8(rec.value.expect("value")).expect("utf8");
        assert!(val.contains("cpu.util"));
    }
}
