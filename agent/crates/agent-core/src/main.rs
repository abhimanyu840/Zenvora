#![forbid(unsafe_code)]

use std::path::Path;
use std::time::{Duration, Instant};

use agent_buffer::{BoundedSqliteBuffer, BufferConfig};
use agent_core::{
    checks::verify_pull_config_checks, run_log_tail_once_for, run_once_multi, updater, AgentConfig,
    TickError,
};
use agent_logs::{LogTailer, LogTailerConfig};
#[cfg(feature = "local-json")]
use agent_metrics::local_json::{CombinedMetricsSource, LocalJsonSource};
use agent_metrics::{self_rss_bytes, MetricsSource, SysinfoSource};
use agent_transport::OutputSink;
#[cfg(feature = "native-grpc")]
use agent_transport::{ConfigClient, MtlsConfig, NativeGrpcSink};
#[cfg(feature = "file")]
use agent_transport::{FileSink, FileSinkConfig};
#[cfg(feature = "http")]
use agent_transport::{HttpSink, HttpSinkConfig};
#[cfg(feature = "kafka")]
use agent_transport::{KafkaSink, KafkaSinkConfig};
#[cfg(feature = "otlp")]
use agent_transport::{OtlpSink, OtlpSinkConfig};
#[cfg(feature = "prom-remote-write")]
use agent_transport::{PromRemoteWriteConfig, PromRemoteWriteSink};
#[cfg(feature = "syslog")]
use agent_transport::{SyslogSink, SyslogSinkConfig};

#[cfg(not(feature = "native-grpc"))]
use agent_transport::{ConfigClient, MtlsConfig};

struct RemoteConfigPoller {
    tls_config: MtlsConfig,
    config_client: Option<ConfigClient>,
    current_etag: String,
    check_public_key: Option<[u8; 32]>,
    update_public_key: Option<[u8; 32]>,
}

impl RemoteConfigPoller {
    fn new(config: &AgentConfig) -> Self {
        Self {
            tls_config: MtlsConfig::new(
                config.gateway_addr.clone(),
                config.domain_name.clone(),
                config.ca_cert_path.clone(),
                config.client_cert_path.clone(),
                config.client_key_path.clone(),
            ),
            config_client: None,
            current_etag: String::new(),
            check_public_key: load_check_public_key_from_env(),
            update_public_key: std::env::var("ZENVORA_UPDATE_PUBLIC_KEY_HEX")
                .ok()
                .as_deref()
                .and_then(updater::parse_ed25519_public_key_hex),
        }
    }

    async fn poll(&mut self, tenant_id: &str, host_id: &str) {
        if self.config_client.is_none() {
            if let Ok(connected) = ConfigClient::connect(&self.tls_config).await {
                self.config_client = Some(connected);
            }
        }
        if let Some(client) = self.config_client.as_mut() {
            match client
                .pull_config(tenant_id, host_id, &self.current_etag)
                .await
            {
                Ok(Some(pulled)) => {
                    if let Err(err) = verify_pull_config_checks(
                        &pulled.config_json,
                        self.check_public_key.as_ref(),
                    ) {
                        println!("SEC-15: rejected PullConfig checks: {err}");
                        return;
                    }
                    if let Ok(config_str) = std::str::from_utf8(&pulled.config_json) {
                        if let Some(manifest) = updater::parse_update_manifest(config_str) {
                            self.try_apply_update(&manifest);
                        }
                    }
                    self.current_etag = pulled.etag;
                }
                Ok(None) => {}
                Err(_) => {
                    self.config_client = None;
                }
            }
        }
    }

    fn try_apply_update(&self, manifest: &updater::SignedUpdateManifest) {
        if manifest.version == env!("CARGO_PKG_VERSION") {
            return;
        }
        let Some(pub_key) = self.update_public_key.as_ref() else {
            println!("AGT-15: update manifest ignored (ZENVORA_UPDATE_PUBLIC_KEY_HEX unset)");
            return;
        };
        let Ok(exe_path) = std::env::current_exe() else {
            return;
        };
        let Ok(sig_bytes) = updater::decode_hex(&manifest.signature_hex) else {
            println!("AGT-15: rejected update manifest with invalid signature_hex");
            return;
        };
        let artifact_bytes = if let Some(path) = manifest.staged_path.as_ref() {
            match std::fs::read(path) {
                Ok(bytes) => bytes,
                Err(err) => {
                    println!(
                        "AGT-15: failed reading staged update {}: {err}",
                        path.display()
                    );
                    return;
                }
            }
        } else if let Some(b64) = manifest.artifact_base64.as_deref() {
            match updater::decode_base64(b64) {
                Ok(bytes) => bytes,
                Err(_) => {
                    println!("AGT-15: rejected update manifest with invalid artifact_base64");
                    return;
                }
            }
        } else {
            return;
        };

        match updater::apply_staged_update(
            &exe_path,
            &artifact_bytes,
            &sig_bytes,
            pub_key,
            &["--health-check"],
        ) {
            Ok(outcome) => println!(
                "AGT-15: staged canary update to {} (backup={})",
                manifest.version,
                outcome.backup_path.display()
            ),
            Err(err) => println!("AGT-15: canary update failed/rolled back: {err}"),
        }
    }
}

