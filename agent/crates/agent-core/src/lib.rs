#![forbid(unsafe_code)]

pub mod checks;
pub mod updater;

use std::collections::HashMap;
use std::future::Future;
use std::path::PathBuf;
use std::pin::Pin;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

static TRANSPORT_ERRORS: AtomicU64 = AtomicU64::new(0);

use agent_buffer::{BoundedSqliteBuffer, BufferError};
use agent_logs::{LogRecord, LogTailer};
use agent_metrics::{CollectedSample, MetricsError, MetricsSource};
use agent_transport::proto::{
    envelope::Payload, Envelope, LogBatch, LogRecord as ProtoLogRecord, MetricBatch, MetricKind,
    MetricSample,
};
use agent_transport::OutputSink;
use prost::Message;
use prost_types::Timestamp;

pub const DEFAULT_FLUSH_BATCH_LIMIT: usize = 16;

#[derive(Debug, Clone)]
pub struct OutputConfig {
    pub enabled: Vec<String>,
    pub file_path: PathBuf,
    pub file_max_bytes: u64,
    pub file_max_rotated: usize,
    pub syslog_addr: String,
    pub syslog_tcp: bool,
    pub http_url: String,
    pub http_bearer_token: Option<String>,
    pub http_ca_cert_path: Option<PathBuf>,
    pub otlp_endpoint: String,
    pub otlp_bearer_token: Option<String>,
    pub prom_remote_write_url: String,
    pub prom_bearer_token: Option<String>,
    pub kafka_brokers: Vec<String>,
    pub kafka_topic: String,
}

impl Default for OutputConfig {
    fn default() -> Self {
        Self {
            enabled: vec!["native-grpc".to_owned()],
            file_path: PathBuf::from("zenvora-agent.ndjson"),
            file_max_bytes: 16 * 1024 * 1024,
            file_max_rotated: 3,
            syslog_addr: "127.0.0.1:514".to_owned(),
            syslog_tcp: false,
            http_url: String::new(),
            http_bearer_token: None,
            http_ca_cert_path: None,
            otlp_endpoint: String::new(),
            otlp_bearer_token: None,
            prom_remote_write_url: String::new(),
            prom_bearer_token: None,
            kafka_brokers: Vec::new(),
            kafka_topic: "zenvora.telemetry".to_owned(),
        }
    }
}

#[derive(Debug, Clone)]
pub struct AgentConfig {
    pub gateway_addr: String,
    pub domain_name: String,
    pub tenant_id: String,
    pub host_id: String,
    pub ca_cert_path: PathBuf,
    pub client_cert_path: PathBuf,
    pub client_key_path: PathBuf,
    pub buffer_path: PathBuf,
    pub interval_secs: u64,
    pub process_interval_ticks: u64,
    pub max_memory_mb: u64,
    pub max_cpu_pct: f64,
    pub log_paths: Vec<PathBuf>,
    pub allowed_log_roots: Vec<PathBuf>,
    pub health_check: bool,
    pub outputs: OutputConfig,
}

