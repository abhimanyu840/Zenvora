"""[HUMAN REVIEW] ECDSA P-256 sub-CA CSR signing and CA pin helpers for agent enrollment.

Security human review required before production merge (AGENTS.md): handles
enrollment sub-CA private key loading, CSR verification, and SPIFFE SAN minting.
"""

from __future__ import annotations

import hashlib
import re
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import UUID

from cryptography import x509
from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.x509.oid import ExtendedKeyUsageOID, NameOID

MAX_CSR_PEM_BYTES = 16_384
DEFAULT_LEAF_DAYS = 90
_HOST_ID_RE = re.compile(r"^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$")


class EnrollmentConfigError(RuntimeError):
    """Raised when enrollment sub-CA cert/key configuration is missing or invalid."""


class EnrollmentValidationError(ValueError):
    """Raised when an incoming host_id or CSR fails security validation."""


@dataclass(frozen=True)
class SignedAgentCert:
    client_cert_pem: str
    chain_pem: str
    ca_cert_pem: str
    serial_hex: str
    fingerprint_sha256: str
    not_after_iso: str


def validate_host_id(raw: str) -> str:
    """Validate host_id so it is safe inside a SPIFFE URI path segment."""
    cleaned = raw.strip()
    if not _HOST_ID_RE.match(cleaned):
        raise EnrollmentValidationError(
            "host_id must match ^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$"
        )
    return cleaned


def load_ca_cert(cert_path: str) -> tuple[x509.Certificate, str]:
    """Load and validate a PEM CA certificate (without requiring its private key)."""
    if not cert_path:
        raise EnrollmentConfigError("Enrollment CA certificate path is not configured")
    path = Path(cert_path)
    if not path.is_file():
        raise EnrollmentConfigError(f"Enrollment CA certificate not found: {cert_path}")
    try:
        pem_bytes = path.read_bytes()
        cert = x509.load_pem_x509_certificate(pem_bytes)
    except Exception as exc:
        raise EnrollmentConfigError(f"Failed to load enrollment CA certificate: {exc}") from exc

    try:
        bc = cert.extensions.get_extension_for_class(x509.BasicConstraints).value
        is_ca = bool(bc.ca)
    except x509.ExtensionNotFound:
        is_ca = False
    if not is_ca:
        raise EnrollmentConfigError("Configured enrollment certificate is not a CA (CA:FALSE)")

    now = datetime.now(UTC)
    if not (cert.not_valid_before_utc <= now < cert.not_valid_after_utc):
        raise EnrollmentConfigError(
            "Configured enrollment CA certificate is outside its validity window"
        )

    return cert, pem_bytes.decode("utf-8")


def load_enrollment_ca(
    cert_path: str, key_path: str
) -> tuple[x509.Certificate, ec.EllipticCurvePrivateKey, str]:
    """Load and validate the ECDSA P-256 enrollment sub-CA certificate and private key."""
    cert, cert_pem = load_ca_cert(cert_path)
    if not key_path:
        raise EnrollmentConfigError("Enrollment CA private key path is not configured")
    kpath = Path(key_path)
    if not kpath.is_file():
        raise EnrollmentConfigError(f"Enrollment CA private key not found: {key_path}")
    try:
        key_bytes = kpath.read_bytes()
        key = serialization.load_pem_private_key(key_bytes, password=None)
    except Exception as exc:
        raise EnrollmentConfigError(f"Failed to load enrollment CA private key: {exc}") from exc

    if not isinstance(key, ec.EllipticCurvePrivateKey):
        raise EnrollmentConfigError("Enrollment CA private key must be ECDSA")
    if not isinstance(cert.public_key(), ec.EllipticCurvePublicKey):
        raise EnrollmentConfigError("Enrollment CA certificate public key must be ECDSA")

    cert_pub_der = cert.public_key().public_bytes(
        serialization.Encoding.DER,
        serialization.PublicFormat.SubjectPublicKeyInfo,
    )
    key_pub_der = key.public_key().public_bytes(
        serialization.Encoding.DER,
        serialization.PublicFormat.SubjectPublicKeyInfo,
    )
    if cert_pub_der != key_pub_der:
        raise EnrollmentConfigError("Enrollment CA certificate and private key do not match")

    return cert, key, cert_pem


def compute_ca_pin_sha256(cert_or_path: x509.Certificate | str) -> str:
    """Return lowercase hex SHA-256 fingerprint of a DER-encoded CA certificate."""
    if isinstance(cert_or_path, str):
        cert, _ = load_ca_cert(cert_or_path)
    else:
        cert = cert_or_path
    der = cert.public_bytes(serialization.Encoding.DER)
    return hashlib.sha256(der).hexdigest()


