use std::path::PathBuf;

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let manifest_dir = PathBuf::from(std::env::var("CARGO_MANIFEST_DIR")?);
    let proto_root = manifest_dir.join("../../../proto");
    let ingest_proto = proto_root.join("zenvora/ingest/v1/ingest.proto");

    println!("cargo:rerun-if-changed={}", ingest_proto.display());
    println!(
        "cargo:rerun-if-changed={}",
        proto_root.join("zenvora/ingest/v1/metrics.proto").display()
    );
    println!(
        "cargo:rerun-if-changed={}",
        proto_root.join("zenvora/ingest/v1/logs.proto").display()
    );
    println!(
        "cargo:rerun-if-changed={}",
        proto_root.join("zenvora/ingest/v1/events.proto").display()
    );

    let fds = protox::compile([ingest_proto], [proto_root])?;
    tonic_prost_build::configure()
        .build_server(false)
        .build_client(true)
        .compile_fds(fds)?;

    Ok(())
}