impl AgentConfig {
    pub fn from_env_and_args() -> Self {
        let mut cfg = Self {
            gateway_addr: env_or("ZENVORA_GATEWAY_ADDR", "https://127.0.0.1:4317"),
            domain_name: env_or("ZENVORA_DOMAIN_NAME", "localhost"),
            tenant_id: env_or("ZENVORA_TENANT_ID", "00000000-0000-0000-0000-000000000001"),
            host_id: env_or("ZENVORA_HOST_ID", "local-host"),
            ca_cert_path: PathBuf::from(env_or("ZENVORA_CA_CERT", "deploy/certs/ca.crt")),
            client_cert_path: PathBuf::from(env_or(
                "ZENVORA_CLIENT_CERT",
                "deploy/certs/agent.crt",
            )),
            client_key_path: PathBuf::from(env_or("ZENVORA_CLIENT_KEY", "deploy/certs/agent.key")),
            buffer_path: PathBuf::from(env_or("ZENVORA_BUFFER_PATH", "agent-buffer.db")),
            interval_secs: std::env::var("ZENVORA_INTERVAL_SECS")
                .ok()
                .and_then(|v| v.parse::<u64>().ok())
                .filter(|&v| v > 0)
                .unwrap_or(10),
            process_interval_ticks: env_u64("ZENVORA_PROCESS_INTERVAL_TICKS", 6),
            max_memory_mb: std::env::var("ZENVORA_MAX_MEM_MB")
                .ok()
                .and_then(|v| v.parse::<u64>().ok())
                .unwrap_or(10),
            max_cpu_pct: std::env::var("ZENVORA_MAX_CPU_PCT")
                .ok()
                .and_then(|v| v.parse::<f64>().ok())
                .filter(|v| v.is_finite() && *v >= 0.0)
                .unwrap_or(2.0),
            log_paths: env_paths("ZENVORA_LOG_PATHS"),
            allowed_log_roots: env_paths("ZENVORA_ALLOWED_LOG_ROOTS"),
            health_check: false,
            outputs: OutputConfig {
                enabled: env_list("ZENVORA_OUTPUTS", &["native-grpc"]),
                file_path: PathBuf::from(env_or(
                    "ZENVORA_FILE_OUTPUT_PATH",
                    "zenvora-agent.ndjson",
                )),
                file_max_bytes: env_u64("ZENVORA_FILE_MAX_BYTES", 16 * 1024 * 1024),
                file_max_rotated: env_u64("ZENVORA_FILE_MAX_ROTATED", 3) as usize,
                syslog_addr: env_or("ZENVORA_SYSLOG_ADDR", "127.0.0.1:514"),
                syslog_tcp: std::env::var("ZENVORA_SYSLOG_PROTO")
                    .map(|v| v.eq_ignore_ascii_case("tcp"))
                    .unwrap_or(false),
                http_url: env_or("ZENVORA_HTTP_OUTPUT_URL", ""),
                http_bearer_token: env_opt("ZENVORA_HTTP_BEARER_TOKEN"),
                http_ca_cert_path: env_opt("ZENVORA_HTTP_CA_CERT").map(PathBuf::from),
                otlp_endpoint: env_or("ZENVORA_OTLP_ENDPOINT", ""),
                otlp_bearer_token: env_opt("ZENVORA_OTLP_BEARER_TOKEN"),
                prom_remote_write_url: env_or("ZENVORA_PROM_RW_URL", ""),
                prom_bearer_token: env_opt("ZENVORA_PROM_RW_BEARER_TOKEN"),
                kafka_brokers: env_list("ZENVORA_KAFKA_BROKERS", &[]),
                kafka_topic: env_or("ZENVORA_KAFKA_TOPIC", "zenvora.telemetry"),
            },
        };

        let mut args = std::env::args().skip(1);
        while let Some(arg) = args.next() {
            match arg.as_str() {
                "--gateway-addr" => {
                    if let Some(val) = args.next() {
                        cfg.gateway_addr = val;
                    }
                }
                "--domain-name" => {
                    if let Some(val) = args.next() {
                        cfg.domain_name = val;
                    }
                }
                "--tenant-id" => {
                    if let Some(val) = args.next() {
                        cfg.tenant_id = val;
                    }
                }
                "--host-id" => {
                    if let Some(val) = args.next() {
                        cfg.host_id = val;
                    }
                }
                "--ca-cert" => {
                    if let Some(val) = args.next() {
                        cfg.ca_cert_path = PathBuf::from(val);
                    }
                }
                "--client-cert" => {
                    if let Some(val) = args.next() {
                        cfg.client_cert_path = PathBuf::from(val);
                    }
                }
                "--client-key" => {
                    if let Some(val) = args.next() {
                        cfg.client_key_path = PathBuf::from(val);
                    }
                }
                "--buffer-path" => {
                    if let Some(val) = args.next() {
                        cfg.buffer_path = PathBuf::from(val);
                    }
                }
                "--interval-secs" => {
                    if let Some(val) = args.next() {
                        if let Ok(secs) = val.parse::<u64>() {
                            if secs > 0 {
                                cfg.interval_secs = secs;
                            }
                        }
                    }
                }
                "--log-path" => {
                    if let Some(val) = args.next() {
                        cfg.log_paths.push(PathBuf::from(val));
                    }
                }
                "--allowed-log-root" => {
                    if let Some(val) = args.next() {
                        cfg.allowed_log_roots.push(PathBuf::from(val));
                    }
                }
                "--health-check" => {
                    cfg.health_check = true;
                }
                "--outputs" => {
                    if let Some(val) = args.next() {
                        let parsed: Vec<String> = val
                            .split(',')
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                            .map(str::to_owned)
                            .collect();
                        if !parsed.is_empty() {
                            cfg.outputs.enabled = parsed;
                        }
                    }
                }
                "--file-output" => {
                    if let Some(val) = args.next() {
                        cfg.outputs.file_path = PathBuf::from(val);
                    }
                }
                _ => {}
            }
        }

        cfg
    }
}

