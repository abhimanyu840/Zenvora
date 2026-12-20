use std::fmt::Write as _;
use std::fs::{self, OpenOptions};
use std::future::Future;
use std::io::Write as _;
use std::path::{Path, PathBuf};
use std::pin::Pin;

use crate::proto::envelope::Payload;
use crate::proto::Envelope;
#[cfg(feature = "native-grpc")]
use crate::{ConfigClient, MtlsConfig, MtlsIngestClient};

pub type SinkFuture<'a> = Pin<Box<dyn Future<Output = Result<(), String>> + Send + 'a>>;

pub trait OutputSink: Send + Sync {
    fn dest_id(&self) -> &str;
    fn send_batch(&mut self, batch_id: &str, envelope: &Envelope) -> SinkFuture<'_>;
}

#[cfg(feature = "native-grpc")]
pub struct NativeGrpcSink {
    dest_id: String,
    tls_config: MtlsConfig,
    ingest_client: Option<MtlsIngestClient>,
    config_client: Option<ConfigClient>,
    current_etag: String,
}

#[cfg(feature = "native-grpc")]
impl NativeGrpcSink {
    pub fn new(tls_config: MtlsConfig) -> Self {
        Self {
            dest_id: "native-grpc".to_owned(),
            tls_config,
            ingest_client: None,
            config_client: None,
            current_etag: String::new(),
        }
    }

    pub async fn poll_remote_config(&mut self, tenant_id: &str, host_id: &str) {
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
                    self.current_etag = pulled.etag;
                }
                Ok(None) => {}
                Err(_) => {
                    self.config_client = None;
                }
            }
        }
    }
}

#[cfg(feature = "native-grpc")]
impl OutputSink for NativeGrpcSink {
    fn dest_id(&self) -> &str {
        &self.dest_id
    }

    fn send_batch(&mut self, batch_id: &str, envelope: &Envelope) -> SinkFuture<'_> {
        let batch_id = batch_id.to_owned();
        let envelope = envelope.clone();
        Box::pin(async move {
            if self.ingest_client.is_none() {
                let connected = MtlsIngestClient::connect(&self.tls_config)
                    .await
                    .map_err(|err| err.to_string())?;
                self.ingest_client = Some(connected);
            }

            if let Some(client) = self.ingest_client.as_mut() {
                if let Err(err) = client.ingest_batch(envelope, batch_id).await {
                    self.ingest_client = None;
                    return Err(err.to_string());
                }
            }

            Ok(())
        })
    }
}

#[cfg(feature = "file")]
#[derive(Debug, Clone)]
pub struct FileSinkConfig {
    pub dest_id: String,
    pub path: PathBuf,
    pub max_file_bytes: u64,
    pub max_rotated_files: usize,
}

impl Default for FileSinkConfig {
    fn default() -> Self {
        Self {
            dest_id: "file".to_owned(),
            path: PathBuf::from("zenvora-agent.ndjson"),
            max_file_bytes: 16 * 1024 * 1024,
            max_rotated_files: 3,
        }
    }
}

#[cfg(feature = "file")]
pub struct FileSink {
    config: FileSinkConfig,
}

#[cfg(feature = "file")]
impl FileSink {
    pub fn new(config: FileSinkConfig) -> Result<Self, String> {
        if config.max_file_bytes == 0 {
            return Err("max_file_bytes must be > 0".to_owned());
        }
        if let Some(parent) = config.path.parent() {
            if !parent.as_os_str().is_empty() {
                fs::create_dir_all(parent).map_err(|err| err.to_string())?;
            }
        }
        Ok(Self { config })
    }