fn load_check_public_key_from_env() -> Option<[u8; 32]> {
    let hex = std::env::var("ZENVORA_CHECK_PUBLIC_KEY_HEX").ok()?;
    let bytes = hex.trim().as_bytes();
    if bytes.len() != 64 {
        return None;
    }
    let mut key = [0u8; 32];
    for (i, pair) in bytes.as_chunks::<2>().0.iter().enumerate() {
        let hi = match pair[0] {
            b'0'..=b'9' => pair[0] - b'0',
            b'a'..=b'f' => pair[0] - b'a' + 10,
            b'A'..=b'F' => pair[0] - b'A' + 10,
            _ => return None,
        };
        let lo = match pair[1] {
            b'0'..=b'9' => pair[1] - b'0',
            b'a'..=b'f' => pair[1] - b'a' + 10,
            b'A'..=b'F' => pair[1] - b'A' + 10,
            _ => return None,
        };
        key[i] = (hi << 4) | lo;
    }
    Some(key)
}

fn build_sinks(config: &AgentConfig) -> Vec<Box<dyn OutputSink>> {
    let mut sinks: Vec<Box<dyn OutputSink>> = Vec::new();
    for output in &config.outputs.enabled {
        match output.as_str() {
            #[cfg(feature = "native-grpc")]
            "native-grpc" => {
                let tls = MtlsConfig::new(
                    config.gateway_addr.clone(),
                    config.domain_name.clone(),
                    config.ca_cert_path.clone(),
                    config.client_cert_path.clone(),
                    config.client_key_path.clone(),
                );
                sinks.push(Box::new(NativeGrpcSink::new(tls)));
            }
            #[cfg(feature = "file")]
            "file" => {
                if let Ok(sink) = FileSink::new(FileSinkConfig {
                    dest_id: "file".to_owned(),
                    path: config.outputs.file_path.clone(),
                    max_file_bytes: config.outputs.file_max_bytes,
                    max_rotated_files: config.outputs.file_max_rotated,
                }) {
                    sinks.push(Box::new(sink));
                }
            }
            #[cfg(feature = "syslog")]
            "syslog" => {
                if let Ok(sink) = SyslogSink::new(SyslogSinkConfig {
                    addr: config.outputs.syslog_addr.clone(),
                    tcp: config.outputs.syslog_tcp,
                    ..Default::default()
                }) {
                    sinks.push(Box::new(sink));
                }
            }
            #[cfg(feature = "http")]
            "http" if !config.outputs.http_url.is_empty() => {
                if let Ok(sink) = HttpSink::new(HttpSinkConfig {
                    dest_id: "http".to_owned(),
                    url: config.outputs.http_url.clone(),
                    bearer_token: config.outputs.http_bearer_token.clone(),
                    ca_cert_path: config.outputs.http_ca_cert_path.clone(),
                }) {
                    sinks.push(Box::new(sink));
                }
            }
            #[cfg(feature = "otlp")]
            "otlp" => {
                if !config.outputs.otlp_endpoint.is_empty() {
                    if let Ok(sink) = OtlpSink::new(OtlpSinkConfig {
                        dest_id: "otlp".to_owned(),
                        endpoint: config.outputs.otlp_endpoint.clone(),
                        bearer_token: config.outputs.otlp_bearer_token.clone(),
                        ca_cert_path: config.outputs.http_ca_cert_path.clone(),
                    }) {
                        sinks.push(Box::new(sink));
                    }
                }
            }
            #[cfg(feature = "prom-remote-write")]
            "prom-remote-write" => {
                if !config.outputs.prom_remote_write_url.is_empty() {
                    if let Ok(sink) = PromRemoteWriteSink::new(PromRemoteWriteConfig {
                        dest_id: "prom-remote-write".to_owned(),
                        url: config.outputs.prom_remote_write_url.clone(),
                        bearer_token: config.outputs.prom_bearer_token.clone(),
                        ca_cert_path: config.outputs.http_ca_cert_path.clone(),
                    }) {
                        sinks.push(Box::new(sink));
                    }
                }
            }
            #[cfg(feature = "kafka")]
            "kafka" => {
                if !config.outputs.kafka_brokers.is_empty() {
                    if let Ok(sink) = KafkaSink::new(KafkaSinkConfig {
                        dest_id: "kafka".to_owned(),
                        brokers: config.outputs.kafka_brokers.clone(),
                        topic: config.outputs.kafka_topic.clone(),
                        partition: 0,
                    }) {
                        sinks.push(Box::new(sink));
                    }
                }
            }
            _ => {}
        }
    }

    #[cfg(feature = "native-grpc")]
    if sinks.is_empty() {
        let tls = MtlsConfig::new(
            config.gateway_addr.clone(),
            config.domain_name.clone(),
            config.ca_cert_path.clone(),
            config.client_cert_path.clone(),
            config.client_key_path.clone(),
        );
        sinks.push(Box::new(NativeGrpcSink::new(tls)));
    }

    sinks
}

