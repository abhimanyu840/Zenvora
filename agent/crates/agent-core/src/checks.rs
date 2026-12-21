#![forbid(unsafe_code)]

use std::fmt;
use std::path::PathBuf;
use std::process::Stdio;
use std::time::Duration;

use ring::signature::{UnparsedPublicKey, ED25519};
use tokio::process::Command;

#[derive(Debug, Clone)]
pub struct ExternalCheckConfig {
    pub program: PathBuf,
    pub args: Vec<String>,
    pub timeout_ms: u64,
    pub max_output_bytes: usize,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CheckOutput {
    pub exit_code: i32,
    pub stdout: String,
    pub stderr: String,
}

#[derive(Debug)]
pub enum CheckError {
    NotAllowlisted(PathBuf),
    Io(std::io::Error),
    TimedOut(u64),
    Wasm(String),
    InvalidSignature,
}

impl fmt::Display for CheckError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::NotAllowlisted(path) => {
                write!(f, "check executable {} is not allowlisted", path.display())
            }
            Self::Io(err) => write!(f, "check execution error: {err}"),
            Self::TimedOut(ms) => write!(f, "check timed out after {ms} ms"),
            Self::Wasm(msg) => write!(f, "wasm check error: {msg}"),
            Self::InvalidSignature => write!(f, "check manifest ed25519 signature invalid"),
        }
    }
}

impl std::error::Error for CheckError {}

impl From<std::io::Error> for CheckError {
    fn from(err: std::io::Error) -> Self {
        Self::Io(err)
    }
}

pub fn verify_check_signature(
    public_key_bytes: &[u8; 32],
    manifest_bytes: &[u8],
    signature_bytes: &[u8],
) -> Result<(), CheckError> {
    if signature_bytes.len() != 64 {
        return Err(CheckError::InvalidSignature);
    }
    let key = UnparsedPublicKey::new(&ED25519, public_key_bytes);
    key.verify(manifest_bytes, signature_bytes)
        .map_err(|_| CheckError::InvalidSignature)
}

fn decode_hex(hex: &str) -> Result<Vec<u8>, CheckError> {
    let bytes = hex.as_bytes();
    if !bytes.len().is_multiple_of(2) {
        return Err(CheckError::InvalidSignature);
    }
    let mut out = Vec::with_capacity(bytes.len() / 2);
    for pair in bytes.as_chunks::<2>().0 {
        let hi = hex_nibble(pair[0]).ok_or(CheckError::InvalidSignature)?;
        let lo = hex_nibble(pair[1]).ok_or(CheckError::InvalidSignature)?;
        out.push((hi << 4) | lo);
    }
    Ok(out)
}

fn hex_nibble(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

fn extract_json_string_field<'a>(json: &'a str, key: &str) -> Option<&'a str> {
    let needle = format!("\"{key}\"");
    let key_pos = json.find(&needle)?;
    let after_key = &json[key_pos + needle.len()..];
    let colon_pos = after_key.find(':')?;
    let after_colon = after_key[colon_pos + 1..].trim_start();
    let rest = after_colon.strip_prefix('"')?;
    let end = rest.find('"')?;
    Some(&rest[..end])
}

fn has_non_empty_check_array(json: &str, key: &str) -> bool {
    let needle = format!("\"{key}\"");
    let Some(key_pos) = json.find(&needle) else {
        return false;
    };
    let after_key = &json[key_pos + needle.len()..];
    let Some(colon_pos) = after_key.find(':') else {
        return false;
    };
    let after_colon = after_key[colon_pos + 1..].trim_start();
    if let Some(rest) = after_colon.strip_prefix('[') {
        let inner = rest.trim_start();
        return !inner.starts_with(']');
    }
    true
}