    fn write_ndjson(&self, batch_id: &str, envelope: &Envelope) -> Result<(), String> {
        let line = envelope_to_ndjson(batch_id, envelope);
        let bytes = line.as_bytes();

        let current_len = fs::metadata(&self.config.path)
            .map(|m| m.len())
            .unwrap_or(0);
        if current_len > 0
            && current_len.saturating_add(bytes.len() as u64) > self.config.max_file_bytes
        {
            rotate_file(&self.config.path, self.config.max_rotated_files)?;
        }

        let mut file = OpenOptions::new()
            .create(true)
            .append(true)
            .open(&self.config.path)
            .map_err(|err| err.to_string())?;
        file.write_all(bytes).map_err(|err| err.to_string())?;
        file.flush().map_err(|err| err.to_string())?;
        Ok(())
    }
}

#[cfg(feature = "file")]
impl OutputSink for FileSink {
    fn dest_id(&self) -> &str {
        &self.config.dest_id
    }

    fn send_batch(&mut self, batch_id: &str, envelope: &Envelope) -> SinkFuture<'_> {
        let result = self.write_ndjson(batch_id, envelope);
        Box::pin(async move { result })
    }
}

#[cfg(feature = "file")]
fn rotate_file(path: &Path, max_rotated_files: usize) -> Result<(), String> {
    if max_rotated_files == 0 {
        OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(true)
            .open(path)
            .map_err(|err| err.to_string())?;
        return Ok(());
    }

    for idx in (1..=max_rotated_files).rev() {
        let dst = rotated_path(path, idx);
        if idx == max_rotated_files && dst.exists() {
            fs::remove_file(&dst).map_err(|err| err.to_string())?;
        }
        if idx > 1 {
            let src = rotated_path(path, idx - 1);
            if src.exists() {
                fs::rename(&src, &dst).map_err(|err| err.to_string())?;
            }
        }
    }

    if path.exists() {
        let first_rotated = rotated_path(path, 1);
        fs::rename(path, &first_rotated).map_err(|err| err.to_string())?;
    }

    Ok(())
}

#[cfg(feature = "file")]
fn rotated_path(path: &Path, index: usize) -> PathBuf {
    let mut os = path.as_os_str().to_os_string();
    os.push(format!(".{index}"));
    PathBuf::from(os)
}

#[cfg(feature = "syslog")]
#[derive(Debug, Clone)]
pub struct SyslogSinkConfig {
    pub dest_id: String,
    pub addr: String,
    pub tcp: bool,
    pub priority: u8,
    pub app_name: String,
}

#[cfg(feature = "syslog")]
impl Default for SyslogSinkConfig {
    fn default() -> Self {
        Self {
            dest_id: "syslog".to_owned(),
            addr: "127.0.0.1:514".to_owned(),
            tcp: false,
            priority: 134, // local0.info
            app_name: "zenvora".to_owned(),
        }
    }
}

#[cfg(feature = "syslog")]
pub struct SyslogSink {
    config: SyslogSinkConfig,
}

#[cfg(feature = "syslog")]
impl SyslogSink {
    pub fn new(config: SyslogSinkConfig) -> Result<Self, String> {
        if config.addr.trim().is_empty() {
            return Err("syslog addr must not be empty".to_owned());
        }
        Ok(Self { config })
    }

    pub fn format_rfc5424(&self, batch_id: &str, envelope: &Envelope) -> String {
        let secs = envelope
            .sent_at
            .as_ref()
            .map(|ts| ts.seconds.max(0))
            .unwrap_or(0);
        let timestamp = format_unix_rfc3339(secs);
        let host = if envelope.host_id.is_empty() {
            "-"
        } else {
            &envelope.host_id
        };
        let msg_id = if batch_id.is_empty() { "-" } else { batch_id };
        let payload = envelope_to_ndjson(batch_id, envelope);
        let trimmed = payload.trim_end_matches('\n');
        format!(
            "<{}>1 {} {} {} - {} - {}",
            self.config.priority, timestamp, host, self.config.app_name, msg_id, trimmed
        )
    }
}

#[cfg(feature = "syslog")]
impl OutputSink for SyslogSink {
    fn dest_id(&self) -> &str {
        &self.config.dest_id
    }