fn env_paths(key: &str) -> Vec<PathBuf> {
    std::env::var(key)
        .ok()
        .map(|v| {
            v.split(',')
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(PathBuf::from)
                .collect()
        })
        .unwrap_or_default()
}

fn env_or(key: &str, default: &str) -> String {
    std::env::var(key)
        .ok()
        .filter(|v| !v.is_empty())
        .unwrap_or_else(|| default.to_owned())
}

fn env_opt(key: &str) -> Option<String> {
    std::env::var(key).ok().filter(|v| !v.is_empty())
}

fn env_list(key: &str, default: &[&str]) -> Vec<String> {
    match std::env::var(key) {
        Ok(v) if !v.trim().is_empty() => v
            .split(',')
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
            .collect(),
        _ => default.iter().map(|s| (*s).to_owned()).collect(),
    }
}

fn env_u64(key: &str, default: u64) -> u64 {
    std::env::var(key)
        .ok()
        .and_then(|v| v.parse::<u64>().ok())
        .filter(|&v| v > 0)
        .unwrap_or(default)
}

pub fn now_millis() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn millis_to_timestamp(ms: i64) -> Timestamp {
    let clamped = ms.max(0);
    Timestamp {
        seconds: clamped / 1000,
        nanos: ((clamped % 1000) * 1_000_000) as i32,
    }
}

pub fn build_envelope(tenant_id: &str, host_id: &str, samples: Vec<CollectedSample>) -> Envelope {
    let sent_ms = samples
        .first()
        .map(|s| s.timestamp_ms)
        .unwrap_or_else(now_millis);

    let proto_samples = samples
        .into_iter()
        .map(|s| MetricSample {
            metric_name: s.metric_name,
            unit: s.unit,
            kind: MetricKind::Gauge as i32,
            labels: s.labels,
            timestamp: Some(millis_to_timestamp(s.timestamp_ms)),
            value: s.value,
            counter_value: 0,
        })
        .collect();

    Envelope {
        tenant_id: tenant_id.to_owned(),
        host_id: host_id.to_owned(),
        schema_version: 1,
        sent_at: Some(millis_to_timestamp(sent_ms)),
        source_id: host_id.to_owned(),
        source_instance_id: String::new(),
        collection_method: "agent".to_owned(),
        observed_at: Some(millis_to_timestamp(sent_ms)),
        collected_at: Some(millis_to_timestamp(now_millis())),
        idempotency_key: format!("agent-{host_id}-{sent_ms}"),
        mapping_profile_version: String::new(),
        payload: Some(Payload::Metrics(MetricBatch {
            samples: proto_samples,
        })),
    }
}

pub fn build_log_envelope(tenant_id: &str, host_id: &str, records: Vec<LogRecord>) -> Envelope {
    let sent_ms = records
        .first()
        .map(|r| r.timestamp_ms)
        .unwrap_or_else(now_millis);

    let proto_records = records
        .into_iter()
        .map(|r| ProtoLogRecord {
            timestamp: Some(millis_to_timestamp(r.timestamp_ms)),
            severity: r.severity as i32,
            source: r.source,
            body: r.body,
            attributes: r.attributes,
        })
        .collect();

    Envelope {
        tenant_id: tenant_id.to_owned(),
        host_id: host_id.to_owned(),
        schema_version: 1,
        sent_at: Some(millis_to_timestamp(sent_ms)),
        source_id: host_id.to_owned(),
        source_instance_id: String::new(),
        collection_method: "agent".to_owned(),
        observed_at: Some(millis_to_timestamp(sent_ms)),
        collected_at: Some(millis_to_timestamp(now_millis())),
        idempotency_key: format!("agent-{host_id}-{sent_ms}"),
        mapping_profile_version: String::new(),
        payload: Some(Payload::Logs(LogBatch {
            records: proto_records,
        })),
    }
}

pub fn run_log_tail_once(
    config: &AgentConfig,
    tailer: &LogTailer,
    buffer: &mut BoundedSqliteBuffer,
) -> usize {
    run_log_tail_once_for(config, tailer, buffer, &["native-grpc"])
}

