#![forbid(unsafe_code)]

#[cfg(feature = "kafka")]
pub mod kafka;
#[cfg(feature = "otlp")]
pub mod otlp;
#[cfg(feature = "prom-remote-write")]
pub mod prom_remote_write;
pub mod sink;

#[cfg(feature = "kafka")]
pub use kafka::{KafkaSink, KafkaSinkConfig};
#[cfg(feature = "otlp")]
pub use otlp::{OtlpSink, OtlpSinkConfig};
#[cfg(feature = "prom-remote-write")]
pub use prom_remote_write::{PromRemoteWriteConfig, PromRemoteWriteSink};
#[cfg(feature = "native-grpc")]
pub use sink::NativeGrpcSink;
#[cfg(feature = "file")]
pub use sink::{FileSink, FileSinkConfig};
#[cfg(feature = "http")]
pub use sink::{HttpSink, HttpSinkConfig};
pub use sink::{OutputSink, SinkFuture};
#[cfg(feature = "syslog")]
pub use sink::{SyslogSink, SyslogSinkConfig};

use std::fmt;
use std::path::PathBuf;
use std::time::Duration;

use tonic::transport::{Certificate, Channel, ClientTlsConfig, Endpoint, Identity};

pub mod proto {
    tonic::include_proto!("zenvora.ingest.v1");
}

use proto::config_service_client::ConfigServiceClient;
use proto::ingest_service_client::IngestServiceClient;
use proto::{
    Envelope, IngestBatchRequest, IngestBatchResponse, PullConfigRequest, PullConfigResponse,
};

#[derive(Debug, Clone)]
pub struct MtlsConfig {
    pub endpoint: String,
    pub domain_name: String,
    pub ca_pem_path: PathBuf,
    pub cert_pem_path: PathBuf,
    pub key_pem_path: PathBuf,
    pub connect_timeout: Duration,
    pub request_timeout: Duration,
}

impl MtlsConfig {
    pub fn new(
        endpoint: impl Into<String>,
        domain_name: impl Into<String>,
        ca_pem_path: impl Into<PathBuf>,
        cert_pem_path: impl Into<PathBuf>,
        key_pem_path: impl Into<PathBuf>,
    ) -> Self {
        Self {
            endpoint: endpoint.into(),
            domain_name: domain_name.into(),
            ca_pem_path: ca_pem_path.into(),
            cert_pem_path: cert_pem_path.into(),
            key_pem_path: key_pem_path.into(),
            connect_timeout: Duration::from_secs(5),
            request_timeout: Duration::from_secs(5),
        }
    }
}

#[derive(Debug)]
pub enum TransportError {
    Io(std::io::Error),
    TonicTransport(tonic::transport::Error),
    TonicStatus(tonic::Status),
}

impl fmt::Display for TransportError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Io(err) => write!(f, "transport I/O error: {err}"),
            Self::TonicTransport(err) => write!(f, "gRPC transport error: {err}"),
            Self::TonicStatus(status) => write!(f, "gRPC status error: {status}"),
        }
    }
}

impl std::error::Error for TransportError {}

impl From<std::io::Error> for TransportError {
    fn from(err: std::io::Error) -> Self {
        Self::Io(err)
    }
}

impl From<tonic::transport::Error> for TransportError {
    fn from(err: tonic::transport::Error) -> Self {
        Self::TonicTransport(err)
    }
}

impl From<tonic::Status> for TransportError {
    fn from(err: tonic::Status) -> Self {
        Self::TonicStatus(err)
    }
}

pub struct MtlsIngestClient {
    client: IngestServiceClient<Channel>,
}

async fn connect_mtls_channel(cfg: &MtlsConfig) -> Result<Channel, TransportError> {
    let ca_pem = std::fs::read(&cfg.ca_pem_path)?;
    let cert_pem = std::fs::read(&cfg.cert_pem_path)?;
    let key_pem = std::fs::read(&cfg.key_pem_path)?;

    let tls = ClientTlsConfig::new()
        .ca_certificate(Certificate::from_pem(ca_pem))
        .identity(Identity::from_pem(cert_pem, key_pem))
        .domain_name(&cfg.domain_name);

    let channel = Endpoint::from_shared(cfg.endpoint.clone())?
        .tls_config(tls)?
        .connect_timeout(cfg.connect_timeout)
        .timeout(cfg.request_timeout)
        .connect()
        .await?;

    Ok(channel)
}

impl MtlsIngestClient {
    pub async fn connect(cfg: &MtlsConfig) -> Result<Self, TransportError> {
        let channel = connect_mtls_channel(cfg).await?;
        Ok(Self {
            client: IngestServiceClient::new(channel),
        })
    }

    pub fn from_channel(channel: Channel) -> Self {
        Self {
            client: IngestServiceClient::new(channel),
        }
    }

    pub async fn ingest_batch(
        &mut self,
        envelope: Envelope,
        batch_id: String,
    ) -> Result<IngestBatchResponse, TransportError> {
        let request = IngestBatchRequest {
            envelope: Some(envelope),
            batch_id,
        };
        let response = self.client.ingest_batch(request).await?;
        Ok(response.into_inner())
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PulledConfig {
    pub etag: String,
    pub config_json: Vec<u8>,
}

pub struct ConfigClient {
    client: ConfigServiceClient<Channel>,
}

impl ConfigClient {
    pub async fn connect(cfg: &MtlsConfig) -> Result<Self, TransportError> {
        let channel = connect_mtls_channel(cfg).await?;
        Ok(Self {
            client: ConfigServiceClient::new(channel),
        })
    }

    pub fn from_channel(channel: Channel) -> Self {
        Self {
            client: ConfigServiceClient::new(channel),
        }
    }

    pub async fn pull_config(
        &mut self,
        tenant_id: &str,
        host_id: &str,
        current_etag: &str,
    ) -> Result<Option<PulledConfig>, TransportError> {
        let request = build_pull_config_request(tenant_id, host_id, current_etag);
        let response = self.client.pull_config(request).await?;
        Ok(parse_pull_config_response(response.into_inner()))
    }
}

pub fn build_pull_config_request(
    tenant_id: &str,
    host_id: &str,
    current_etag: &str,
) -> PullConfigRequest {
    PullConfigRequest {
        tenant_id: tenant_id.to_owned(),
        host_id: host_id.to_owned(),
        schema_version: 1,
        current_etag: current_etag.to_owned(),
    }
}

pub fn parse_pull_config_response(resp: PullConfigResponse) -> Option<PulledConfig> {
    if resp.unchanged {
        None
    } else {
        Some(PulledConfig {
            etag: resp.etag,
            config_json: resp.config_json,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pull_config_request_and_response_etag_handling() {
        let req = build_pull_config_request("tenant-1", "host-1", "etag-v1");
        assert_eq!(req.tenant_id, "tenant-1");
        assert_eq!(req.host_id, "host-1");
        assert_eq!(req.schema_version, 1);
        assert_eq!(req.current_etag, "etag-v1");

        let unchanged = PullConfigResponse {
            unchanged: true,
            etag: "etag-v1".to_owned(),
            config_json: Vec::new(),
        };
        assert_eq!(parse_pull_config_response(unchanged), None);

        let updated = PullConfigResponse {
            unchanged: false,
            etag: "etag-v2".to_owned(),
            config_json: br#"{"interval_secs":5}"#.to_vec(),
        };
        assert_eq!(
            parse_pull_config_response(updated),
            Some(PulledConfig {
                etag: "etag-v2".to_owned(),
                config_json: br#"{"interval_secs":5}"#.to_vec(),
            })
        );
    }
}