    fn send_batch(&mut self, batch_id: &str, envelope: &Envelope) -> SinkFuture<'_> {
        let addr = self.config.addr.clone();
        let tcp = self.config.tcp;
        let line = self.format_rfc5424(batch_id, envelope);
        Box::pin(async move {
            if tcp {
                use tokio::io::AsyncWriteExt;
                let mut stream = tokio::net::TcpStream::connect(&addr)
                    .await
                    .map_err(|err| err.to_string())?;
                stream
                    .write_all(line.as_bytes())
                    .await
                    .map_err(|err| err.to_string())?;
                stream
                    .write_all(b"\n")
                    .await
                    .map_err(|err| err.to_string())?;
                stream.flush().await.map_err(|err| err.to_string())?;
            } else {
                let socket = tokio::net::UdpSocket::bind("0.0.0.0:0")
                    .await
                    .map_err(|err| err.to_string())?;
                socket
                    .send_to(line.as_bytes(), &addr)
                    .await
                    .map_err(|err| err.to_string())?;
            }
            Ok(())
        })
    }
}

#[cfg(feature = "syslog")]
fn format_unix_rfc3339(unix_secs: i64) -> String {
    let days = unix_secs.div_euclid(86_400);
    let secs_of_day = unix_secs.rem_euclid(86_400);
    let hour = secs_of_day / 3_600;
    let minute = (secs_of_day % 3_600) / 60;
    let second = secs_of_day % 60;

    // Howard Hinnant's civil-from-days algorithm (UTC).
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = mp + if mp < 10 { 3 } else { -9 };
    let year = y + if m <= 2 { 1 } else { 0 };

    format!("{year:04}-{m:02}-{d:02}T{hour:02}:{minute:02}:{second:02}Z")
}

#[cfg(feature = "http")]
#[derive(Debug, Clone)]
pub struct ParsedHttpUrl {
    pub is_tls: bool,
    pub host: String,
    pub port: u16,
    pub path_and_query: String,
    pub host_header: String,
}

#[cfg(feature = "http")]
pub fn parse_http_url(url: &str) -> Result<ParsedHttpUrl, String> {
    let (is_tls, rest) = if let Some(r) = url.strip_prefix("https://") {
        (true, r)
    } else if let Some(r) = url.strip_prefix("http://") {
        (false, r)
    } else {
        return Err(format!("unsupported URL scheme in '{url}'"));
    };

    let (authority, path_and_query) = match rest.find('/') {
        Some(idx) => (&rest[..idx], rest[idx..].to_owned()),
        None => (rest, "/".to_owned()),
    };

    if authority.is_empty() {
        return Err(format!("missing host in URL '{url}'"));
    }

    let default_port = if is_tls { 443 } else { 80 };
    let (host, port) = if let Some(colon) = authority.rfind(':') {
        let h = &authority[..colon];
        let p = authority[colon + 1..]
            .parse::<u16>()
            .map_err(|_| format!("invalid port in URL '{url}'"))?;
        (h.to_owned(), p)
    } else {
        (authority.to_owned(), default_port)
    };

    Ok(ParsedHttpUrl {
        is_tls,
        host,
        port,
        path_and_query,
        host_header: authority.to_owned(),
    })
}