pub fn run_log_tail_once_for(
    config: &AgentConfig,
    tailer: &LogTailer,
    buffer: &mut BoundedSqliteBuffer,
    dest_ids: &[&str],
) -> usize {
    if config.log_paths.is_empty() || dest_ids.is_empty() {
        return 0;
    }
    let Ok(records) = tailer.tail_once(&config.log_paths, buffer) else {
        return 0;
    };
    if records.is_empty() {
        return 0;
    }
    let count = records.len();
    let created_at_ms = records[0].timestamp_ms;
    let envelope = build_log_envelope(&config.tenant_id, &config.host_id, records);
    let bytes = envelope.encode_to_vec();
    for dest_id in dest_ids {
        let _ = buffer.enqueue_for(dest_id, created_at_ms, &bytes);
    }
    count
}

pub type ShipFuture<'a> = Pin<Box<dyn Future<Output = Result<(), String>> + 'a>>;

pub trait BatchShipper {
    fn ship(&mut self, batch_id: String, envelope: Envelope) -> ShipFuture<'_>;
}

#[derive(Debug)]
pub enum TickError {
    Metrics(MetricsError),
    Buffer(BufferError),
}

impl From<MetricsError> for TickError {
    fn from(err: MetricsError) -> Self {
        Self::Metrics(err)
    }
}

impl From<BufferError> for TickError {
    fn from(err: BufferError) -> Self {
        Self::Buffer(err)
    }
}

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct TickReport {
    pub collected_samples: usize,
    pub shipped_batches: usize,
    pub buffered_batches: usize,
}

pub async fn run_once<M, S>(
    config: &AgentConfig,
    metrics: &mut M,
    buffer: &mut BoundedSqliteBuffer,
    shipper: &mut S,
) -> Result<TickReport, TickError>
where
    M: MetricsSource,
    S: BatchShipper,
{
    let samples = metrics.collect()?;
    let collected_samples = samples.len();

    if !samples.is_empty() {
        let created_at_ms = samples[0].timestamp_ms;
        let envelope = build_envelope(&config.tenant_id, &config.host_id, samples);
        let bytes = envelope.encode_to_vec();
        buffer.enqueue(created_at_ms, &bytes)?;
    }

    let pending = buffer.peek_batch(DEFAULT_FLUSH_BATCH_LIMIT)?;
    let mut acked_ids = Vec::new();

    for batch in pending {
        match Envelope::decode(batch.payload.as_slice()) {
            Ok(envelope) => {
                let batch_id = format!("{}-{}", config.host_id, batch.id);
                match shipper.ship(batch_id, envelope).await {
                    Ok(()) => acked_ids.push(batch.id),
                    Err(_) => break,
                }
            }
            Err(_) => {
                // Drop corrupted protobuf payload from queue so it cannot wedge the buffer.
                acked_ids.push(batch.id);
            }
        }
    }

    let shipped_batches = buffer.ack_batch(&acked_ids)?;
    let buffered_batches = buffer.len()?;

    Ok(TickReport {
        collected_samples,
        shipped_batches,
        buffered_batches,
    })
}

pub async fn run_once_multi<M>(
    config: &AgentConfig,
    metrics: &mut M,
    buffer: &mut BoundedSqliteBuffer,
    sinks: &mut [Box<dyn OutputSink>],
) -> Result<TickReport, TickError>
where
    M: MetricsSource,
{
    let tick_start = Instant::now();
    let mut samples = metrics.collect()?;
    let collected_samples = samples.len();

    if !sinks.is_empty() {
        let created_at_ms = samples
            .first()
            .map(|s| s.timestamp_ms)
            .unwrap_or_else(now_millis);
        let stats = buffer.stats()?;
        let tick_ms = tick_start.elapsed().as_millis() as f64;
        let rss_bytes = agent_metrics::self_rss_bytes().unwrap_or(0) as f64;
        let transport_errs = TRANSPORT_ERRORS.load(Ordering::Relaxed) as f64;

        let self_samples = [
            ("agent.self.rss_bytes", "bytes", rss_bytes),
            ("agent.self.tick_duration_ms", "ms", tick_ms),
            (
                "agent.self.buffer_queue_depth",
                "count",
                stats.queue_depth as f64,
            ),
            (
                "agent.self.buffer_drop_count",
                "count",
                stats.drop_count as f64,
            ),
            (
                "agent.self.buffer_recovery_count",
                "count",
                stats.recovery_count as f64,
            ),
            ("agent.self.transport_errors", "count", transport_errs),
        ];
        for (name, unit, value) in self_samples {
            samples.push(CollectedSample {
                metric_name: name.to_owned(),
                unit: unit.to_owned(),
                value,
                timestamp_ms: created_at_ms,
                labels: HashMap::new(),
            });
        }

        let envelope = build_envelope(&config.tenant_id, &config.host_id, samples);
        let bytes = envelope.encode_to_vec();
        for sink in sinks.iter() {
            buffer.enqueue_for(sink.dest_id(), created_at_ms, &bytes)?;
        }
    }

    let mut shipped_batches = 0usize;
    let mut buffered_batches = 0usize;

    for sink in sinks.iter_mut() {
        let dest_id = sink.dest_id().to_owned();
        let pending = buffer.peek_batch_for(&dest_id, DEFAULT_FLUSH_BATCH_LIMIT)?;
        let mut acked_ids = Vec::new();

        for batch in pending {
            match Envelope::decode(batch.payload.as_slice()) {
                Ok(envelope) => {
                    let batch_id = format!("{}-{}-{}", config.host_id, dest_id, batch.id);
                    match sink.send_batch(&batch_id, &envelope).await {
                        Ok(()) => acked_ids.push(batch.id),
                        Err(_) => {
                            TRANSPORT_ERRORS.fetch_add(1, Ordering::Relaxed);
                            break;
                        }
                    }
                }
                Err(_) => {
                    acked_ids.push(batch.id);
                }
            }
        }

        shipped_batches += buffer.ack_batch(&acked_ids)?;
        buffered_batches += buffer.len_for(&dest_id)?;
    }

    Ok(TickReport {
        collected_samples,
        shipped_batches,
        buffered_batches,
    })
}

