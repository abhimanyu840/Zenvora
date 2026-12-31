"""Strict PII and secret masking before RAG embedding or LLM prompt assembly."""

from __future__ import annotations

import ipaddress
import re
from dataclasses import dataclass, field

_PRIVATE_KEY_RE = re.compile(
    r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----"
)
_BEARER_RE = re.compile(r"(?i)\bBearer\s+[A-Za-z0-9\-._~+/]+=*")
_API_TOKEN_RE = re.compile(
    r"\b(?:hb_[A-Za-z0-9_\-]{6,}|dt0c01\.[A-Za-z0-9_\-.]+"
    r"|zv_[A-Za-z0-9_\-]{24,}|hvs\.[A-Za-z0-9_\-]{20,})\b"
)
_SECRET_KV_RE = re.compile(
    r'(?i)\b(password|passwd|secret|api[_-]?key|apikey|token|access_key|auth_token)\b'
    r'(\s*[:=]\s*)(?:"[^"]*"|\'[^\']*\'|\S+)'
)
_EMAIL_RE = re.compile(r"\b[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}\b")
_IPV6_CANDIDATE_RE = re.compile(r"(?<![:\w])(?:[0-9a-fA-F]{0,4}:){2,7}[0-9a-fA-F]{0,4}(?![:\w])")
_IPV4_RE = re.compile(
    r"\b(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}"
    r"(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\b"
)


@dataclass(frozen=True)
class PiiMaskResult:
    """Result of masking PII and secrets from text."""

    masked_text: str
    redaction_counts: dict[str, int] = field(default_factory=dict)

    @property
    def total_redactions(self) -> int:
        return sum(self.redaction_counts.values())


def mask_pii(text: str) -> PiiMaskResult:
    """Redact private keys, tokens, secret KVs, emails, and IPv4/IPv6 addresses."""
    if not text:
        return PiiMaskResult(masked_text="", redaction_counts={})

    counts: dict[str, int] = {}
    current = text

    patterns: list[tuple[str, re.Pattern[str], str]] = [
        ("private_key", _PRIVATE_KEY_RE, "[REDACTED_PRIVATE_KEY]"),
        ("bearer_token", _BEARER_RE, "Bearer [REDACTED_TOKEN]"),
        ("api_token", _API_TOKEN_RE, "[REDACTED_TOKEN]"),
        ("secret_kv", _SECRET_KV_RE, r"\1\2[REDACTED_SECRET]"),
        ("email", _EMAIL_RE, "[REDACTED_EMAIL]"),
        ("ipv4", _IPV4_RE, "[REDACTED_IP]"),
    ]

    for kind, pattern, replacement in patterns:
        current, n = pattern.subn(replacement, current)
        if n > 0:
            counts[kind] = counts.get(kind, 0) + n

    ipv6_hits = 0

    def _replace_ipv6(match: re.Match[str]) -> str:
        nonlocal ipv6_hits
        token = match.group(0)
        try:
            ipaddress.IPv6Address(token)
        except ValueError:
            return token
        ipv6_hits += 1
        return "[REDACTED_IP]"

    current = _IPV6_CANDIDATE_RE.sub(_replace_ipv6, current)
    if ipv6_hits > 0:
        counts["ipv6"] = ipv6_hits

    return PiiMaskResult(masked_text=current, redaction_counts=counts)