/// SEC-15: Verify Ed25519 signature on server-pushed `PullConfig` exec/WASM check definitions.
/// Returns `Ok(0)` when no exec/WASM checks are present, `Ok(1)` when signed checks verify,
/// and `Err(CheckError::InvalidSignature)` if any exec/WASM check is unsigned or invalid.
pub fn verify_pull_config_checks(
    config_json: &[u8],
    trusted_public_key: Option<&[u8; 32]>,
) -> Result<usize, CheckError> {
    let text = std::str::from_utf8(config_json).map_err(|_| CheckError::InvalidSignature)?;
    let has_exec = has_non_empty_check_array(text, "exec_checks");
    let has_wasm = has_non_empty_check_array(text, "wasm_checks");
    if !has_exec && !has_wasm {
        return Ok(0);
    }

    let pubkey = trusted_public_key.ok_or(CheckError::InvalidSignature)?;
    let sig_hex = extract_json_string_field(text, "checks_signature_hex")
        .or_else(|| extract_json_string_field(text, "signature_hex"))
        .ok_or(CheckError::InvalidSignature)?;
    if sig_hex.is_empty() {
        return Err(CheckError::InvalidSignature);
    }
    let sig_bytes = decode_hex(sig_hex)?;
    let manifest = extract_json_string_field(text, "checks_manifest")
        .or_else(|| extract_json_string_field(text, "manifest"))
        .ok_or(CheckError::InvalidSignature)?;

    verify_check_signature(pubkey, manifest.as_bytes(), &sig_bytes)?;
    Ok(1)
}

pub async fn run_signed_external_check(
    public_key_bytes: &[u8; 32],
    manifest_bytes: &[u8],
    signature_bytes: &[u8],
    cfg: &ExternalCheckConfig,
    allowlist: &[PathBuf],
) -> Result<CheckOutput, CheckError> {
    verify_check_signature(public_key_bytes, manifest_bytes, signature_bytes)?;
    run_external_check(cfg, allowlist).await
}

pub async fn run_external_check(
    cfg: &ExternalCheckConfig,
    allowlist: &[PathBuf],
) -> Result<CheckOutput, CheckError> {
    let canonical_prog = std::fs::canonicalize(&cfg.program)
        .map_err(|_| CheckError::NotAllowlisted(cfg.program.clone()))?;

    let is_allowed = allowlist
        .iter()
        .filter_map(|p| std::fs::canonicalize(p).ok())
        .any(|allowed| allowed == canonical_prog);

    if !is_allowed {
        return Err(CheckError::NotAllowlisted(cfg.program.clone()));
    }

    let mut cmd = Command::new(&canonical_prog);
    cmd.args(&cfg.args)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);

    let child = cmd.spawn()?;
    let timeout = Duration::from_millis(cfg.timeout_ms.max(1));

    let output = match tokio::time::timeout(timeout, child.wait_with_output()).await {
        Ok(res) => res?,
        Err(_) => return Err(CheckError::TimedOut(cfg.timeout_ms)),
    };

    let max_bytes = cfg.max_output_bytes.max(64);
    let mut stdout_bytes = output.stdout;
    stdout_bytes.truncate(max_bytes);
    let mut stderr_bytes = output.stderr;
    stderr_bytes.truncate(max_bytes);

    Ok(CheckOutput {
        exit_code: output.status.code().unwrap_or(-1),
        stdout: String::from_utf8_lossy(&stdout_bytes).into_owned(),
        stderr: String::from_utf8_lossy(&stderr_bytes).into_owned(),
    })
}

#[cfg(feature = "wasm-checks")]
pub fn run_signed_wasm_check(
    public_key_bytes: &[u8; 32],
    wasm_bytes: &[u8],
    signature_bytes: &[u8],
    func_name: &str,
    fuel_limit: u64,
) -> Result<i32, CheckError> {
    verify_check_signature(public_key_bytes, wasm_bytes, signature_bytes)?;
    run_wasm_check(wasm_bytes, func_name, fuel_limit)
}