pub async fn run_loop<M, S>(
    config: &AgentConfig,
    metrics: &mut M,
    buffer: &mut BoundedSqliteBuffer,
    shipper: &mut S,
) -> Result<(), TickError>
where
    M: MetricsSource,
    S: BatchShipper,
{
    let mut interval = tokio::time::interval(Duration::from_secs(config.interval_secs));
    interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);

    loop {
        tokio::select! {
            _ = tokio::signal::ctrl_c() => {
                break;
            }
            _ = interval.tick() => {
                let _ = run_once(config, metrics, buffer, shipper).await;
            }
        }
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use agent_buffer::BufferConfig;
    use std::collections::HashMap;

    struct FakeMetrics {
        next_ts: i64,
    }

    impl MetricsSource for FakeMetrics {
        fn collect(&mut self) -> Result<Vec<CollectedSample>, MetricsError> {
            self.next_ts += 1000;
            Ok(vec![CollectedSample {
                metric_name: "system.cpu.utilization".to_owned(),
                unit: "percent".to_owned(),
                value: (self.next_ts / 1000) as f64,
                timestamp_ms: self.next_ts,
                labels: HashMap::new(),
            }])
        }
    }

    struct MockShipper {
        fail: bool,
        shipped_timestamps_ms: Vec<i64>,
    }

    impl BatchShipper for MockShipper {
        fn ship(&mut self, _batch_id: String, envelope: Envelope) -> ShipFuture<'_> {
            Box::pin(async move {
                if self.fail {
                    return Err("simulated transport offline".to_owned());
                }
                if let Some(Payload::Metrics(batch)) = envelope.payload {
                    for sample in batch.samples {
                        if let Some(ts) = sample.timestamp {
                            self.shipped_timestamps_ms.push(ts.seconds * 1000);
                        }
                    }
                }
                Ok(())
            })
        }
    }

    #[tokio::test(flavor = "current_thread")]
    async fn tick_buffers_on_failure_and_drains_oldest_first_on_recovery() {
        let config = AgentConfig::from_env_and_args();
        let mut metrics = FakeMetrics { next_ts: 0 };
        let mut buffer = BoundedSqliteBuffer::open_in_memory(BufferConfig::default())
            .expect("open in-memory buffer");
        let mut shipper = MockShipper {
            fail: true,
            shipped_timestamps_ms: Vec::new(),
        };

        let r1 = run_once(&config, &mut metrics, &mut buffer, &mut shipper)
            .await
            .expect("tick 1");
        assert_eq!(r1.shipped_batches, 0);
        assert_eq!(r1.buffered_batches, 1);

        let r2 = run_once(&config, &mut metrics, &mut buffer, &mut shipper)
            .await
            .expect("tick 2");
        assert_eq!(r2.shipped_batches, 0);
        assert_eq!(r2.buffered_batches, 2);

        // Transport recovers; tick 3 collects one more and drains all 3 oldest-first.
        shipper.fail = false;
        let r3 = run_once(&config, &mut metrics, &mut buffer, &mut shipper)
            .await
            .expect("tick 3");
        assert_eq!(r3.shipped_batches, 3);
        assert_eq!(r3.buffered_batches, 0);
        assert_eq!(shipper.shipped_timestamps_ms, vec![1000, 2000, 3000]);
    }

    struct FailingMockSink {
        dest_id: String,
    }

    impl OutputSink for FailingMockSink {
        fn dest_id(&self) -> &str {
            &self.dest_id
        }

        fn send_batch(
            &mut self,
            _batch_id: &str,
            _envelope: &Envelope,
        ) -> agent_transport::SinkFuture<'_> {
            Box::pin(async move { Err("sink offline".to_owned()) })
        }
    }

    #[tokio::test(flavor = "current_thread")]
    async fn run_once_multi_fans_out_and_isolates_failed_sink_queues() {
        let config = AgentConfig::from_env_and_args();
        let mut metrics = FakeMetrics { next_ts: 0 };
        let mut buffer = BoundedSqliteBuffer::open_in_memory(BufferConfig::default())
            .expect("open in-memory buffer");

        let nanos = now_millis();
        let dir = std::env::temp_dir().join(format!("hb-multi-{nanos}"));
        let file_path = dir.join("out.ndjson");

        let file_sink = agent_transport::FileSink::new(agent_transport::FileSinkConfig {
            dest_id: "file".to_owned(),
            path: file_path.clone(),
            max_file_bytes: 1024 * 1024,
            max_rotated_files: 1,
        })
        .expect("file sink");

        let failing_sink = FailingMockSink {
            dest_id: "native-grpc".to_owned(),
        };

        let mut sinks: Vec<Box<dyn OutputSink>> = vec![Box::new(failing_sink), Box::new(file_sink)];

        let report = run_once_multi(&config, &mut metrics, &mut buffer, &mut sinks)
            .await
            .expect("run_once_multi");

        assert_eq!(report.collected_samples, 1);
        assert_eq!(report.shipped_batches, 1);
        assert_eq!(report.buffered_batches, 1);
        assert_eq!(buffer.len_for("native-grpc").expect("grpc len"), 1);
        assert_eq!(buffer.len_for("file").expect("file len"), 0);

        let written = std::fs::read_to_string(&file_path).expect("read ndjson");
        assert!(written.contains("system.cpu.utilization"));

        let _ = std::fs::remove_dir_all(&dir);
    }

    struct CapturingMockSink {
        dest_id: String,
        captured: std::sync::Arc<std::sync::Mutex<Vec<String>>>,
    }

    impl OutputSink for CapturingMockSink {
        fn dest_id(&self) -> &str {
            &self.dest_id
        }

        fn send_batch(
            &mut self,
            _batch_id: &str,
            envelope: &Envelope,
        ) -> agent_transport::SinkFuture<'_> {
            let names: Vec<String> = match &envelope.payload {
                Some(Payload::Metrics(batch)) => batch
                    .samples
                    .iter()
                    .map(|s| s.metric_name.clone())
                    .collect(),
                _ => Vec::new(),
            };
            if let Ok(mut guard) = self.captured.lock() {
                guard.extend(names);
            }
            Box::pin(async move { Ok(()) })
        }
    }

    #[tokio::test(flavor = "current_thread")]
    async fn self_observability_emits_agent_self_metrics() {
        let config = AgentConfig::from_env_and_args();
        let mut metrics = FakeMetrics { next_ts: 0 };
        let mut buffer = BoundedSqliteBuffer::open_in_memory(BufferConfig::default())
            .expect("open in-memory buffer");
        let captured = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
        let sink = CapturingMockSink {
            dest_id: "native-grpc".to_owned(),
            captured: captured.clone(),
        };
        let mut sinks: Vec<Box<dyn OutputSink>> = vec![Box::new(sink)];

        let report = run_once_multi(&config, &mut metrics, &mut buffer, &mut sinks)
            .await
            .expect("run_once_multi");
        assert_eq!(report.collected_samples, 1);
        assert_eq!(report.shipped_batches, 1);

        let names = captured.lock().expect("lock captured").clone();
        for required in [
            "agent.self.rss_bytes",
            "agent.self.tick_duration_ms",
            "agent.self.buffer_queue_depth",
            "agent.self.buffer_drop_count",
            "agent.self.buffer_recovery_count",
            "agent.self.transport_errors",
        ] {
            assert!(
                names.iter().any(|n| n == required),
                "missing self-observability metric {required} in {names:?}"
            );
        }
    }
}
