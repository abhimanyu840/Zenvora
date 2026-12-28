#!/usr/bin/env python3
"""Generate a CycloneDX 1.5 JSON SBOM from Zenvora lockfiles using Python 3.11+ stdlib."""

from __future__ import annotations

import argparse
import json
import re
import tomllib
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any


def parse_cargo_lock(path: Path) -> list[dict[str, Any]]:
    """Parse Cargo.lock packages into CycloneDX components."""
    if not path.is_file():
        return []
    data = tomllib.loads(path.read_text(encoding="utf-8"))
    components: list[dict[str, Any]] = []
    seen: set[tuple[str, str]] = set()
    for pkg in data.get("package", []):
        name = str(pkg.get("name", "")).strip()
        version = str(pkg.get("version", "")).strip()
        if not name or not version or (name, version) in seen:
            continue
        seen.add((name, version))
        comp: dict[str, Any] = {
            "type": "library",
            "name": name,
            "version": version,
            "purl": f"pkg:cargo/{name}@{version}",
            "properties": [{"name": "ecosystem", "value": "cargo"}],
        }
        checksum = pkg.get("checksum")
        if isinstance(checksum, str) and checksum:
            comp["hashes"] = [{"alg": "SHA-256", "content": checksum}]
        components.append(comp)
    return components


def parse_requirements_txt(path: Path) -> list[dict[str, Any]]:
    """Parse api/requirements.txt into CycloneDX components."""
    if not path.is_file():
        return []
    components: list[dict[str, Any]] = []
    pattern = re.compile(r"^([A-Za-z0-9_.-]+(?:\[[^\]]+\])?)\s*(==|>=|<=|~=|!=)\s*([^\s;#]+)")
    for raw_line in path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or line.startswith("-"):
            continue
        match = pattern.match(line)
        if not match:
            continue
        raw_name, op, version = match.groups()
        name = raw_name.split("[", 1)[0].strip()
        components.append(
            {
                "type": "library",
                "name": name,
                "version": version if op == "==" else f"{op}{version}",
                "purl": f"pkg:pypi/{name.lower()}@{version}",
                "properties": [{"name": "ecosystem", "value": "pypi"}],
            }
        )
    return components


def parse_bun_lock(path: Path) -> list[dict[str, Any]]:
    """Parse Bun JSONC bun.lock packages into CycloneDX components."""
    if not path.is_file():
        return []
    raw = path.read_text(encoding="utf-8")
    # Strip trailing commas allowed by Bun's JSONC lockfile format
    cleaned = re.sub(r",(\s*[}\]])", r"\1", raw)
    data = json.loads(cleaned)
    packages = data.get("packages", {})
    components: list[dict[str, Any]] = []
    seen: set[tuple[str, str]] = set()
    for _alias, entry in packages.items():
        if not isinstance(entry, list) or not entry:
            continue
        spec = str(entry[0]).strip()
        if not spec or spec.startswith("workspace:"):
            continue
        # Handle scoped (@scope/name@version) and unscoped (name@version) specs
        if spec.startswith("@"):
            parts = spec.rsplit("@", 1)
        else:
            parts = spec.split("@", 1)
        if len(parts) != 2:
            continue
        name, version = parts[0].strip(), parts[1].strip()
        if not name or not version or version.startswith("workspace:") or (name, version) in seen:
            continue
        seen.add((name, version))
        comp: dict[str, Any] = {
            "type": "library",
            "name": name,
            "version": version,
            "purl": f"pkg:npm/{name}@{version}",
            "properties": [{"name": "ecosystem", "value": "npm"}],
        }
        if len(entry) >= 4 and isinstance(entry[3], str) and entry[3].startswith("sha512-"):
            comp["hashes"] = [{"alg": "SHA-512", "content": entry[3][len("sha512-") :]}]
        components.append(comp)
    return components