#[cfg(feature = "http")]
pub async fn http_post_bytes(
    url: &str,
    content_type: &str,
    bearer_token: Option<&str>,
    ca_cert_path: Option<&Path>,
    extra_headers: &[(&str, &str)],
    body: Vec<u8>,
) -> Result<(), String> {
    use http::{Method, Request};
    use http_body_util::Full;
    use hyper::body::Bytes;
    use hyper_util::rt::TokioIo;
    use std::sync::Arc;

    let parsed = parse_http_url(url)?;
    let addr = format!("{}:{}", parsed.host, parsed.port);

    let mut req_builder = Request::builder()
        .method(Method::POST)
        .uri(&parsed.path_and_query)
        .header("Host", &parsed.host_header)
        .header("Content-Type", content_type);

    if let Some(token) = bearer_token {
        if !token.is_empty() {
            req_builder = req_builder.header("Authorization", format!("Bearer {token}"));
        }
    }
    for (k, v) in extra_headers {
        req_builder = req_builder.header(*k, *v);
    }

    let req = req_builder
        .body(Full::new(Bytes::from(body)))
        .map_err(|err| err.to_string())?;

    let tcp = tokio::net::TcpStream::connect(&addr)
        .await
        .map_err(|err| err.to_string())?;

    let status = if parsed.is_tls {
        let mut root_store = rustls::RootCertStore::empty();
        if let Some(ca_path) = ca_cert_path {
            let pem_bytes = fs::read(ca_path).map_err(|err| err.to_string())?;
            use rustls_pki_types::pem::PemObject;
            for cert in rustls_pki_types::CertificateDer::pem_slice_iter(&pem_bytes) {
                let cert = cert.map_err(|err| err.to_string())?;
                root_store.add(cert).map_err(|err| err.to_string())?;
            }
        }
        let tls_cfg = rustls::ClientConfig::builder()
            .with_root_certificates(root_store)
            .with_no_client_auth();
        let connector = tokio_rustls::TlsConnector::from(Arc::new(tls_cfg));
        let server_name = rustls_pki_types::ServerName::try_from(parsed.host.clone())
            .map_err(|err| err.to_string())?;
        let tls_stream = connector
            .connect(server_name, tcp)
            .await
            .map_err(|err| err.to_string())?;

        let (mut sender, conn) = hyper::client::conn::http1::handshake(TokioIo::new(tls_stream))
            .await
            .map_err(|err| err.to_string())?;
        tokio::spawn(async move {
            let _ = conn.await;
        });
        let resp = sender
            .send_request(req)
            .await
            .map_err(|err| err.to_string())?;
        resp.status()
    } else {
        let (mut sender, conn) = hyper::client::conn::http1::handshake(TokioIo::new(tcp))
            .await
            .map_err(|err| err.to_string())?;
        tokio::spawn(async move {
            let _ = conn.await;
        });
        let resp = sender
            .send_request(req)
            .await
            .map_err(|err| err.to_string())?;
        resp.status()
    };

    if !status.is_success() {
        return Err(format!("http sink received non-2xx status: {status}"));
    }
    Ok(())
}

#[cfg(feature = "http")]
#[derive(Debug, Clone)]
pub struct HttpSinkConfig {
    pub dest_id: String,
    pub url: String,
    pub bearer_token: Option<String>,
    pub ca_cert_path: Option<PathBuf>,
}

#[cfg(feature = "http")]
pub struct HttpSink {
    config: HttpSinkConfig,
}

#[cfg(feature = "http")]
impl HttpSink {
    pub fn new(config: HttpSinkConfig) -> Result<Self, String> {
        let _ = parse_http_url(&config.url)?;
        Ok(Self { config })
    }
}

#[cfg(feature = "http")]
impl OutputSink for HttpSink {
    fn dest_id(&self) -> &str {
        &self.config.dest_id
    }

    fn send_batch(&mut self, batch_id: &str, envelope: &Envelope) -> SinkFuture<'_> {
        let url = self.config.url.clone();
        let token = self.config.bearer_token.clone();
        let ca = self.config.ca_cert_path.clone();
        let body = envelope_to_ndjson(batch_id, envelope).into_bytes();
        Box::pin(async move {
            http_post_bytes(
                &url,
                "application/json",
                token.as_deref(),
                ca.as_deref(),
                &[],
                body,
            )
            .await
        })
    }
}

