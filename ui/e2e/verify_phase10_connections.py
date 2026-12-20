"""Phase 10 Playwright E2E verifier for Zenvora Guided Integrations Hub (#/connections)."""

from __future__ import annotations

import json
import os
import subprocess
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

from playwright.sync_api import ConsoleMessage, Page, Request, Response, Route, sync_playwright

BASE_URL = "http://127.0.0.1:4173"
ALLOWED_PREFIXES = (
    "http://127.0.0.1:4173/",
    "http://localhost:4173/",
    "data:",
    "blob:",
)


def wait_for_server(url: str, timeout_sec: float = 20.0) -> None:
    deadline = time.monotonic() + timeout_sec
    while time.monotonic() < deadline:
        try:
            with urllib.request.urlopen(url, timeout=1.0) as resp:
                if resp.status == 200:
                    return
        except (urllib.error.URLError, TimeoutError, OSError):
            time.sleep(0.25)
    raise RuntimeError(f"Vite preview server did not become ready at {url} within {timeout_sec}s")


def start_preview_server(ui_dir: Path) -> subprocess.Popen[str]:
    ui_dir = ui_dir.resolve()
    vite_bin = ui_dir / "node_modules" / "vite" / "bin" / "vite.js"
    if vite_bin.is_file():
        cmd = [
            "node",
            str(vite_bin),
            "preview",
            "--port",
            "4173",
            "--strictPort",
            "--host",
            "127.0.0.1",
        ]
    else:
        npx_cmd = "npx.cmd" if os.name == "nt" else "npx"
        cmd = [npx_cmd, "vite", "preview", "--port", "4173", "--strictPort", "--host", "127.0.0.1"]

    return subprocess.Popen(
        cmd,
        cwd=str(ui_dir),
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
    )


def stop_preview_server(proc: subprocess.Popen[str]) -> None:
    if proc.poll() is not None:
        return
    proc.terminate()
    try:
        proc.wait(timeout=5)
    except subprocess.TimeoutExpired:
        proc.kill()
        proc.wait(timeout=5)


def assert_no_horizontal_overflow(page: Page, context_label: str) -> None:
    try:
        page.wait_for_function(
            "() => document.documentElement.scrollWidth <= window.innerWidth",
            timeout=2000,
        )
    except Exception:
        pass
    metrics = page.evaluate(
        "() => ({ scrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth })"
    )
    if metrics["scrollWidth"] > metrics["innerWidth"]:
        raise AssertionError(
            f"Horizontal overflow at {context_label}: "
            f"scrollWidth={metrics['scrollWidth']} > innerWidth={metrics['innerWidth']}"
        )


def assert_canvas_bg(page: Page, expected_rgb: str, label: str) -> None:
    actual = page.evaluate(
        """() => {
            const el = document.querySelector('[data-testid="app-shell"]');
            return el ? getComputedStyle(el).backgroundColor : null;
        }"""
    )
    if actual != expected_rgb:
        raise AssertionError(f"Expected {label} background {expected_rgb}, got {actual!r}")