#[tokio::main(flavor = "current_thread")]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    if std::env::args().skip(1).any(|a| a == "--version" || a == "-V") {
        println!("{}", env!("CARGO_PKG_VERSION"));
        return Ok(());
    }
    let config = AgentConfig::from_env_and_args();
    if config.health_check {
        return Ok(());
    }

    let exe_path = std::env::current_exe().ok();
    let health_window = exe_path
        .as_deref()
        .map(updater::StartupHealthWindow::from_exe);

    #[cfg(not(feature = "local-json"))]
    let mut metrics =
        SysinfoSource::new().with_process_interval_ticks(config.process_interval_ticks);
    #[cfg(feature = "local-json")]
    let mut metrics = {
        let sysinfo =
            SysinfoSource::new().with_process_interval_ticks(config.process_interval_ticks);
        let urls: Vec<String> = std::env::var("ZENVORA_LOCAL_JSON_URLS")
            .unwrap_or_default()
            .split(',')
            .map(|s| s.trim().to_owned())
            .filter(|s| !s.is_empty())
            .collect();
        let local_src = LocalJsonSource::from_urls(&urls)
            .map_err(|e| format!("invalid ZENVORA_LOCAL_JSON_URLS: {e}"))?;
        CombinedMetricsSource::new(sysinfo, local_src)
    };
    let mut buffer =
        BoundedSqliteBuffer::open_or_recover(&config.buffer_path, BufferConfig::default())?;
    let mut sinks = build_sinks(&config);
    let mut poller = RemoteConfigPoller::new(&config);
    let tailer = if !config.allowed_log_roots.is_empty() {
        LogTailer::new(LogTailerConfig {
            allowed_log_roots: config.allowed_log_roots.clone(),
            ..Default::default()
        })
        .ok()
    } else {
        None
    };

    println!(
        "zenvora agent-core starting: host_id={} tenant_id={} gateway={} interval={}s buffer={} outputs={}",
        config.host_id,
        config.tenant_id,
        config.gateway_addr,
        config.interval_secs,
        config.buffer_path.display(),
        config.outputs.enabled.join(",")
    );

    run_agent_loop(
        &config,
        &mut metrics,
        tailer.as_ref(),
        &mut buffer,
        &mut sinks,
        &mut poller,
        exe_path.as_deref(),
        health_window,
    )
    .await
    .map_err(|err| format!("agent loop failed: {err:?}"))?;

    Ok(())
}

#[allow(clippy::too_many_arguments)]
async fn run_agent_loop<M: MetricsSource>(
    config: &AgentConfig,
    metrics: &mut M,
    tailer: Option<&LogTailer>,
    buffer: &mut BoundedSqliteBuffer,
    sinks: &mut [Box<dyn OutputSink>],
    poller: &mut RemoteConfigPoller,
    exe_path: Option<&Path>,
    mut health_window: Option<updater::StartupHealthWindow>,
) -> Result<(), TickError> {
    let mut interval = tokio::time::interval(Duration::from_secs(config.interval_secs));
    interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    let mut tick_count: u64 = 0;

    let dest_ids: Vec<String> = sinks.iter().map(|s| s.dest_id().to_owned()).collect();
    let dest_refs: Vec<&str> = dest_ids.iter().map(String::as_str).collect();

    loop {
        tokio::select! {
            _ = tokio::signal::ctrl_c() => {
                println!("zenvora agent-core shutting down");
                break;
            }
            _ = interval.tick() => {
                let tick_start = Instant::now();
                let mem_over_cap = config.max_memory_mb > 0
                    && self_rss_bytes().is_some_and(|rss| rss > config.max_memory_mb * 1024 * 1024);

                if !mem_over_cap {
                    if let Some(t) = tailer {
                        let _ = run_log_tail_once_for(config, t, buffer, &dest_refs);
                    }
                }
                let tick_ok = match run_once_multi(config, metrics, buffer, sinks).await {
                    Ok(_) => true,
                    Err(err) => {
                        println!("zenvora agent-core tick error: {err:?}");
                        false
                    }
                };
                if let (Some(exe), Some(window)) = (exe_path, health_window.as_mut()) {
                    if let Err(err) = window.record_tick(tick_ok, exe) {
                        println!("AGT-15: startup health window triggered rollback: {err}");
                    }
                }
                tick_count = tick_count.wrapping_add(1);
                if !mem_over_cap && tick_count % 6 == 1 && config.interval_secs < 60 {
                    poller.poll(&config.tenant_id, &config.host_id).await;
                }

                if config.max_cpu_pct > 0.0 {
                    let elapsed = tick_start.elapsed();
                    let budget = Duration::from_secs_f64(
                        (config.interval_secs as f64) * (config.max_cpu_pct / 100.0),
                    );
                    if elapsed > budget {
                        let backoff = (elapsed - budget).min(Duration::from_secs(5));
                        tokio::time::sleep(backoff).await;
                    }
                }
            }
        }
    }

    Ok(())
}