def parse_and_verify_csr(csr_pem: str) -> x509.CertificateSigningRequest:
    """Parse PEM CSR, enforce size limit, ECDSA P-256 key, and valid signature."""
    raw = csr_pem.encode("utf-8")
    if len(raw) > MAX_CSR_PEM_BYTES:
        raise EnrollmentValidationError(f"CSR exceeds maximum size ({MAX_CSR_PEM_BYTES} bytes)")
    try:
        csr = x509.load_pem_x509_csr(raw)
    except Exception as exc:
        raise EnrollmentValidationError(f"Invalid PEM CSR: {exc}") from exc

    pub = csr.public_key()
    if not isinstance(pub, ec.EllipticCurvePublicKey) or not isinstance(pub.curve, ec.SECP256R1):
        raise EnrollmentValidationError("CSR public key must be ECDSA P-256 (prime256v1)")

    try:
        if not csr.is_signature_valid:
            raise EnrollmentValidationError("CSR signature verification failed")
    except InvalidSignature as exc:
        raise EnrollmentValidationError("CSR signature verification failed") from exc

    return csr


def sign_agent_csr(
    *,
    csr_pem: str,
    tenant_id: UUID | str,
    host_id: str,
    ca_cert: x509.Certificate,
    ca_key: ec.EllipticCurvePrivateKey,
    ca_cert_pem: str | None = None,
    leaf_days: int = DEFAULT_LEAF_DAYS,
) -> SignedAgentCert:
    """Sign a host-generated ECDSA P-256 CSR into a SPIFFE ClientAuth leaf cert.

    All client-supplied CSR extensions are ignored; the server sets CA:FALSE,
    DigitalSignature, CLIENT_AUTH, and the authoritative SPIFFE URI SAN.
    """
    clean_host_id = validate_host_id(host_id)
    csr = parse_and_verify_csr(csr_pem)

    days = max(1, min(365, int(leaf_days)))
    now = datetime.now(UTC)
    not_before = now - timedelta(minutes=5)
    not_after = min(now + timedelta(days=days), ca_cert.not_valid_after_utc)
    if not_after <= now:
        raise EnrollmentConfigError(
            "Enrollment CA expires too soon to issue a valid leaf certificate"
        )

    spiffe_uri = f"spiffe://zenvora/tenant/{tenant_id}/host/{clean_host_id}"
    subject = x509.Name(
        [
            x509.NameAttribute(NameOID.ORGANIZATION_NAME, "Zenvora"),
            x509.NameAttribute(NameOID.COMMON_NAME, f"agent-{clean_host_id}"),
        ]
    )

    builder = (
        x509.CertificateBuilder()
        .subject_name(subject)
        .issuer_name(ca_cert.subject)
        .public_key(csr.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(not_before)
        .not_valid_after(not_after)
        .add_extension(x509.BasicConstraints(ca=False, path_length=None), critical=True)
        .add_extension(
            x509.KeyUsage(
                digital_signature=True,
                content_commitment=False,
                key_encipherment=False,
                data_encipherment=False,
                key_agreement=False,
                key_cert_sign=False,
                crl_sign=False,
                encipher_only=False,
                decipher_only=False,
            ),
            critical=True,
        )
        .add_extension(
            x509.ExtendedKeyUsage([ExtendedKeyUsageOID.CLIENT_AUTH]),
            critical=False,
        )
        .add_extension(
            x509.SubjectAlternativeName([x509.UniformResourceIdentifier(spiffe_uri)]),
            critical=False,
        )
        .add_extension(
            x509.SubjectKeyIdentifier.from_public_key(csr.public_key()),
            critical=False,
        )
        .add_extension(
            x509.AuthorityKeyIdentifier.from_issuer_public_key(ca_cert.public_key()),
            critical=False,
        )
    )

    leaf = builder.sign(private_key=ca_key, algorithm=hashes.SHA256())
    leaf_pem = leaf.public_bytes(serialization.Encoding.PEM).decode("utf-8")
    resolved_ca_pem = ca_cert_pem or ca_cert.public_bytes(serialization.Encoding.PEM).decode(
        "utf-8"
    )
    chain_pem = leaf_pem + resolved_ca_pem
    serial_hex = format(leaf.serial_number, "x")
    fingerprint_sha256 = hashlib.sha256(leaf.public_bytes(serialization.Encoding.DER)).hexdigest()

    return SignedAgentCert(
        client_cert_pem=leaf_pem,
        chain_pem=chain_pem,
        ca_cert_pem=resolved_ca_pem,
        serial_hex=serial_hex,
        fingerprint_sha256=fingerprint_sha256,
        not_after_iso=not_after.isoformat(),
    )