class MockConnectionsBackend:
    """Stateful mock backend for /api/v1/connections/*, /api/v1/telemetry/*, and shell routes."""

    def __init__(self) -> None:
        self.api_calls: list[tuple[str, str]] = []
        self.sources: list[dict[str, Any]] = []
        self.connectors: list[dict[str, Any]] = [
            {
                "id": "conn-snow-1",
                "tenant_id": "default",
                "kind": "servicenow",
                "name": "ServiceNow CMDB Prod",
                "base_url": "https://cmdb.corp.internal",
                "secret_ref": "prod/servicenow-oauth",
                "has_secret": True,
                "allow_private": False,
                "enabled": True,
                "last_sync_at": "2026-12-06T00:00:00Z",
                "last_status": "healthy",
            }
        ]
        self.profiles: list[dict[str, Any]] = []
        self.targets: list[dict[str, Any]] = []
        self.json_endpoints: list[dict[str, Any]] = [
            {
                "id": "ep-default-1",
                "slug": "payments-queue-depth",
                "profile_id": None,
                "enabled": True,
            }
        ]
        self.enrollment_tokens: list[dict[str, Any]] = [
            {
                "id": "tok-consumed-1",
                "os_target": "linux_amd64",
                "created_at": "2026-12-05T10:00:00Z",
                "expires_at": "2026-12-06T10:00:00Z",
                "used_at": "2026-12-05T10:02:00Z",
                "revoked_at": None,
                "bound_host_id": "prod-api-01",
            }
        ]
        self.enrolled_agents: list[dict[str, Any]] = [
            {
                "id": "agent-1",
                "host_id": "prod-api-01",
                "hostname": "prod-api-01.corp.internal",
                "os_target": "linux_amd64",
                "agent_version": "2.2.0",
                "enrolled_at": "2026-12-05T10:02:00Z",
                "last_seen_at": "2026-12-06T01:00:00Z",
                "status": "online",
            }
        ]
        self.ai_engine: dict[str, Any] = {
            "provider": "template",
            "endpoint_url": "",
            "model_name": "",
            "secret_ref": "",
            "has_secret": False,
            "allow_private": False,
            "pii_masking_enabled": True,
            "rag_enabled": True,
            "updated_at": "2026-12-06T00:00:00Z",
        }
        self._seq = 1

    def _next_id(self, prefix: str) -> str:
        self._seq += 1
        return f"{prefix}-{self._seq}"

    def _preset_profiles(self) -> list[dict[str, Any]]:
        return [
            {
                "id": "prof-redfish",
                "name": "dmtf-redfish-volume-metrics",
                "vendor_family": "redfish",
                "description": "DMTF Redfish storage volume metrics",
                "auth_config": {"type": "basic"},
                "pagination_config": {"type": "none", "max_pages": 10},
                "mapping_rules": [
                    {
                        "array_path": "Members",
                        "metric_name": "storage.volume.capacity_bytes",
                        "unit": "bytes",
                        "kind": "gauge",
                        "value_expr": "CapacityBytes",
                        "timestamp_path": "Timestamp",
                        "labels": {"volume": "Name", "raid": "RAIDType"},
                    }
                ],
                "label_budget": {"max_labels": 16, "max_value_bytes": 128},
                "version": 1,
                "is_builtin": True,
            },
            {
                "id": "prof-hitachi",
                "name": "hitachi-ops-center-ldev",
                "vendor_family": "hitachi_ops_center",
                "description": "Hitachi Ops Center LDEV metrics",
                "auth_config": {"type": "session_login", "login_path": "/sessions", "token_gjson_path": "token"},
                "pagination_config": {"type": "offset", "max_pages": 10},
                "mapping_rules": [
                    {
                        "array_path": "data",
                        "metric_name": "storage.ldev.iops",
                        "unit": "ops/s",
                        "kind": "gauge",
                        "value_expr": "iops",
                        "timestamp_path": "ts",
                        "labels": {"ldev": "ldevId"},
                    }
                ],
                "label_budget": {"max_labels": 16, "max_value_bytes": 128},
                "version": 1,
                "is_builtin": True,
            },
            {
                "id": "prof-netapp",
                "name": "netapp-ontap-volume",
                "vendor_family": "netapp_ontap",
                "description": "NetApp ONTAP volume metrics",
                "auth_config": {"type": "basic"},
                "pagination_config": {"type": "next_link", "max_pages": 10},
                "mapping_rules": [
                    {
                        "array_path": "records",
                        "metric_name": "storage.ontap.used_bytes",
                        "unit": "bytes",
                        "kind": "gauge",
                        "value_expr": "space.used",
                        "timestamp_path": "ts",
                        "labels": {"svm": "svm.name", "volume": "name"},
                    }
                ],
                "label_budget": {"max_labels": 16, "max_value_bytes": 128},
                "version": 1,
                "is_builtin": True,
            },
            {
                "id": "prof-switch",
                "name": "switch-rest-interface",
                "vendor_family": "switch_rest",
                "description": "Network switch REST interface counters",
                "auth_config": {"type": "bearer_static"},
                "pagination_config": {"type": "none", "max_pages": 10},
                "mapping_rules": [
                    {
                        "array_path": "interfaces",
                        "metric_name": "network.switch.rx_bytes",
                        "unit": "bytes",
                        "kind": "counter",
                        "value_expr": "counters.rx_bytes",
                        "timestamp_path": "ts",
                        "labels": {"port": "name"},
                    }
                ],
                "label_budget": {"max_labels": 16, "max_value_bytes": 128},
                "version": 1,
                "is_builtin": True,
            },
            {
                "id": "prof-custom",
                "name": "custom-json-generic",
                "vendor_family": "custom_json",
                "description": "Generic custom JSON telemetry profile",
                "auth_config": {"type": "none"},
                "pagination_config": {"type": "none", "max_pages": 10},
                "mapping_rules": [
                    {
                        "array_path": "metrics",
                        "metric_name": "custom.queue.depth",
                        "unit": "count",
                        "kind": "gauge",
                        "value_expr": "depth",
                        "timestamp_path": "ts",
                        "labels": {"queue": "name"},
                    }
                ],
                "label_budget": {"max_labels": 16, "max_value_bytes": 128},
                "version": 1,
                "is_builtin": True,
            },
        ]

    @staticmethod
    def _json(route: Route, status: int, payload: Any) -> None:
        route.fulfill(
            status=status,
            content_type="application/json",
            body=json.dumps(payload),
        )

    def handle(self, route: Route) -> None:
        req = route.request
        method = req.method.upper()
        path = urlparse(req.url).path
        self.api_calls.append((method, path))

        body: dict[str, Any] = {}
        if req.post_data:
            try:
                parsed = json.loads(req.post_data)
                if isinstance(parsed, dict):
                    body = parsed
            except json.JSONDecodeError:
                body = {}

        # Shell & default view endpoints
        if path == "/api/v1/metrics/query":
            self._json(
                route,
                200,
                {
                    "points": [
                        {
                            "timestamp": "2026-12-06T00:00:00Z",
                            "value": 42.5,
                            "host_id": "prod-api-01",
                            "metric_name": "system.cpu.utilization",
                            "unit": "%",
                        }
                    ]
                },
            )
            return
        if path == "/api/v1/metrics/stream":
            route.fulfill(
                status=200,
                content_type="text/event-stream",
                body=(
                    "event: sample\n"
                    'data: {"timestamp":"2026-12-06T00:01:00Z","value":44.2,'
                    '"host_id":"prod-api-01","metric_name":"system.cpu.utilization","unit":"%"}\n\n'
                ),
            )
            return
        if path == "/api/v1/overview":
            self._json(
                route,
                200,
                {
                    "tenant_id": "default",
                    "active_hosts": len(self.enrolled_agents),
                    "agent_hosts": len(self.enrolled_agents),
                    "agentless_hosts": 0,
                    "metrics_per_sec": 1250,
                    "open_incidents": 0,
                    "alerts_total": 0,
                    "noise_reduction_ratio": 0.92,
                    "agent_footprint": {
                        "max_binary_mb": 2.75,
                        "max_rss_mb": 7.36,
                        "enrolled_agents": len(self.enrolled_agents),
                    },
                },
            )
            return

        # Data sources
        if path == "/api/v1/connections/sources":
            if method == "GET":
                self._json(route, 200, {"sources": self.sources})
                return
            if method == "POST":
                created = {
                    "id": self._next_id("src"),
                    "tenant_id": "default",
                    "kind": body.get("kind", "clickhouse"),
                    "name": body.get("name", "ClickHouse"),
                    "endpoint_url": body.get("endpoint_url", ""),
                    "secret_ref": body.get("secret_ref", ""),
                    "has_secret": bool(body.get("secret_ref")),
                    "tls_mode": body.get("tls_mode", "verify-full"),
                    "allow_private": bool(body.get("allow_private", False)),
                    "last_status": "unconfigured",
                    "last_latency_ms": None,
                    "last_checked_at": None,
                }
                self.sources.append(created)
                self._json(route, 201, created)
                return

        if path.startswith("/api/v1/connections/sources/") and path.endswith("/test") and method == "POST":
            src_id = path.split("/")[-2]
            for item in self.sources:
                if item["id"] == src_id:
                    item["last_status"] = "healthy"
                    item["last_latency_ms"] = 4.2
                    item["last_checked_at"] = "2026-12-06T01:05:00Z"
                    break
            self._json(
                route,
                200,
                {
                    "id": src_id,
                    "status": "healthy",
                    "latency_ms": 4.2,
                    "checked_at": "2026-12-06T01:05:00Z",
                    "detail": "TCP/TLS handshake OK",
                },
            )
            return

        if path.startswith("/api/v1/connections/sources/") and method == "DELETE":
            src_id = path.split("/")[-1]
            self.sources = [s for s in self.sources if s["id"] != src_id]
            self._json(route, 200, {"deleted": True, "id": src_id})
            return

        # Enterprise connectors
        if path == "/api/v1/connections/connectors":
            if method == "GET":
                self._json(route, 200, {"connectors": self.connectors})
                return
            if method == "POST":
                created = {
                    "id": self._next_id("conn"),
                    "tenant_id": "default",
                    "kind": body.get("kind", "servicenow"),
                    "name": body.get("name", "Connector"),
                    "base_url": body.get("base_url", ""),
                    "secret_ref": body.get("secret_ref", ""),
                    "has_secret": bool(body.get("secret_ref")),
                    "allow_private": bool(body.get("allow_private", False)),
                    "enabled": bool(body.get("enabled", True)),
                    "last_sync_at": None,
                    "last_status": "unconfigured",
                }
                self.connectors.append(created)
                self._json(route, 201, created)
                return

        if path.startswith("/api/v1/connections/connectors/") and path.endswith("/sync") and method == "POST":
            conn_id = path.split("/")[-2]
            for item in self.connectors:
                if item["id"] == conn_id:
                    item["last_status"] = "healthy"
                    item["last_sync_at"] = "2026-12-06T01:06:00Z"
                    break
            self._json(
                route,
                200,
                {
                    "id": conn_id,
                    "status": "healthy",
                    "synced_at": "2026-12-06T01:06:00Z",
                    "detail": "Synced 42 CMDB CIs",
                },
            )
            return

        # Universal telemetry profiles
        if path == "/api/v1/telemetry/profiles/seed-presets" and method == "POST":
            self.profiles = self._preset_profiles()
            # Intentionally return summary-only rows (without mapping_rules/label_budget)
            # to verify the D-08 two-step GET /api/v1/telemetry/profiles refresh!
            summary_rows = [
                {
                    "id": p["id"],
                    "name": p["name"],
                    "vendor_family": p["vendor_family"],
                    "description": p["description"],
                }
                for p in self.profiles
            ]
            self._json(route, 200, {"seeded": len(summary_rows), "profiles": summary_rows})
            return

        if path == "/api/v1/telemetry/profiles/test" and method == "POST":
            self._json(
                route,
                200,
                {
                    "samples": [
                        {
                            "metric_name": "storage.volume.capacity_bytes",
                            "unit": "bytes",
                            "kind": "gauge",
                            "value": 1099511627776,
                            "timestamp": "2026-12-06T01:00:00Z",
                            "labels": {"volume": "vol-prod-01", "raid": "RAID10"},
                        }
                    ],
                    "warnings": [],
                },
            )
            return

        if path == "/api/v1/telemetry/profiles":
            if method == "GET":
                self._json(route, 200, {"profiles": self.profiles})
                return
            if method == "POST":
                created = {
                    "id": self._next_id("prof"),
                    "name": body.get("name", "custom"),
                    "vendor_family": body.get("vendor_family", "custom_json"),
                    "description": body.get("description", ""),
                    "auth_config": body.get("auth_config", {"type": "none"}),
                    "pagination_config": body.get("pagination_config", {"type": "none", "max_pages": 10}),
                    "mapping_rules": body.get("mapping_rules", []),
                    "label_budget": body.get("label_budget", {"max_labels": 16, "max_value_bytes": 128}),
                    "version": 1,
                    "is_builtin": False,
                }
                self.profiles = [p for p in self.profiles if p["name"] != created["name"]] + [created]
                self._json(route, 200, created)
                return

        if path == "/api/v1/telemetry/targets":
            if method == "GET":
                self._json(route, 200, {"targets": self.targets})
                return
            if method == "POST":
                created = {
                    "id": self._next_id("tgt"),
                    "site_id": body.get("site_id", "default"),
                    "target_id": body.get("target_id", "target-1"),
                    "profile_id": body.get("profile_id", ""),
                    "base_url": body.get("base_url", ""),
                    "endpoint_path": body.get("endpoint_path", "/"),
                    "secret_ref": body.get("secret_ref", ""),
                    "allow_private": bool(body.get("allow_private", False)),
                    "interval_sec": int(body.get("interval_sec", 30)),
                    "enabled": bool(body.get("enabled", True)),
                }
                self.targets.append(created)
                self._json(route, 200, created)
                return

        if path == "/api/v1/telemetry/json-endpoints":
            if method == "GET":
                self._json(route, 200, {"endpoints": self.json_endpoints})
                return
            if method == "POST":
                created = {
                    "id": self._next_id("ep"),
                    "slug": body.get("slug", "custom-slug"),
                    "profile_id": body.get("profile_id"),
                    "enabled": bool(body.get("enabled", True)),
                }
                self.json_endpoints = [e for e in self.json_endpoints if e["slug"] != created["slug"]] + [created]
                self._json(route, 200, created)
                return

        # Agent onboarding & fleet (AGT-19)
        if path == "/api/v1/connections/agents/enrollment-tokens":
            if method == "GET":
                self._json(route, 200, {"tokens": self.enrollment_tokens})
                return
            if method == "POST":
                tok_id = self._next_id("tok")
                plaintext = f"hb_enroll_live_{tok_id}_secret_value"
                os_target = body.get("os_target", "linux_amd64")
                ttl_seconds = int(body.get("ttl_seconds", 900))
                created_at = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
                expires_at = (
                    datetime.now(timezone.utc) + timedelta(seconds=ttl_seconds)
                ).strftime("%Y-%m-%dT%H:%M:%SZ")
                record = {
                    "id": tok_id,
                    "os_target": os_target,
                    "created_at": created_at,
                    "expires_at": expires_at,
                    "used_at": None,
                    "revoked_at": None,
                    "bound_host_id": None,
                }
                self.enrollment_tokens.insert(0, record)
                self._json(
                    route,
                    201,
                    {
                        "id": tok_id,
                        "token_id": tok_id,
                        "token": plaintext,
                        "os_target": os_target,
                        "ttl_seconds": ttl_seconds,
                        "created_at": record["created_at"],
                        "expires_at": record["expires_at"],
                        "install_commands": {
                            "linux_amd64": f'curl -fsSL https://gateway.zenvora.local/install/linux-amd64.sh | sudo sh -s -- --enroll-token "{plaintext}"',
                            "linux_arm64": f'curl -fsSL https://gateway.zenvora.local/install/linux-arm64.sh | sudo sh -s -- --enroll-token "{plaintext}"',
                            "windows_amd64": f"powershell -ExecutionPolicy Bypass -Command \"irm https://gateway.zenvora.local/install/windows-amd64.ps1 | iex; zenvora-agent enroll --token '{plaintext}'\"",
                        },
                    },
                )
                return

        if path.startswith("/api/v1/connections/agents/enrollment-tokens/") and method == "DELETE":
            tok_id = path.split("/")[-1]
            for tok in self.enrollment_tokens:
                if tok["id"] == tok_id:
                    tok["revoked_at"] = "2026-12-06T01:12:00Z"
                    break
            self._json(route, 200, {"revoked": True, "id": tok_id})
            return

        if path == "/api/v1/connections/agents" and method == "GET":
            self._json(route, 200, {"agents": self.enrolled_agents})
            return

        # AI & LLM Engine
        if path == "/api/v1/connections/ai-engine":
            if method == "GET":
                self._json(route, 200, self.ai_engine)
                return
            if method == "PUT":
                self.ai_engine = {
                    "provider": body.get("provider", "vllm"),
                    "endpoint_url": body.get("endpoint_url", ""),
                    "model_name": body.get("model_name", ""),
                    "secret_ref": body.get("secret_ref", ""),
                    "has_secret": bool(body.get("secret_ref")),
                    "allow_private": bool(body.get("allow_private", False)),
                    "pii_masking_enabled": bool(body.get("pii_masking_enabled", True)),
                    "rag_enabled": bool(body.get("rag_enabled", True)),
                    "updated_at": "2026-12-06T01:15:00Z",
                }
                self._json(route, 200, self.ai_engine)
                return

        self._json(route, 200, {})