pub fn envelope_to_ndjson(batch_id: &str, envelope: &Envelope) -> String {
    let mut out = String::with_capacity(256);
    let sent_at_ms = envelope
        .sent_at
        .as_ref()
        .map(|ts| ts.seconds.saturating_mul(1000) + i64::from(ts.nanos / 1_000_000))
        .unwrap_or(0);

    out.push_str("{\"batch_id\":\"");
    push_json_escaped(&mut out, batch_id);
    out.push_str("\",\"tenant_id\":\"");
    push_json_escaped(&mut out, &envelope.tenant_id);
    out.push_str("\",\"host_id\":\"");
    push_json_escaped(&mut out, &envelope.host_id);
    let _ = write!(out, "\",\"sent_at_ms\":{sent_at_ms}");

    match &envelope.payload {
        Some(Payload::Metrics(batch)) => {
            out.push_str(",\"kind\":\"metrics\",\"samples\":[");
            for (idx, sample) in batch.samples.iter().enumerate() {
                if idx > 0 {
                    out.push(',');
                }
                let ts_ms = sample
                    .timestamp
                    .as_ref()
                    .map(|ts| ts.seconds.saturating_mul(1000) + i64::from(ts.nanos / 1_000_000))
                    .unwrap_or(sent_at_ms);
                out.push_str("{\"name\":\"");
                push_json_escaped(&mut out, &sample.metric_name);
                out.push_str("\",\"unit\":\"");
                push_json_escaped(&mut out, &sample.unit);
                let _ = write!(
                    out,
                    "\",\"value\":{},\"counter_value\":{},\"timestamp_ms\":{},\"labels\":{{",
                    if sample.value.is_finite() {
                        sample.value
                    } else {
                        0.0
                    },
                    sample.counter_value,
                    ts_ms
                );
                let mut first_label = true;
                for (k, v) in &sample.labels {
                    if !first_label {
                        out.push(',');
                    }
                    first_label = false;
                    out.push('"');
                    push_json_escaped(&mut out, k);
                    out.push_str("\":\"");
                    push_json_escaped(&mut out, v);
                    out.push('"');
                }
                out.push_str("}}");
            }
            out.push(']');
        }
        Some(Payload::Logs(batch)) => {
            out.push_str(",\"kind\":\"logs\",\"records\":[");
            for (idx, rec) in batch.records.iter().enumerate() {
                if idx > 0 {
                    out.push(',');
                }
                let ts_ms = rec
                    .timestamp
                    .as_ref()
                    .map(|ts| ts.seconds.saturating_mul(1000) + i64::from(ts.nanos / 1_000_000))
                    .unwrap_or(sent_at_ms);
                out.push_str("{\"source\":\"");
                push_json_escaped(&mut out, &rec.source);
                out.push_str("\",\"body\":\"");
                push_json_escaped(&mut out, &rec.body);
                let _ = write!(
                    out,
                    "\",\"severity\":{},\"timestamp_ms\":{}}}",
                    rec.severity, ts_ms
                );
            }
            out.push(']');
        }
        Some(Payload::Events(_)) => {
            out.push_str(",\"kind\":\"events\"");
        }
        Some(Payload::Heartbeat(_)) => {
            out.push_str(",\"kind\":\"heartbeat\"");
        }
        None => {
            out.push_str(",\"kind\":\"empty\"");
        }
    }

    out.push_str("}\n");
    out
}

