"""Unit tests for api.app.services.agent_enrollment (Phase 59-01)."""

from __future__ import annotations

import hashlib
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import UUID

import pytest
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec, rsa
from cryptography.x509.oid import ExtendedKeyUsageOID, NameOID

from app.services.agent_enrollment import (
    MAX_CSR_PEM_BYTES,
    EnrollmentConfigError,
    EnrollmentValidationError,
    compute_ca_pin_sha256,
    load_enrollment_ca,
    sign_agent_csr,
    validate_host_id,
)


def _make_ca(
    tmp_path: Path, *, is_ca: bool = True
) -> tuple[Path, Path, x509.Certificate, ec.EllipticCurvePrivateKey]:
    key = ec.generate_private_key(ec.SECP256R1())
    now = datetime.now(UTC)
    subject = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "Zenvora Test Enroll CA")])
    cert = (
        x509.CertificateBuilder()
        .subject_name(subject)
        .issuer_name(subject)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - timedelta(minutes=5))
        .not_valid_after(now + timedelta(days=365))
        .add_extension(
            x509.BasicConstraints(ca=is_ca, path_length=0 if is_ca else None), critical=True
        )
        .sign(key, hashes.SHA256())
    )
    cert_path = tmp_path / "enroll-ca.crt"
    key_path = tmp_path / "enroll-ca.key"
    cert_path.write_bytes(cert.public_bytes(serialization.Encoding.PEM))
    key_path.write_bytes(
        key.private_bytes(
            serialization.Encoding.PEM,
            serialization.PrivateFormat.TraditionalOpenSSL,
            serialization.NoEncryption(),
        )
    )
    return cert_path, key_path, cert, key


def _make_ec_csr(*, smuggle_ca_and_san: bool = False) -> str:
    key = ec.generate_private_key(ec.SECP256R1())
    builder = x509.CertificateSigningRequestBuilder().subject_name(
        x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "agent-host-1")])
    )
    if smuggle_ca_and_san:
        builder = builder.add_extension(
            x509.BasicConstraints(ca=True, path_length=None), critical=True
        )
        builder = builder.add_extension(
            x509.SubjectAlternativeName(
                [
                    x509.DNSName("evil.example.com"),
                    x509.UniformResourceIdentifier("spiffe://zenvora/tenant/evil/host/admin"),
                ]
            ),
            critical=False,
        )
    csr = builder.sign(key, hashes.SHA256())
    return csr.public_bytes(serialization.Encoding.PEM).decode("utf-8")


def test_sign_agent_csr_happy_path_and_ignores_smuggled_extensions(tmp_path: Path) -> None:
    cert_path, key_path, _, _ = _make_ca(tmp_path)
    ca_cert, ca_key, ca_pem = load_enrollment_ca(str(cert_path), str(key_path))

    tenant_id = UUID("11111111-1111-1111-1111-111111111111")
    csr_pem = _make_ec_csr(smuggle_ca_and_san=True)
    signed = sign_agent_csr(
        csr_pem=csr_pem,
        tenant_id=tenant_id,
        host_id="web-01.prod",
        ca_cert=ca_cert,
        ca_key=ca_key,
        ca_cert_pem=ca_pem,
        leaf_days=90,
    )

    leaf = x509.load_pem_x509_certificate(signed.client_cert_pem.encode("utf-8"))
    bc = leaf.extensions.get_extension_for_class(x509.BasicConstraints).value
    assert bc.ca is False

    eku = leaf.extensions.get_extension_for_class(x509.ExtendedKeyUsage).value
    assert list(eku) == [ExtendedKeyUsageOID.CLIENT_AUTH]

    san = leaf.extensions.get_extension_for_class(x509.SubjectAlternativeName).value
    assert list(san.get_values_for_type(x509.DNSName)) == []
    assert list(san.get_values_for_type(x509.UniformResourceIdentifier)) == [
        f"spiffe://zenvora/tenant/{tenant_id}/host/web-01.prod"
    ]
    assert signed.chain_pem == signed.client_cert_pem + ca_pem
    assert len(signed.fingerprint_sha256) == 64
    assert signed.serial_hex


def test_rejects_rsa_csr_and_oversized_csr(tmp_path: Path) -> None:
    cert_path, key_path, _, _ = _make_ca(tmp_path)
    ca_cert, ca_key, ca_pem = load_enrollment_ca(str(cert_path), str(key_path))

    rsa_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    rsa_csr = (
        x509.CertificateSigningRequestBuilder()
        .subject_name(x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "agent-rsa")]))
        .sign(rsa_key, hashes.SHA256())
        .public_bytes(serialization.Encoding.PEM)
        .decode("utf-8")
    )
    with pytest.raises(EnrollmentValidationError, match="ECDSA P-256"):
        sign_agent_csr(
            csr_pem=rsa_csr,
            tenant_id="11111111-1111-1111-1111-111111111111",
            host_id="host-rsa",
            ca_cert=ca_cert,
            ca_key=ca_key,
            ca_cert_pem=ca_pem,
        )

    with pytest.raises(EnrollmentValidationError, match="maximum size"):
        sign_agent_csr(
            csr_pem="A" * (MAX_CSR_PEM_BYTES + 1),
            tenant_id="11111111-1111-1111-1111-111111111111",
            host_id="host-big",
            ca_cert=ca_cert,
            ca_key=ca_key,
            ca_cert_pem=ca_pem,
        )


@pytest.mark.parametrize("bad_host", ["", "../evil", "a/b", "bad host", "-leading", "x" * 129])
def test_validate_host_id_rejects_invalid(bad_host: str) -> None:
    with pytest.raises(EnrollmentValidationError):
        validate_host_id(bad_host)


def test_load_enrollment_ca_checks_ca_flag_and_key_match(tmp_path: Path) -> None:
    leaf_cert, leaf_key, _, _ = _make_ca(tmp_path / "nonca" if False else tmp_path, is_ca=False)
    with pytest.raises(EnrollmentConfigError, match="not a CA"):
        load_enrollment_ca(str(leaf_cert), str(leaf_key))

    cert_path, _, _, _ = _make_ca(tmp_path)
    other_key = ec.generate_private_key(ec.SECP256R1())
    other_key_path = tmp_path / "other.key"
    other_key_path.write_bytes(
        other_key.private_bytes(
            serialization.Encoding.PEM,
            serialization.PrivateFormat.TraditionalOpenSSL,
            serialization.NoEncryption(),
        )
    )
    with pytest.raises(EnrollmentConfigError, match="do not match"):
        load_enrollment_ca(str(cert_path), str(other_key_path))


def test_compute_ca_pin_matches_der_sha256(tmp_path: Path) -> None:
    cert_path, _, cert, _ = _make_ca(tmp_path)
    expected = hashlib.sha256(cert.public_bytes(serialization.Encoding.DER)).hexdigest()
    assert compute_ca_pin_sha256(cert) == expected
    assert compute_ca_pin_sha256(str(cert_path)) == expected