#[cfg(feature = "wasm-checks")]
pub fn run_wasm_check(
    wasm_bytes: &[u8],
    func_name: &str,
    fuel_limit: u64,
) -> Result<i32, CheckError> {
    use wasmi::{Config, Engine, Linker, Module, Store};

    let mut config = Config::default();
    config.consume_fuel(true);

    let engine = Engine::new(&config);
    let module = Module::new(&engine, wasm_bytes).map_err(|e| CheckError::Wasm(e.to_string()))?;
    let mut store = Store::new(&engine, ());
    store
        .set_fuel(fuel_limit)
        .map_err(|e| CheckError::Wasm(e.to_string()))?;

    let linker = <Linker<()>>::new(&engine);
    let instance = linker
        .instantiate_and_start(&mut store, &module)
        .map_err(|e| CheckError::Wasm(e.to_string()))?;

    let func = instance
        .get_typed_func::<(), i32>(&store, func_name)
        .map_err(|e| CheckError::Wasm(e.to_string()))?;

    func.call(&mut store, ())
        .map_err(|e| CheckError::Wasm(e.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test(flavor = "current_thread")]
    async fn external_check_runs_allowlisted_and_kills_timed_out_process() {
        #[cfg(windows)]
        let (prog, ok_args, slow_args) = (
            PathBuf::from(r"C:\Windows\System32\cmd.exe"),
            vec!["/C".to_owned(), "echo".to_owned(), "ok".to_owned()],
            vec![
                "/C".to_owned(),
                "ping".to_owned(),
                "-n".to_owned(),
                "5".to_owned(),
                "127.0.0.1".to_owned(),
            ],
        );

        #[cfg(not(windows))]
        let (prog, ok_args, slow_args) = (
            PathBuf::from("/bin/sh"),
            vec!["-c".to_owned(), "echo ok".to_owned()],
            vec!["-c".to_owned(), "sleep 5".to_owned()],
        );

        let allowlist = vec![prog.clone()];

        let out = run_external_check(
            &ExternalCheckConfig {
                program: prog.clone(),
                args: ok_args,
                timeout_ms: 2000,
                max_output_bytes: 256,
            },
            &allowlist,
        )
        .await
        .expect("allowlisted check must succeed");
        assert_eq!(out.exit_code, 0);
        assert!(out.stdout.contains("ok"));

        let err = run_external_check(
            &ExternalCheckConfig {
                program: prog.clone(),
                args: slow_args,
                timeout_ms: 100,
                max_output_bytes: 256,
            },
            &allowlist,
        )
        .await
        .expect_err("slow check must time out");
        assert!(matches!(err, CheckError::TimedOut(100)));

        let denied = run_external_check(
            &ExternalCheckConfig {
                program: prog,
                args: vec![],
                timeout_ms: 500,
                max_output_bytes: 256,
            },
            &[],
        )
        .await
        .expect_err("non-allowlisted executable must be rejected");
        assert!(matches!(denied, CheckError::NotAllowlisted(_)));
    }

    #[cfg(feature = "wasm-checks")]
    #[test]
    fn wasm_check_executes_with_fuel_limit() {
        // Minimal valid WASM module exporting `check() -> i32` returning 42:
        // (module (func (export "check") (result i32) i32.const 42))
        let wasm: &[u8] = &[
            0x00, 0x61, 0x73, 0x6d, // magic
            0x01, 0x00, 0x00, 0x00, // version
            0x01, 0x05, 0x01, 0x60, 0x00, 0x01, 0x7f, // type: () -> i32
            0x03, 0x02, 0x01, 0x00, // func 0 -> type 0
            0x07, 0x09, 0x01, 0x05, b'c', b'h', b'e', b'c', b'k', 0x00,
            0x00, // export "check"
            0x0a, 0x06, 0x01, 0x04, 0x00, 0x41, 0x2a, 0x0b, // code: i32.const 42, end
        ];
        let code = run_wasm_check(wasm, "check", 10_000).expect("wasm check passes");
        assert_eq!(code, 42);
    }

    #[tokio::test(flavor = "current_thread")]
    async fn signed_check_rejects_tampered_and_accepts_valid_manifest() {
        use ring::rand::SystemRandom;
        use ring::signature::{Ed25519KeyPair, KeyPair};

        let rng = SystemRandom::new();
        let pkcs8 = Ed25519KeyPair::generate_pkcs8(&rng).expect("pkcs8");
        let kp = Ed25519KeyPair::from_pkcs8(pkcs8.as_ref()).expect("keypair");
        let mut pubkey = [0u8; 32];
        pubkey.copy_from_slice(kp.public_key().as_ref());

        let manifest = br#"{"program":"echo","args":["ok"]}"#;
        let sig = kp.sign(manifest);

        #[cfg(windows)]
        let (prog, ok_args) = (
            PathBuf::from(r"C:\Windows\System32\cmd.exe"),
            vec!["/C".to_owned(), "echo".to_owned(), "ok".to_owned()],
        );
        #[cfg(not(windows))]
        let (prog, ok_args) = (
            PathBuf::from("/bin/sh"),
            vec!["-c".to_owned(), "echo ok".to_owned()],
        );
        let allowlist = vec![prog.clone()];
        let cfg = ExternalCheckConfig {
            program: prog,
            args: ok_args,
            timeout_ms: 2000,
            max_output_bytes: 256,
        };

        let ok = run_signed_external_check(&pubkey, manifest, sig.as_ref(), &cfg, &allowlist)
            .await
            .expect("valid signature must execute");
        assert_eq!(ok.exit_code, 0);

        let err = run_signed_external_check(
            &pubkey,
            br#"{"program":"rm","args":["-rf"]}"#,
            sig.as_ref(),
            &cfg,
            &allowlist,
        )
        .await
        .expect_err("tampered manifest must fail signature check");
        assert!(matches!(err, CheckError::InvalidSignature));
    }

    #[test]
    fn unsigned_exec_and_wasm_pull_config_checks_are_rejected() {
        use ring::rand::SystemRandom;
        use ring::signature::{Ed25519KeyPair, KeyPair};

        let rng = SystemRandom::new();
        let pkcs8 = Ed25519KeyPair::generate_pkcs8(&rng).expect("pkcs8");
        let kp = Ed25519KeyPair::from_pkcs8(pkcs8.as_ref()).expect("keypair");
        let mut pubkey = [0u8; 32];
        pubkey.copy_from_slice(kp.public_key().as_ref());

        // 1. Unsigned exec_checks in PullConfig must be rejected.
        let unsigned_exec = br#"{"exec_checks":[{"program":"echo","args":["ok"]}]}"#;
        let err = verify_pull_config_checks(unsigned_exec, Some(&pubkey))
            .expect_err("unsigned exec_checks must be rejected");
        assert!(matches!(err, CheckError::InvalidSignature));

        // 2. Empty signature_hex on wasm_checks in PullConfig must be rejected.
        let unsigned_wasm =
            br#"{"wasm_checks":[{"name":"probe"}],"checks_manifest":"probe","checks_signature_hex":""}"#;
        let err = verify_pull_config_checks(unsigned_wasm, Some(&pubkey))
            .expect_err("unsigned wasm_checks must be rejected");
        assert!(matches!(err, CheckError::InvalidSignature));

        // 3. No trusted public key configured -> exec_checks must be rejected.
        let manifest = "exec:echo:ok";
        let sig = kp.sign(manifest.as_bytes());
        let sig_hex: String = sig.as_ref().iter().map(|b| format!("{b:02x}")).collect();
        let signed_payload = format!(
            r#"{{"exec_checks":[{{"program":"echo"}}],"checks_manifest":"{manifest}","checks_signature_hex":"{sig_hex}"}}"#
        );
        let no_key_err = verify_pull_config_checks(signed_payload.as_bytes(), None)
            .expect_err("missing trusted public key must reject checks");
        assert!(matches!(no_key_err, CheckError::InvalidSignature));

        // 4. Validly signed PullConfig check passes.
        let ok = verify_pull_config_checks(signed_payload.as_bytes(), Some(&pubkey))
            .expect("validly signed PullConfig check must pass");
        assert_eq!(ok, 1);

        // 5. Config without exec_checks/wasm_checks is a no-op.
        let plain_cfg = br#"{"interval_secs":10,"exec_checks":[],"wasm_checks":[]}"#;
        assert_eq!(
            verify_pull_config_checks(plain_cfg, None).expect("empty checks ok"),
            0
        );
    }

    #[cfg(feature = "wasm-checks")]
    #[test]
    fn unsigned_wasm_check_is_rejected() {
        let wasm: &[u8] = &[
            0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, 0x01, 0x05, 0x01, 0x60, 0x00, 0x01,
            0x7f, 0x03, 0x02, 0x01, 0x00, 0x07, 0x09, 0x01, 0x05, b'c', b'h', b'e', b'c', b'k',
            0x00, 0x00, 0x0a, 0x06, 0x01, 0x04, 0x00, 0x41, 0x2a, 0x0b,
        ];
        let pubkey = [0u8; 32];
        let err = run_signed_wasm_check(&pubkey, wasm, &[], "check", 10_000)
            .expect_err("unsigned wasm check must be rejected");
        assert!(matches!(err, CheckError::InvalidSignature));
    }
}