def parse_package_lock(path: Path) -> list[dict[str, Any]]:
    """Parse npm package-lock.json (v2/v3) into CycloneDX components."""
    if not path.is_file():
        return []
    data = json.loads(path.read_text(encoding="utf-8"))
    packages = data.get("packages", {})
    components: list[dict[str, Any]] = []
    seen: set[tuple[str, str]] = set()
    for pkg_path, meta in packages.items():
        if not pkg_path or not isinstance(meta, dict):
            continue
        # Derive package name from node_modules/... path
        if "node_modules/" not in pkg_path:
            continue
        name = pkg_path.rsplit("node_modules/", 1)[-1]
        version = str(meta.get("version", "")).strip()
        if not name or not version or (name, version) in seen:
            continue
        seen.add((name, version))
        comp: dict[str, Any] = {
            "type": "library",
            "name": name,
            "version": version,
            "purl": f"pkg:npm/{name}@{version}",
            "properties": [{"name": "ecosystem", "value": "npm"}],
        }
        license_id = meta.get("license")
        if isinstance(license_id, str) and license_id:
            comp["licenses"] = [{"license": {"id": license_id}}]
        components.append(comp)
    return components


def parse_go_mod(path: Path) -> list[dict[str, Any]]:
    """Parse go.mod require entries into CycloneDX components."""
    if not path.is_file():
        return []
    components: list[dict[str, Any]] = []
    seen: set[tuple[str, str]] = set()
    in_require_block = False
    for raw_line in path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("//"):
            continue
        if line.startswith("require ("):
            in_require_block = True
            continue
        if in_require_block and line == ")":
            in_require_block = False
            continue
        if line.startswith("require "):
            line = line[len("require ") :].strip()
        elif not in_require_block:
            continue

        code = line.split("//", 1)[0].strip()
        parts = code.split()
        if len(parts) < 2:
            continue
        mod_path, version = parts[0], parts[1]
        if (mod_path, version) in seen:
            continue
        seen.add((mod_path, version))
        components.append(
            {
                "type": "library",
                "name": mod_path,
                "version": version,
                "purl": f"pkg:golang/{mod_path}@{version}",
                "properties": [{"name": "ecosystem", "value": "golang"}],
            }
        )
    return components


def build_sbom(repo_root: Path) -> dict[str, Any]:
    """Build CycloneDX 1.5 JSON SBOM for Zenvora."""
    components: list[dict[str, Any]] = []
    components.extend(parse_cargo_lock(repo_root / "agent" / "Cargo.lock"))
    components.extend(parse_requirements_txt(repo_root / "api" / "requirements.txt"))
    bun_lock = repo_root / "ui" / "bun.lock"
    if bun_lock.is_file():
        components.extend(parse_bun_lock(bun_lock))
    else:
        components.extend(parse_package_lock(repo_root / "ui" / "package-lock.json"))
    components.extend(parse_go_mod(repo_root / "gateway" / "go.mod"))
    components.extend(parse_go_mod(repo_root / "collectors" / "go.mod"))
    components.extend(parse_go_mod(repo_root / "mapper" / "go.mod"))

    return {
        "bomFormat": "CycloneDX",
        "specVersion": "1.5",
        "serialNumber": f"urn:uuid:{uuid.uuid4()}",
        "version": 1,
        "metadata": {
            "timestamp": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "component": {
                "type": "application",
                "name": "zenvora",
                "version": "0.1.0",
            },
        },
        "components": components,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Generate CycloneDX 1.5 JSON SBOM")
    parser.add_argument(
        "--repo-root",
        type=Path,
        default=Path(__file__).resolve().parents[2],
        help="Path to repository root",
    )
    parser.add_argument(
        "--output",
        type=Path,
        default=Path("sbom.cdx.json"),
        help="Output JSON path (ignored with --dry-run unless specified)",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Validate lockfiles and print component count without writing output",
    )
    args = parser.parse_args()

    sbom = build_sbom(args.repo_root)
    count = len(sbom["components"])
    if args.dry_run:
        print(f"[sbom] dry-run OK: {count} components discovered")
        return 0

    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(sbom, indent=2) + "\n", encoding="utf-8")
    print(f"[sbom] wrote {count} components to {args.output}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
