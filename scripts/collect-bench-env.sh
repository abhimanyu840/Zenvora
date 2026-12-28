#!/usr/bin/env bash
set -euo pipefail

# Collects Linux host and Podman/Compose environment metadata as JSON.
# Linux counterpart to scripts/collect-bench-env.ps1.

JSON_OUT=""
COMPOSE_FILES=("deploy/compose/compose.yml")
PROFILE="standard"
EXPLICIT_COMPOSE=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --json-out)      JSON_OUT="${2:-}"; shift 2 ;;
    --compose-file)
      if [[ "$EXPLICIT_COMPOSE" -eq 0 ]]; then
        COMPOSE_FILES=()
        EXPLICIT_COMPOSE=1
      fi
      COMPOSE_FILES+=("${2:-}")
      shift 2
      ;;
    --profile)       PROFILE="${2:-}"; shift 2 ;;
    -h|--help)
      cat <<EOF
Usage: $(basename "$0") --json-out <path> [--compose-file <path>]... [--profile standard|lite]
EOF
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 2
      ;;
  esac
done

if [[ -z "$JSON_OUT" ]]; then
  echo "ERROR: --json-out is required" >&2
  exit 2
fi

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
mkdir -p "$(dirname "$JSON_OUT")"

python3 - "$REPO_ROOT" "$JSON_OUT" "$PROFILE" "${COMPOSE_FILES[@]}" <<'PY'
import datetime, json, os, re, shutil, subprocess, sys

repo_root = sys.argv[1]
json_out = sys.argv[2]
profile = sys.argv[3]
compose_files = [cf.replace("\\", "/") for cf in sys.argv[4:]]

warnings = []
containers = []

def convert_size_to_mb(value):
    if not value:
        return None
    s = str(value).strip()
    m = re.match(r"^([0-9]+(?:\.[0-9]+)?)\s*([KMGTP]?i?B?)$", s, re.IGNORECASE)
    if not m:
        return None
    num = float(m.group(1))
    unit = m.group(2).upper()
    factors = {
        "": 1 / 1048576.0,
        "B": 1 / 1048576.0,
        "K": 1 / 1024.0,
        "KB": 1000.0 / 1048576.0,
        "KIB": 1 / 1024.0,
        "M": 1.0,
        "MB": 1000000.0 / 1048576.0,
        "MIB": 1.0,
        "G": 1024.0,
        "GB": 1000000000.0 / 1048576.0,
        "GIB": 1024.0,
        "T": 1048576.0,
        "TB": 1000000000000.0 / 1048576.0,
        "TIB": 1048576.0,
    }
    return round(num * factors[unit], 2) if unit in factors else None

def parse_json_or_ndjson(raw):
    raw = (raw or "").strip()
    if not raw:
        return []
    if raw.startswith("["):
        data = json.loads(raw)
        return data if isinstance(data, list) else []
    items = []
    for line in raw.splitlines():
        line = line.strip()
        if line.startswith("{"):
            items.append(json.loads(line))
    return items

# Git HEAD
git_head = ""
try:
    r = subprocess.run(["git", "-C", repo_root, "rev-parse", "HEAD"], capture_output=True, text=True, check=False)
    if r.returncode == 0:
        git_head = r.stdout.strip()
except Exception:
    pass

# Host CPU and RAM from /proc/meminfo
cpu_cores = os.cpu_count() or 0
host_ram_total_mb = 0.0
host_ram_free_mb = 0.0
try:
    mem = {}
    with open("/proc/meminfo", "r", encoding="utf-8") as f:
        for line in f:
            parts = line.split()
            if len(parts) >= 2:
                mem[parts[0].rstrip(":")] = float(parts[1])
    host_ram_total_mb = round(mem.get("MemTotal", 0.0) / 1024.0, 2)
    avail = mem.get("MemAvailable", mem.get("MemFree", 0.0))
    host_ram_free_mb = round(avail / 1024.0, 2)
except Exception as exc:
    warnings.append(f"Unable to read /proc/meminfo: {exc}")

# Container runtime
oci_bin = os.environ.get("OCI_BIN") or ("podman" if shutil.which("podman") else ("docker" if shutil.which("docker") else ""))
total_cfg_mem_mb = 0.0

if not oci_bin:
    warnings.append("Neither podman nor docker found in PATH; containers list is empty.")