def run_e2e() -> None:
    ui_dir = Path(__file__).resolve().parents[1]
    proc = start_preview_server(ui_dir)
    backend = MockConnectionsBackend()
    external_requests: list[str] = []
    woff2_200_urls: set[str] = set()
    console_errors: list[str] = []
    page_errors: list[str] = []

    try:
        wait_for_server(BASE_URL)
        with sync_playwright() as pw:
            browser = pw.chromium.launch(headless=True)
            context = browser.new_context(
                viewport={"width": 1440, "height": 900},
                permissions=["clipboard-read", "clipboard-write"],
            )
            page = context.new_page()

            def on_request(req: Request) -> None:
                if not req.url.startswith(ALLOWED_PREFIXES):
                    external_requests.append(req.url)

            def on_response(resp: Response) -> None:
                if ".woff2" in resp.url and resp.status == 200:
                    woff2_200_urls.add(resp.url)

            def on_console(msg: ConsoleMessage) -> None:
                if msg.type == "error":
                    console_errors.append(msg.text)

            def on_page_error(err: Any) -> None:
                page_errors.append(str(err))

            page.on("request", on_request)
            page.on("response", on_response)
            page.on("console", on_console)
            page.on("pageerror", on_page_error)
            page.route("**/api/v1/**", backend.handle)

            # 1. Authenticate via SignInModal & jump to #/connections via CommandPalette
            page.goto(f"{BASE_URL}/#/metrics", wait_until="networkidle")
            page.locator('[data-testid="app-shell"]').wait_for(state="visible")
            page.get_by_role("button", name="Dark", exact=True).click()

            page.get_by_role("button", name="Workspace authentication menu").click()
            page.get_by_role("menuitem", name="Workspace Authentication & SSO").click()
            sign_in_dialog = page.get_by_role("dialog", name="Workspace Authentication")
            sign_in_dialog.wait_for(state="visible")
            sign_in_dialog.get_by_role("tab", name="API Token").click()
            sign_in_dialog.get_by_label("Bearer Token").fill("hb_test_phase10_token_0001")
            sign_in_dialog.get_by_role("button", name="Apply Token").click()
            sign_in_dialog.wait_for(state="detached")

            page.keyboard.press("Control+k")
            palette = page.get_by_role("dialog", name="Command palette")
            palette.wait_for(state="visible")
            search_input = page.get_by_role("combobox", name="Search commands")
            search_input.fill("Integrations Hub")
            search_input.press("Enter")
            palette.wait_for(state="detached")
            page.wait_for_function("() => window.location.hash === '#/connections'")

            # Verify left-rail link is active
            rail = page.locator('aside[aria-label="Workspace navigation rail"]')
            integrations_link = rail.get_by_role("link", name="Integrations Hub")
            integrations_link.wait_for(state="visible")
            assert integrations_link.get_attribute("aria-current") == "page"
            page.get_by_role("heading", name="Guided Integrations, Discovery & Credential Hub").wait_for(
                state="visible"
            )
            print("PASS 1: SignInModal + CommandPalette -> #/connections & active left-rail link")

            # 2. Databases & Storage tab: secret_ref validation, create, probe
            page.get_by_role("button", name="Add Data Source").click()
            drawer = page.locator("dialog[open]")
            drawer.wait_for(state="visible")
            allow_private_cb = drawer.get_by_label("Allow private/RFC1918 network targets")
            assert not allow_private_cb.is_checked(), "allow_private must default to unchecked"

            drawer.get_by_label("Data Source Name").fill("ClickHouse Primary")
            drawer.get_by_label("Data Source Endpoint URL").fill("https://clickhouse-prod.internal:8443")
            drawer.get_by_label("Secret Pointer Type").select_option("vault")
            drawer.get_by_label("Secret Ref").fill("Bearer tok")

            post_sources_before = sum(
                1 for m, p in backend.api_calls if m == "POST" and p == "/api/v1/connections/sources"
            )
            drawer.get_by_role("button", name="Save Data Source").click()
            drawer.get_by_role("alert").first.wait_for(state="visible")
            post_sources_after_invalid = sum(
                1 for m, p in backend.api_calls if m == "POST" and p == "/api/v1/connections/sources"
            )
            assert post_sources_after_invalid == post_sources_before, "Invalid secret_ref must block submit"

            drawer.get_by_label("Secret Ref").fill("prod/clickhouse")
            drawer.get_by_role("button", name="Save Data Source").click()
            drawer.wait_for(state="detached")

            ch_row = page.locator("tr", has_text="ClickHouse Primary")
            ch_row.wait_for(state="visible")
            ch_row.get_by_text("Secret Ref Set").wait_for(state="visible")
            ch_row.get_by_role("button", name="Test").click()
            ch_row.get_by_text("healthy").wait_for(state="visible")
            ch_row.get_by_text("4.2 ms").wait_for(state="visible")
            print("PASS 2: Databases & Storage validation, creation, and probe")

            # 3. Enterprise Connectors & Collectors tab: has_secret pill + Sync Now
            page.get_by_role("tab", name="Enterprise Connectors & Collectors").click()
            conn_row = page.locator("tr", has_text="ServiceNow CMDB Prod")
            conn_row.wait_for(state="visible")
            conn_row.get_by_text("Secret Ref Set").wait_for(state="visible")
            conn_row.get_by_role("button", name="Sync Now").click()
            page.get_by_text("Sync healthy: ServiceNow CMDB Prod").wait_for(state="visible")
            print("PASS 3: Enterprise Connectors has_secret pill & Sync Now")

            # 4. Universal Telemetry Studio tab: seed 5 presets, dry-run, poll target drawer, copy ingest URL
            page.get_by_role("tab", name="Universal Telemetry Studio").click()
            page.get_by_role("button", name="Seed 5 Built-In Presets").click()
            page.wait_for_function(
                """() => {
                    const sel = document.querySelector('select[aria-label="Mapping Profile"]');
                    return sel && sel.value === 'prof-redfish';
                }"""
            )
            sample_val = page.get_by_label("Sample JSON Payload").input_value()
            assert "Members" in sample_val, f"Expected redfish sample payload, got: {sample_val[:120]}"

            page.get_by_role("button", name="Run Dry-Run Test").click()
            page.get_by_text("storage.volume.capacity_bytes").wait_for(state="visible")
            page.get_by_text("<= 128B per value").wait_for(state="visible")

            page.get_by_role("button", name="Add Poll Target").click()
            target_drawer = page.locator("dialog[open]")
            target_drawer.wait_for(state="visible")
            assert not target_drawer.get_by_label("Allow private/RFC1918 network targets").is_checked()
            target_drawer.get_by_label("Poll Target ID").fill("redfish-san-01")
            target_drawer.get_by_label("Poll Target Base URL").fill("https://redfish-san-01.corp.internal")
            target_drawer.get_by_role("button", name="Save Poll Target").click()
            target_drawer.wait_for(state="detached")
            page.get_by_text("default / redfish-san-01").wait_for(state="visible")

            ep_row = page.locator("tr", has_text="/api/v1/ingest/json/payments-queue-depth")
            ep_row.wait_for(state="visible")
            ep_row.get_by_role("button", name="Copy URL").click()
            page.get_by_text("Ingest URL copied").wait_for(state="visible")
            print("PASS 4: Universal Telemetry Studio seed-presets, dry-run, poll target, JSON ingest URL copy")

            # 5. Agent Onboarding & Fleet (AGT-19): KPI cards, 15m token, OS tabs, Copy Script, Revoke, wipe
            page.get_by_role("tab", name="Agent Onboarding & Fleet").click()
            for label in ("Release Binary Budget", "Idle RSS Budget", "Enrolled Agents"):
                page.get_by_text(label, exact=True).wait_for(state="visible")

            assert page.get_by_role("button", name="15m", exact=True).get_attribute("aria-pressed") == "true"
            page.get_by_role("button", name="Generate Enrollment Token").click()
            page.get_by_text("Shown once — copy now").wait_for(state="visible")
            page.get_by_text("hb_enroll_live_").first.wait_for(state="visible")

            page.get_by_role("tab", name="Windows PowerShell").click()
            page.get_by_text("irm https://gateway.zenvora.local/install/windows-amd64.ps1").wait_for(
                state="visible"
            )
            page.get_by_role("button", name="Copy Script").click()
            page.get_by_text("Install script copied").wait_for(state="visible")

            storage_dump = page.evaluate("() => JSON.stringify(window.localStorage)")
            assert "hb_enroll_" not in storage_dump, "Enrollment token leaked to localStorage!"
            assert "hb_test_phase10_token_0001" not in storage_dump, "Auth token leaked to localStorage!"

            active_tok_row = page.locator("tr", has_text="Active")
            active_tok_row.wait_for(state="visible")
            active_tok_row.get_by_role("button", name="Revoke").click()
            page.get_by_text("Enrollment token revoked").wait_for(state="visible")

            # Switch to AI & LLM Engine and back to verify D-11 ephemeral token wipe
            page.get_by_role("tab", name="AI & LLM Engine").click()
            page.get_by_role("heading", name="Air-Gapped AI & LLM Engine").wait_for(state="visible")
            page.get_by_role("tab", name="Agent Onboarding & Fleet").click()
            assert page.get_by_text("Shown once — copy now").count() == 0, "Ephemeral token must clear on tab switch"
            print("PASS 5: Agent Onboarding (AGT-19) KPI strip, one-time reveal, OS tabs, revoke, & tab-switch wipe")

            # 6. AI & LLM Engine tab: vllm, allow_private unchecked, save
            page.get_by_role("tab", name="AI & LLM Engine").click()
            page.get_by_label("AI Provider").select_option("vllm")
            page.get_by_label("AI Endpoint URL").fill("https://vllm-airgap.corp.internal:8000/v1")
            page.get_by_label("Model Name").fill("Qwen2.5-7B-Instruct")
            assert not page.get_by_label("Allow private/RFC1918 network targets").is_checked()
            page.get_by_role("button", name="Save AI Engine Config").click()
            page.get_by_text("AI Engine configuration saved").wait_for(state="visible")
            print("PASS 6: AI & LLM Engine vllm config saved with allow_private=false")

            # 7. Pitch Demo -> Live toggle (D-01, D-02)
            page.get_by_role("button", name="Pitch Demo", exact=True).click()
            page.get_by_text("Pitch Demo Mode — simulated local state").wait_for(state="visible")
            calls_in_demo_start = len(backend.api_calls)

            page.get_by_role("tab", name="Databases & Storage").click()
            demo_ch_row = page.locator("tr", has_text="ClickHouse Primary TSDB")
            demo_ch_row.wait_for(state="visible")
            demo_ch_row.get_by_role("button", name="Test").click()
            demo_ch_row.get_by_text("3.4 ms").wait_for(state="visible")

            page.get_by_role("tab", name="Agent Onboarding & Fleet").click()
            page.get_by_role("button", name="Generate Enrollment Token").click()
            page.get_by_text("hb_enroll_demo_").first.wait_for(state="visible")
            assert len(backend.api_calls) == calls_in_demo_start, "Demo mode must make 0 backend API calls"

            page.get_by_role("button", name="Live", exact=True).click()
            assert page.get_by_text("Pitch Demo Mode — simulated local state").count() == 0
            page.wait_for_function(
                "prev => window.__hb_check || true",
            )
            assert len(backend.api_calls) > calls_in_demo_start, "Switching back to Live must reload API data"
            print("PASS 7: Pitch Demo (0 API calls) -> Live reload verified")

            # 8. Dark/Light theme & Desktop (1440x900) + Mobile (375x812) overflow checks
            for vp in ({"width": 1440, "height": 900}, {"width": 375, "height": 812}):
                page.set_viewport_size(vp)
                page.get_by_role("button", name="Dark", exact=True).click()
                assert page.locator('[data-testid="app-shell"]').get_attribute("data-theme") == "dark"
                assert_canvas_bg(page, "rgb(18, 20, 23)", f"Charcoal Dark {vp['width']}x{vp['height']}")
                assert_no_horizontal_overflow(page, f"Dark {vp['width']}x{vp['height']}")

                page.get_by_role("button", name="Light", exact=True).click()
                assert page.locator('[data-testid="app-shell"]').get_attribute("data-theme") == "light"
                assert_canvas_bg(page, "rgb(245, 246, 248)", f"Alabaster Light {vp['width']}x{vp['height']}")
                assert_no_horizontal_overflow(page, f"Light {vp['width']}x{vp['height']}")
                page.get_by_role("button", name="Dark", exact=True).click()
            print("PASS 8: Charcoal Dark & Alabaster Light parity + 0 horizontal overflow (1440x900 & 375x812)")

            # 9. Air-Gap & Error Gate
            assert len(woff2_200_urls) >= 1, "Expected at least one local .woff2 font response with HTTP 200"
            assert len(external_requests) == 0, f"Unexpected external requests: {external_requests}"
            assert len(console_errors) == 0, f"Console errors observed: {console_errors}"
            assert len(page_errors) == 0, f"Page errors observed: {page_errors}"
            print(
                f"PASS 9: Air-Gap & Console Gate (woff2_200={len(woff2_200_urls)}, external=0, errors=0)"
            )

            browser.close()
    finally:
        stop_preview_server(proc)


if __name__ == "__main__":
    try:
        run_e2e()
    except Exception as exc:
        print(f"FAIL: {exc}", file=sys.stderr)
        sys.exit(1)