pub fn push_json_escaped(out: &mut String, input: &str) {
    for ch in input.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => {
                let _ = write!(out, "\\u{:04x}", c as u32);
            }
            c => out.push(c),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::proto::{MetricBatch, MetricKind, MetricSample};
    use prost_types::Timestamp;
    use std::collections::HashMap;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn sample_envelope(metric_name: &str) -> Envelope {
        let mut labels = HashMap::new();
        labels.insert("env".to_owned(), "prod".to_owned());
        Envelope {
            tenant_id: "tenant-1".to_owned(),
            host_id: "host-1".to_owned(),
            schema_version: 1,
            sent_at: Some(Timestamp {
                seconds: 1_700_000_000,
                nanos: 0,
            }),
            payload: Some(Payload::Metrics(MetricBatch {
                samples: vec![MetricSample {
                    metric_name: metric_name.to_owned(),
                    unit: "percent".to_owned(),
                    kind: MetricKind::Gauge as i32,
                    labels,
                    timestamp: Some(Timestamp {
                        seconds: 1_700_000_000,
                        nanos: 0,
                    }),
                    value: 42.5,
                    counter_value: 0,
                }],
            })),
            ..Default::default()
        }
    }

    #[tokio::test(flavor = "current_thread")]
    async fn file_sink_writes_ndjson_and_rotates_on_max_bytes() {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("time")
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("hb-filesink-{nanos}"));
        let path = dir.join("metrics.ndjson");

        let mut sink = FileSink::new(FileSinkConfig {
            dest_id: "file".to_owned(),
            path: path.clone(),
            max_file_bytes: 180,
            max_rotated_files: 2,
        })
        .expect("create file sink");

        let env1 = sample_envelope("cpu.util");
        sink.send_batch("b1", &env1).await.expect("write 1");
        let env2 = sample_envelope("mem.util");
        sink.send_batch("b2", &env2).await.expect("write 2");

        let active = fs::read_to_string(&path).expect("read active file");
        let rotated = fs::read_to_string(rotated_path(&path, 1)).expect("read rotated .1");
        assert!(rotated.contains("cpu.util"));
        assert!(active.contains("mem.util"));

        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(feature = "syslog")]
    #[tokio::test(flavor = "current_thread")]
    async fn syslog_sink_formats_rfc5424_and_delivers_udp() {
        let listener = tokio::net::UdpSocket::bind("127.0.0.1:0")
            .await
            .expect("bind udp");
        let addr = listener.local_addr().expect("local addr").to_string();

        let mut sink = SyslogSink::new(SyslogSinkConfig {
            addr,
            ..Default::default()
        })
        .expect("syslog sink");

        let env = sample_envelope("disk.io");
        sink.send_batch("b-syslog", &env)
            .await
            .expect("send syslog udp");

        let mut buf = vec![0u8; 4096];
        let (n, _) = listener.recv_from(&mut buf).await.expect("recv udp");
        let msg = String::from_utf8(buf[..n].to_vec()).expect("utf8");
        assert!(msg.starts_with("<134>1 2023-11-14T22:13:20Z host-1 zenvora - b-syslog - "));
        assert!(msg.contains("\"name\":\"disk.io\""));
    }

    #[cfg(feature = "http")]
    #[tokio::test(flavor = "current_thread")]
    async fn http_sink_posts_json_with_bearer_token_via_hyper() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind tcp");
        let addr = listener.local_addr().expect("local addr");

        let server = tokio::spawn(async move {
            let (mut sock, _) = listener.accept().await.expect("accept");
            let mut req_buf = vec![0u8; 4096];
            let n = sock.read(&mut req_buf).await.expect("read");
            let req_text = String::from_utf8_lossy(&req_buf[..n]).to_string();
            sock.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n")
                .await
                .expect("write resp");
            req_text
        });

        let mut sink = HttpSink::new(HttpSinkConfig {
            dest_id: "http".to_owned(),
            url: format!("http://{addr}/ingest"),
            bearer_token: Some("tok-123".to_owned()),
            ca_cert_path: None,
        })
        .expect("http sink");

        let env = sample_envelope("net.rx");
        sink.send_batch("b-http", &env).await.expect("send http");

        let captured = server.await.expect("server join");
        let lower = captured.to_ascii_lowercase();
        assert!(captured.starts_with("POST /ingest HTTP/1.1"));
        assert!(lower.contains("authorization: bearer tok-123"));
        assert!(lower.contains("content-type: application/json"));
        assert!(captured.contains("\"name\":\"net.rx\""));
    }
}