else:
    # Merged compose config mem_limit
    try:
        cmd = [oci_bin, "compose"]
        for cf in compose_files:
            cmd.extend(["-f", cf])
        if profile:
            cmd.extend(["--profile", profile])
        cmd.append("config")
        r = subprocess.run(cmd, cwd=repo_root, capture_output=True, text=True, check=False)
        if r.returncode == 0:
            sum_mb = 0.0
            for line in r.stdout.splitlines():
                m = re.match(r"^\s*mem_limit\s*:\s*['\"]?([^'\"\s#]+)['\"]?", line)
                if m:
                    val = m.group(1)
                    if val.isdigit():
                        sum_mb += float(val) / 1048576.0
                    else:
                        mb = convert_size_to_mb(val)
                        if mb is not None:
                            sum_mb += mb
            total_cfg_mem_mb = round(sum_mb, 2)
        else:
            warnings.append(f"{oci_bin} compose config returned exit code {r.returncode}.")
    except Exception as exc:
        warnings.append(f"{oci_bin} compose config failed: {exc}")

    # ps --format json
    ps_by_name = {}
    try:
        r = subprocess.run([oci_bin, "ps", "--format", "json"], capture_output=True, text=True, check=False)
        if r.returncode == 0:
            for p in parse_json_or_ndjson(r.stdout):
                names = p.get("Names") or p.get("names") or ([p["Name"]] if p.get("Name") else ([p["name"]] if p.get("name") else []))
                if isinstance(names, str):
                    names = [names]
                status = str(p.get("State") or p.get("state") or p.get("Status") or p.get("status") or "running")
                health = str(p.get("Health") or p.get("health") or "")
                if not health:
                    hm = re.search(r"\((healthy|unhealthy|starting)\)", str(p.get("Status") or p.get("status") or ""), re.IGNORECASE)
                    health = hm.group(1).lower() if hm else "none"
                for n in names:
                    clean = str(n).strip().lstrip("/")
                    if clean:
                        ps_by_name[clean] = {"status": status, "health": health}
        else:
            warnings.append(f"{oci_bin} ps exited with code {r.returncode}.")
    except Exception as exc:
        warnings.append(f"{oci_bin} ps failed: {exc}")

    # stats --no-stream --format json
    try:
        r = subprocess.run([oci_bin, "stats", "--no-stream", "--format", "json"], capture_output=True, text=True, check=False)
        if r.returncode == 0:
            for e in parse_json_or_ndjson(r.stdout):
                name = str(e.get("name") or e.get("Name") or "")
                clean = name.strip().lstrip("/")
                meta = ps_by_name.get(clean, {"status": "running", "health": "unknown"})
                mem_raw = str(e.get("mem_usage") or e.get("MemUsage") or "")
                parts = mem_raw.split("/")
                mem_usage_mb = convert_size_to_mb(parts[0]) if len(parts) >= 1 else 0.0
                mem_limit_mb = convert_size_to_mb(parts[1]) if len(parts) >= 2 else 0.0
                cpu_raw = str(e.get("cpu_percent") or e.get("CPUPerc") or "")
                cm = re.search(r"([0-9]+(?:\.[0-9]+)?)", cpu_raw)
                cpu_pct = float(cm.group(1)) if cm else 0.0
                containers.append({
                    "name": name,
                    "status": meta["status"],
                    "health": meta["health"],
                    "mem_limit_mb": mem_limit_mb or 0.0,
                    "mem_usage_mb": mem_usage_mb or 0.0,
                    "cpu_pct": cpu_pct,
                })
        else:
            warnings.append(f"{oci_bin} stats exited with code {r.returncode}.")
    except Exception as exc:
        warnings.append(f"{oci_bin} stats failed: {exc}")

running_mem_sum_mb = round(sum(c["mem_limit_mb"] for c in containers), 2)
if total_cfg_mem_mb <= 0 and running_mem_sum_mb > 0:
    total_cfg_mem_mb = running_mem_sum_mb

headroom_ok = host_ram_total_mb > 0 and total_cfg_mem_mb <= (0.85 * host_ram_total_mb)
payload = {
    "environment": f"LOCAL_LINUX_{(oci_bin or 'NONE').upper()}",
    "timestamp_utc": datetime.datetime.now(datetime.timezone.utc).isoformat(),
    "git_head": git_head,
    "cpu_logical_cores": cpu_cores,
    "host_ram_total_mb": host_ram_total_mb,
    "host_ram_free_mb": host_ram_free_mb,
    "wslconfig_present": False,
    "wsl2_mem_limit_mb": host_ram_total_mb,
    "wsl2_mem_limit_source": "linux_native_host_ram",
    "compose_files": compose_files,
    "compose_profile": profile,
    "total_mem_limit_mb": total_cfg_mem_mb,
    "running_mem_limit_sum_mb": running_mem_sum_mb,
    "wsl2_ram_headroom_ok": headroom_ok,
    "containers": containers,
    "warnings": warnings,
}

with open(json_out, "w", encoding="utf-8") as f:
    json.dump(payload, f, indent=2)
    f.write("\n")

print(f"[bench-env] Wrote environment metadata to {json_out} (total_mem_limit_mb={total_cfg_mem_mb}, host_ram_total_mb={host_ram_total_mb}, headroom_ok={headroom_ok})")
PY
