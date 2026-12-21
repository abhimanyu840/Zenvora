#![forbid(unsafe_code)]

use std::fmt;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use ring::signature::{UnparsedPublicKey, ED25519};

#[derive(Debug)]
pub enum UpdateError {
    InvalidSignature,
    Io(std::io::Error),
    HealthCheckFailedRolledBack(String),
}

impl fmt::Display for UpdateError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidSignature => write!(f, "ed25519 signature verification failed"),
            Self::Io(err) => write!(f, "update I/O error: {err}"),
            Self::HealthCheckFailedRolledBack(reason) => {
                write!(f, "health check failed, rolled back: {reason}")
            }
        }
    }
}

impl std::error::Error for UpdateError {}

impl From<std::io::Error> for UpdateError {
    fn from(err: std::io::Error) -> Self {
        Self::Io(err)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UpdateOutcome {
    pub backup_path: PathBuf,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SignedUpdateManifest {
    pub version: String,
    pub sha256_hex: String,
    pub signature_hex: String,
    pub artifact_base64: Option<String>,
    pub staged_path: Option<PathBuf>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StartupHealthWindow {
    pub required_healthy_ticks: u32,
    pub observed_healthy_ticks: u32,
    pub pending_backup: bool,
}

impl StartupHealthWindow {
    pub fn from_exe(exe_path: &Path) -> Self {
        Self {
            required_healthy_ticks: 3,
            observed_healthy_ticks: 0,
            pending_backup: backup_binary_path(exe_path).exists(),
        }
    }

    pub fn with_required_ticks(mut self, ticks: u32) -> Self {
        self.required_healthy_ticks = ticks.max(1);
        self
    }

    pub fn record_tick(&mut self, ok: bool, exe_path: &Path) -> Result<bool, UpdateError> {
        if !self.pending_backup {
            return Ok(false);
        }
        if ok {
            self.observed_healthy_ticks = self.observed_healthy_ticks.saturating_add(1);
            if self.observed_healthy_ticks >= self.required_healthy_ticks {
                cleanup_old_binary(exe_path)?;
                self.pending_backup = false;
                return Ok(true);
            }
            Ok(false)
        } else {
            rollback_if_backup_exists(exe_path)?;
            self.pending_backup = false;
            Err(UpdateError::HealthCheckFailedRolledBack(
                "startup health window failed".to_owned(),
            ))
        }
    }
}

pub fn parse_ed25519_public_key_hex(hex: &str) -> Option<[u8; 32]> {
    let bytes = decode_hex(hex.trim()).ok()?;
    if bytes.len() != 32 {
        return None;
    }
    let mut key = [0u8; 32];
    key.copy_from_slice(&bytes);
    Some(key)
}

pub fn decode_hex(hex: &str) -> Result<Vec<u8>, UpdateError> {
    let bytes = hex.trim().as_bytes();
    if !bytes.len().is_multiple_of(2) {
        return Err(UpdateError::InvalidSignature);
    }
    let mut out = Vec::with_capacity(bytes.len() / 2);
    for pair in bytes.as_chunks::<2>().0 {
        let hi = hex_nibble(pair[0]).ok_or(UpdateError::InvalidSignature)?;
        let lo = hex_nibble(pair[1]).ok_or(UpdateError::InvalidSignature)?;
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

pub fn decode_base64(input: &str) -> Result<Vec<u8>, UpdateError> {
    let mut out = Vec::with_capacity((input.len() * 3) / 4);
    let mut buf: u32 = 0;
    let mut bits: u8 = 0;
    for b in input.bytes() {
        if b.is_ascii_whitespace() || b == b'=' {
            continue;
        }
        let val = match b {
            b'A'..=b'Z' => b - b'A',
            b'a'..=b'z' => b - b'a' + 26,
            b'0'..=b'9' => b - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            _ => return Err(UpdateError::InvalidSignature),
        };
        buf = (buf << 6) | u32::from(val);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push(((buf >> bits) & 0xff) as u8);
        }
    }
    Ok(out)
}

pub fn parse_update_manifest(config_json: &str) -> Option<SignedUpdateManifest> {
    let slice = if let Some(key_pos) = config_json.find("\"update\"") {
        let after_key = &config_json[key_pos + "\"update\"".len()..];
        let colon_pos = after_key.find(':')?;
        let after_colon = after_key[colon_pos + 1..].trim_start();
        if !after_colon.starts_with('{') {
            return None;
        }
        let mut depth = 0usize;
        let mut in_string = false;
        let mut escaped = false;
        let mut end_idx = None;
        for (idx, ch) in after_colon.char_indices() {
            if in_string {
                if escaped {
                    escaped = false;
                } else if ch == '\\' {
                    escaped = true;
                } else if ch == '"' {
                    in_string = false;
                }
                continue;
            }
            match ch {
                '"' => in_string = true,
                '{' => depth += 1,
                '}' => {
                    depth = depth.saturating_sub(1);
                    if depth == 0 {
                        end_idx = Some(idx + 1);
                        break;
                    }
                }
                _ => {}
            }
        }
        &after_colon[..end_idx?]
    } else {
        config_json
    };

    let version = extract_json_string(slice, "version")?;
    let sha256_hex = extract_json_string(slice, "sha256_hex")?;
    let signature_hex = extract_json_string(slice, "signature_hex")?;
    if version.is_empty() || sha256_hex.is_empty() || signature_hex.is_empty() {
        return None;
    }

    let artifact_base64 = extract_json_string(slice, "artifact_base64")
        .filter(|s| !s.is_empty())
        .map(str::to_owned);
    let staged_path = extract_json_string(slice, "staged_path")
        .filter(|s| !s.is_empty())
        .map(PathBuf::from);

    Some(SignedUpdateManifest {
        version: version.to_owned(),
        sha256_hex: sha256_hex.to_owned(),
        signature_hex: signature_hex.to_owned(),
        artifact_base64,
        staged_path,
    })
}

fn extract_json_string<'a>(json: &'a str, key: &str) -> Option<&'a str> {
    let needle = format!("\"{key}\"");
    let key_pos = json.find(&needle)?;
    let after_key = &json[key_pos + needle.len()..];
    let colon_pos = after_key.find(':')?;
    let after_colon = after_key[colon_pos + 1..].trim_start();
    let rest = after_colon.strip_prefix('"')?;
    let end = rest.find('"')?;
    Some(&rest[..end])
}

pub fn verify_update_signature(
    public_key_bytes: &[u8; 32],
    artifact_bytes: &[u8],
    signature_bytes: &[u8],
) -> Result<(), UpdateError> {
    let key = UnparsedPublicKey::new(&ED25519, public_key_bytes);
    key.verify(artifact_bytes, signature_bytes)
        .map_err(|_| UpdateError::InvalidSignature)
}

pub fn staged_new_path(exe_path: &Path) -> PathBuf {
    append_suffix(exe_path, ".new")
}

pub fn backup_binary_path(exe_path: &Path) -> PathBuf {
    #[cfg(windows)]
    {
        append_suffix(exe_path, ".old")
    }
    #[cfg(not(windows))]
    {
        append_suffix(exe_path, ".bak")
    }
}

fn append_suffix(path: &Path, suffix: &str) -> PathBuf {
    let mut os = path.as_os_str().to_os_string();
    os.push(suffix);
    PathBuf::from(os)
}

pub fn apply_staged_update(
    exe_path: &Path,
    new_bytes: &[u8],
    signature_bytes: &[u8],
    public_key_bytes: &[u8; 32],
    health_check_args: &[&str],
) -> Result<UpdateOutcome, UpdateError> {
    apply_staged_update_with_check(
        exe_path,
        new_bytes,
        signature_bytes,
        public_key_bytes,
        |candidate| {
            let status = Command::new(candidate).args(health_check_args).status()?;
            Ok(status.success())
        },
    )
}

pub fn apply_staged_update_with_check<F>(
    exe_path: &Path,
    new_bytes: &[u8],
    signature_bytes: &[u8],
    public_key_bytes: &[u8; 32],
    health_check: F,
) -> Result<UpdateOutcome, UpdateError>
where
    F: FnOnce(&Path) -> std::io::Result<bool>,
{
    verify_update_signature(public_key_bytes, new_bytes, signature_bytes)?;

    let new_path = staged_new_path(exe_path);
    let backup_path = backup_binary_path(exe_path);

    if new_path.exists() {
        let _ = fs::remove_file(&new_path);
    }
    fs::write(&new_path, new_bytes)?;

    if backup_path.exists() {
        let _ = fs::remove_file(&backup_path);
    }
    if let Err(err) = fs::rename(exe_path, &backup_path) {
        let _ = fs::remove_file(&new_path);
        return Err(UpdateError::Io(err));
    }

    if let Err(err) = fs::rename(&new_path, exe_path) {
        let _ = fs::rename(&backup_path, exe_path);
        let _ = fs::remove_file(&new_path);
        return Err(UpdateError::Io(err));
    }

    match health_check(exe_path) {
        Ok(true) => Ok(UpdateOutcome { backup_path }),
        Ok(false) => {
            rollback_binary(exe_path, &backup_path);
            Err(UpdateError::HealthCheckFailedRolledBack(
                "health check exited non-zero".to_owned(),
            ))
        }
        Err(err) => {
            rollback_binary(exe_path, &backup_path);
            Err(UpdateError::HealthCheckFailedRolledBack(err.to_string()))
        }
    }
}

fn rollback_binary(exe_path: &Path, backup_path: &Path) {
    let failed_path = append_suffix(exe_path, ".failed");
    if failed_path.exists() {
        let _ = fs::remove_file(&failed_path);
    }
    let _ = fs::rename(exe_path, &failed_path);
    let _ = fs::rename(backup_path, exe_path);
    let _ = fs::remove_file(&failed_path);
}

pub fn rollback_if_backup_exists(exe_path: &Path) -> std::io::Result<bool> {
    let backup_path = backup_binary_path(exe_path);
    if !backup_path.exists() {
        return Ok(false);
    }
    let failed_path = append_suffix(exe_path, ".failed");
    if failed_path.exists() {
        let _ = fs::remove_file(&failed_path);
    }
    if exe_path.exists() {
        fs::rename(exe_path, &failed_path)?;
    }
    if let Err(err) = fs::rename(&backup_path, exe_path) {
        if failed_path.exists() {
            let _ = fs::rename(&failed_path, exe_path);
        }
        return Err(err);
    }
    if failed_path.exists() {
        let _ = fs::remove_file(&failed_path);
    }
    Ok(true)
}

pub fn cleanup_old_binary(exe_path: &Path) -> std::io::Result<()> {
    let backup_path = backup_binary_path(exe_path);
    if backup_path.exists() {
        fs::remove_file(backup_path)?;
    }
    let new_path = staged_new_path(exe_path);
    if new_path.exists() {
        fs::remove_file(new_path)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use ring::rand::SystemRandom;
    use ring::signature::{Ed25519KeyPair, KeyPair};
    use std::time::{SystemTime, UNIX_EPOCH};

    fn test_keypair() -> (Ed25519KeyPair, [u8; 32]) {
        let rng = SystemRandom::new();
        let pkcs8 = Ed25519KeyPair::generate_pkcs8(&rng).expect("generate ed25519 keypair");
        let kp = Ed25519KeyPair::from_pkcs8(pkcs8.as_ref()).expect("parse pkcs8");
        let mut pub_bytes = [0u8; 32];
        pub_bytes.copy_from_slice(kp.public_key().as_ref());
        (kp, pub_bytes)
    }

    fn temp_exe(name: &str) -> (PathBuf, PathBuf) {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock")
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("hb-updater-{name}-{nanos}"));
        fs::create_dir_all(&dir).expect("create temp dir");
        let exe = dir.join("agent-core.bin");
        (dir, exe)
    }

    #[test]
    fn verifies_valid_signature_and_rejects_tampered_bytes() {
        let (kp, pubkey) = test_keypair();
        let artifact = b"zenvora-agent-v0.3.0";
        let sig = kp.sign(artifact);

        verify_update_signature(&pubkey, artifact, sig.as_ref())
            .expect("valid signature must pass");

        let mut tampered = artifact.to_vec();
        tampered[0] ^= 0xff;
        let err = verify_update_signature(&pubkey, &tampered, sig.as_ref())
            .expect_err("tampered bytes must fail");
        assert!(matches!(err, UpdateError::InvalidSignature));

        let bad_sig = [0u8; 64];
        let err2 = verify_update_signature(&pubkey, artifact, &bad_sig)
            .expect_err("invalid signature must fail");
        assert!(matches!(err2, UpdateError::InvalidSignature));
    }

    #[test]
    fn swaps_and_rolls_back_when_health_check_fails() {
        let (kp, pubkey) = test_keypair();
        let (dir, exe_path) = temp_exe("rollback");
        let original = b"original-binary-v1";
        let updated = b"new-binary-v2";
        fs::write(&exe_path, original).expect("write original");

        let sig = kp.sign(updated);
        let err = apply_staged_update_with_check(
            &exe_path,
            updated,
            sig.as_ref(),
            &pubkey,
            |candidate| {
                let bytes = fs::read(candidate)?;
                assert_eq!(bytes, updated);
                Ok(false)
            },
        )
        .expect_err("failed health check must roll back");

        assert!(matches!(err, UpdateError::HealthCheckFailedRolledBack(_)));
        assert_eq!(fs::read(&exe_path).expect("read restored"), original);
        assert!(!backup_binary_path(&exe_path).exists());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn applies_update_and_cleans_up_backup_on_boot() {
        let (kp, pubkey) = test_keypair();
        let (dir, exe_path) = temp_exe("success");
        fs::write(&exe_path, b"original-binary-v1").expect("write original");

        let updated = b"new-binary-v2";
        let sig = kp.sign(updated);
        let outcome =
            apply_staged_update_with_check(&exe_path, updated, sig.as_ref(), &pubkey, |_| Ok(true))
                .expect("healthy update must succeed");

        assert_eq!(fs::read(&exe_path).expect("read updated"), updated);
        assert!(outcome.backup_path.exists());

        cleanup_old_binary(&exe_path).expect("cleanup old binary");
        assert!(!outcome.backup_path.exists());

        let _ = fs::remove_dir_all(&dir);
    }

    fn encode_hex(bytes: &[u8]) -> String {
        let mut s = String::with_capacity(bytes.len() * 2);
        for b in bytes {
            use std::fmt::Write;
            let _ = write!(&mut s, "{b:02x}");
        }
        s
    }

    #[test]
    fn parses_signed_update_manifest_from_pull_config_and_rejects_missing() {
        assert_eq!(parse_update_manifest(r#"{"checks":[]}"#), None);
        assert_eq!(parse_update_manifest(r#"{"update":null}"#), None);

        let (kp, pubkey) = test_keypair();
        let artifact = b"zenvora-agent-v0.4.0";
        let sig = kp.sign(artifact);
        let sig_hex = encode_hex(sig.as_ref());
        let pub_hex = encode_hex(&pubkey);

        let pull_json = format!(
            r#"{{"checks":[],"update":{{"version":"0.4.0","sha256_hex":"deadbeef","signature_hex":"{sig_hex}","staged_path":"/tmp/zenvora-agent.new"}}}}"#
        );
        let parsed = parse_update_manifest(&pull_json).expect("manifest should parse");
        assert_eq!(parsed.version, "0.4.0");
        assert_eq!(parsed.sha256_hex, "deadbeef");
        assert_eq!(parsed.signature_hex, sig_hex);
        assert_eq!(
            parsed.staged_path,
            Some(PathBuf::from("/tmp/zenvora-agent.new"))
        );

        let parsed_pub = parse_ed25519_public_key_hex(&pub_hex).expect("parse pubkey hex");
        let decoded_sig = decode_hex(&parsed.signature_hex).expect("decode sig hex");
        verify_update_signature(&parsed_pub, artifact, &decoded_sig)
            .expect("verified manifest signature");
    }

    #[test]
    fn rejects_invalid_ed25519_manifest_signature() {
        let (_, pubkey) = test_keypair();
        let manifest_json =
            r#"{"update":{"version":"0.4.0","sha256_hex":"abcd","signature_hex":"0011"}}"#;
        let parsed = parse_update_manifest(manifest_json).expect("manifest parses");
        let sig = decode_hex(&parsed.signature_hex).expect("hex");
        let err = verify_update_signature(&pubkey, b"artifact", &sig)
            .expect_err("short/invalid signature must fail");
        assert!(matches!(err, UpdateError::InvalidSignature));
    }

    #[test]
    fn rollback_if_backup_exists_is_idempotent() {
        let (dir, exe_path) = temp_exe("idempotent-rollback");
        let backup_path = backup_binary_path(&exe_path);

        assert!(!rollback_if_backup_exists(&exe_path).expect("no backup"));

        fs::write(&exe_path, b"broken-v2").expect("write broken");
        fs::write(&backup_path, b"good-v1").expect("write backup");

        assert!(rollback_if_backup_exists(&exe_path).expect("first rollback"));
        assert_eq!(fs::read(&exe_path).expect("read restored"), b"good-v1");
        assert!(!backup_path.exists());

        // Second call is a clean no-op.
        assert!(!rollback_if_backup_exists(&exe_path).expect("second rollback"));
        assert_eq!(fs::read(&exe_path).expect("still good-v1"), b"good-v1");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn startup_health_window_defers_cleanup_and_rolls_back_on_failure() {
        let (dir, exe_path) = temp_exe("health-window-ok");
        let backup_path = backup_binary_path(&exe_path);
        fs::write(&exe_path, b"new-v2").expect("write new");
        fs::write(&backup_path, b"old-v1").expect("write backup");

        let mut window = StartupHealthWindow::from_exe(&exe_path).with_required_ticks(3);
        assert!(window.pending_backup);
        assert!(!window.record_tick(true, &exe_path).expect("tick 1"));
        assert!(backup_path.exists());
        assert!(!window.record_tick(true, &exe_path).expect("tick 2"));
        assert!(backup_path.exists());
        assert!(window
            .record_tick(true, &exe_path)
            .expect("tick 3 cleans up"));
        assert!(!backup_path.exists());
        assert!(!window.pending_backup);

        // Now test early unhealthy tick rolling back to backup.
        fs::write(&exe_path, b"bad-v3").expect("write bad");
        fs::write(&backup_path, b"good-v2").expect("write backup");
        let mut fail_window = StartupHealthWindow::from_exe(&exe_path).with_required_ticks(3);
        assert!(fail_window.record_tick(true, &exe_path).is_ok());
        let err = fail_window
            .record_tick(false, &exe_path)
            .expect_err("unhealthy tick must roll back");
        assert!(matches!(err, UpdateError::HealthCheckFailedRolledBack(_)));
        assert_eq!(fs::read(&exe_path).expect("restored"), b"good-v2");
        assert!(!backup_path.exists());

        let _ = fs::remove_dir_all(&dir);
    }
}
