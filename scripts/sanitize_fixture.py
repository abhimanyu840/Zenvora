"""Deterministic JSON sanitizer and hygiene checker for vendor API fixtures."""

from __future__ import annotations

import argparse
import ipaddress
import json
import re
import sys
from pathlib import Path
from typing import Any

SENSITIVE_KEYS: frozenset[str] = frozenset(
    {
        "token",
        "api_token",
        "authtoken",
        "password",
        "secret",
        "authorization",
        "cookie",
        "set-cookie",
        "session_id",
        "serial",
        "serial_number",
    }
)

HOST_FIELDS: frozenset[str] = frozenset(
    {
        "hostname",
        "host_name",
        "fqdn",
        "host",
        "dns_name",
        "mgmt_host",
    }
)

_DOC_V4_NETS = (
    ipaddress.ip_network("192.0.2.0/24"),
    ipaddress.ip_network("198.51.100.0/24"),
    ipaddress.ip_network("203.0.113.0/24"),
)
_DOC_V6_NET = ipaddress.ip_network("2001:db8::/32")
_IPV4_RE = re.compile(r"\b(?:\d{1,3}\.){3}\d{1,3}\b")


def is_documentation_ip(raw: str) -> bool:
    """Return True if raw parses as an RFC5737/RFC3849 documentation IP."""
    try:
        addr = ipaddress.ip_address(raw.strip())
    except ValueError:
        return False
    if isinstance(addr, ipaddress.IPv4Address):
        return any(addr in net for net in _DOC_V4_NETS)
    return addr in _DOC_V6_NET


class _SanitizerState:
    def __init__(self) -> None:
        self.v4_map: dict[str, str] = {}
        self.v6_map: dict[str, str] = {}
        self.host_map: dict[str, str] = {}

    def map_ip(self, raw: str) -> str:
        text = raw.strip()
        addr = ipaddress.ip_address(text)
        if is_documentation_ip(text):
            return text
        if isinstance(addr, ipaddress.IPv4Address):
            if text not in self.v4_map:
                idx = (len(self.v4_map) % 250) + 1
                self.v4_map[text] = f"198.51.100.{idx}"
            return self.v4_map[text]
        if text not in self.v6_map:
            idx = len(self.v6_map) + 1
            self.v6_map[text] = f"2001:db8::{idx:x}"
        return self.v6_map[text]

    def map_host(self, raw: str) -> str:
        text = raw.strip()
        if not text or text.endswith(".example.invalid"):
            return text
        if text not in self.host_map:
            idx = len(self.host_map) + 1
            self.host_map[text] = f"sanitized-host-{idx}.example.invalid"
        return self.host_map[text]


def _sanitize_string(value: str, key: str | None, state: _SanitizerState) -> str:
    stripped = value.strip()
    try:
        ipaddress.ip_address(stripped)
        return state.map_ip(stripped)
    except ValueError:
        pass

    if key is not None and key.lower() in HOST_FIELDS and "." in stripped and " " not in stripped:
        return state.map_host(stripped)

    def _replace_v4(match: re.Match[str]) -> str:
        candidate = match.group(0)
        try:
            ipaddress.IPv4Address(candidate)
        except ValueError:
            return candidate
        return state.map_ip(candidate)

    return _IPV4_RE.sub(_replace_v4, value)


def sanitize_value(obj: Any, _key: str | None = None, _state: _SanitizerState | None = None) -> Any:
    """Recursively redact secrets, IPs, and FQDNs in a JSON-compatible value."""
    state = _state if _state is not None else _SanitizerState()

    if isinstance(obj, dict):
        out: dict[str, Any] = {}
        for k, v in obj.items():
            k_str = str(k)
            if k_str.lower() in SENSITIVE_KEYS:
                out[k_str] = "REDACTED"
            else:
                out[k_str] = sanitize_value(v, _key=k_str, _state=state)
        return out

    if isinstance(obj, list):
        return [sanitize_value(item, _key=_key, _state=state) for item in obj]

    if isinstance(obj, str):
        return _sanitize_string(obj, _key, state)

    return obj


def find_hygiene_violations(obj: Any, path: str = "$") -> list[str]:
    """Return a list of unsanitized secret, IP, or host violations."""
    violations: list[str] = []

    if isinstance(obj, dict):
        for k, v in obj.items():
            k_str = str(k)
            child_path = f"{path}.{k_str}"
            if k_str.lower() in SENSITIVE_KEYS:
                if v not in ("REDACTED", "", None):
                    violations.append(f"{child_path}: sensitive key {k_str!r} is not REDACTED")
                continue
            violations.extend(find_hygiene_violations(v, child_path))
        return violations

    if isinstance(obj, list):
        for idx, item in enumerate(obj):
            violations.extend(find_hygiene_violations(item, f"{path}[{idx}]"))
        return violations

    if isinstance(obj, str):
        stripped = obj.strip()
        try:
            ipaddress.ip_address(stripped)
            if not is_documentation_ip(stripped):
                violations.append(f"{path}: non-documentation IP {stripped!r}")
            return violations
        except ValueError:
            pass

        for match in _IPV4_RE.finditer(obj):
            candidate = match.group(0)
            try:
                ipaddress.IPv4Address(candidate)
            except ValueError:
                continue
            if not is_documentation_ip(candidate):
                violations.append(f"{path}: embedded non-documentation IP {candidate!r}")

    return violations


def check_fixtures(target: Path) -> list[str]:
    """Check a JSON file or directory of JSON files for hygiene violations."""
    files = [target] if target.is_file() else sorted(target.rglob("*.json"))
    if not files:
        return [f"{target}: no JSON fixture files found"]

    all_violations: list[str] = []
    for file_path in files:
        try:
            data = json.loads(file_path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError) as exc:
            all_violations.append(f"{file_path}: failed to load JSON: {exc}")
            continue
        for v in find_hygiene_violations(data):
            all_violations.append(f"{file_path}: {v}")
    return all_violations


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Sanitize or check vendor JSON fixtures.")
    parser.add_argument("--in", dest="in_path", type=Path, help="Input raw JSON file")
    parser.add_argument("--out", dest="out_path", type=Path, help="Output sanitized JSON file")
    parser.add_argument(
        "--check",
        type=Path,
        help="Verify a JSON file or fixture directory contains zero unsanitized secrets or IPs",
    )
    args = parser.parse_args(argv)

    if args.check is not None:
        violations = check_fixtures(args.check)
        if violations:
            for v in violations:
                print(f"ERROR: {v}", file=sys.stderr)
            return 1
        print(f"OK: {args.check} passed fixture hygiene check")
        return 0

    if args.in_path is not None and args.out_path is not None:
        raw = json.loads(args.in_path.read_text(encoding="utf-8"))
        sanitized = sanitize_value(raw)
        args.out_path.parent.mkdir(parents=True, exist_ok=True)
        args.out_path.write_text(json.dumps(sanitized, indent=2) + "\n", encoding="utf-8")
        return 0

    parser.error("Specify either --check <path> or both --in <file> and --out <file>")
    return 2


if __name__ == "__main__":
    raise SystemExit(main())
