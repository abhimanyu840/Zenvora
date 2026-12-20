"""Phase 11 Playwright E2E verifier for all 6 critical Zenvora user journeys."""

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


class MockCriticalFlowsBackend:
    """Stateful mock backend covering all 6 critical UI journeys."""

    def __init__(self) -> None:
        self.api_calls: list[tuple[str, str]] = []
        self._seq = 1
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
        self.enrollment_tokens: list[dict[str, Any]] = []
        self.enrolled_agents: list[dict[str, Any]] = [
            {
                "id": "agent-1",
                "host_id": "prod-core-00001",
                "hostname": "prod-core-00001.corp.internal",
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
        self.alert_rules: list[dict[str, Any]] = [
            {
                "id": "rule-cpu-high",
                "name": "High CPU Utilization",
                "metric_name": "system.cpu.utilization",
                "aggregation": "avg",
                "operator": ">",
                "threshold": 85,
                "window_seconds": 300,
                "severity": "critical",
                "enabled": True,
            }
        ]
        self.incidents: list[dict[str, Any]] = [
            {
                "id": "inc-live-101",
                "title": "Payment Gateway Latency Spike (p99 > 2.4s)",
                "severity": "critical",
                "status": "open",
                "host_id": "prod-core-00001",
                "created_at": "2026-12-06T00:08:12Z",
            }
        ]
        self.candidates: list[dict[str, Any]] = [
            {
                "id": "cand-live-1",
                "source_entity_id": "ent-dt-core-01",
                "target_entity_id": "ent-ag-core-01",
                "source_name": "prod-core-00001 (dynatrace)",
                "target_name": "prod-core-00001 (agent)",
                "confidence": 0.81,
                "match_signals": ["hostname", "ip_v4"],
                "status": "pending",
                "created_at": "2026-12-06T00:02:00Z",
            }
        ]
        self.merge_links: list[dict[str, Any]] = [
            {
                "id": "link-live-1",
                "canonical_entity_id": "ent-sn-pay-01",
                "merged_entity_id": "ent-me-pay-01",
                "source_system": "servicenow",
                "confidence": 0.96,
                "match_signals": ["fqdn", "serial_number"],
                "status": "active",
                "resolved_by": "auto",
                "created_at": "2026-12-05T23:40:00Z",
            }
        ]
        self.audit_logs: list[dict[str, Any]] = [
            {
                "id": "aud-live-1",
                "actor_id": "sre-lead@corp.local",
                "action": "resolution.merge",
                "resource_type": "entity_merge_link",
                "resource_id": "link-live-1",
                "created_at": "2026-12-05T23:40:00Z",
            }
        ]
        self.sso_providers: list[dict[str, Any]] = [
            {
                "id": "sso-live-1",
                "protocol": "oidc",
                "name": "Airgap Keycloak IdP",
                "issuer": "https://sso.airgap.local/realms/zenvora",
                "audience": "zenvora-console",
                "enabled": True,
            }
        ]

    def _next_id(self, prefix: str) -> str:
        self._seq += 1
        return f"{prefix}-{self._seq}"

    @staticmethod
    def _json(route: Route, status: int, payload: Any) -> None:
        route.fulfill(
            status=status,
            content_type="application/json",
            body=json.dumps(payload),
        )

    @staticmethod
    def _preset_profiles() -> list[dict[str, Any]]:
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

        # Metrics & PromQL HTTP API v1
        if path == "/api/v1/metrics/query":
            self._json(
                route,
                200,
                {
                    "points": [
                        {
                            "timestamp": "2026-12-06T00:00:00Z",
                            "value": 42.5,
                            "host_id": "prod-core-00001",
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
                    '"host_id":"prod-core-00001","metric_name":"system.cpu.utilization","unit":"%"}\n\n'
                ),
            )
            return

        if path == "/api/v1/query_range":
            now_ts = int(time.time())
            self._json(
                route,
                200,
                {
                    "status": "success",
                    "data": {
                        "resultType": "matrix",
                        "result": [
                            {
                                "metric": {
                                    "__name__": "system.cpu.utilization",
                                    "host_id": "prod-core-00001",
                                },
                                "values": [
                                    [now_ts - 300, "41.2"],
                                    [now_ts - 150, "43.8"],
                                    [now_ts, "45.1"],
                                ],
                            }
                        ],
                    },
                },
            )
            return

        if path == "/api/v1/query":
            now_ts = int(time.time())
            self._json(
                route,
                200,
                {
                    "status": "success",
                    "data": {
                        "resultType": "vector",
                        "result": [
                            {
                                "metric": {
                                    "__name__": "system.cpu.utilization",
                                    "host_id": "prod-core-00001",
                                },
                                "value": [now_ts, "45.1"],
                            }
                        ],
                    },
                },
            )
            return

        if path == "/api/v1/labels":
            self._json(route, 200, {"status": "success", "data": ["__name__", "host_id", "zone"]})
            return

        if path == "/api/v1/series":
            self._json(
                route,
                200,
                {
                    "status": "success",
                    "data": [
                        {"__name__": "system.cpu.utilization", "host_id": "prod-core-00001"},
                        {"__name__": "system.memory.utilization", "host_id": "prod-core-00002"},
                    ],
                },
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
                    "open_incidents": len(self.incidents),
                    "alerts_total": len(self.alert_rules),
                    "noise_reduction_ratio": 0.92,
                    "agent_footprint": {
                        "max_binary_mb": 2.75,
                        "max_rss_mb": 7.36,
                        "enrolled_agents": len(self.enrolled_agents),
                    },
                },
            )
            return

        # Hosts & Logs
        if path == "/api/v1/hosts":
            self._json(
                route,
                200,
                {
                    "hosts": [
                        {
                            "host_id": "prod-core-00001",
                            "status": "online",
                            "last_seen": "2026-12-06T00:09:50Z",
                            "metric_count": 480,
                            "os": "Ubuntu 24.04 LTS (Linux 6.8)",
                        }
                    ]
                },
            )
            return

        if path == "/api/v1/logs/query":
            self._json(
                route,
                200,
                {
                    "logs": [
                        {
                            "timestamp": "2026-12-06T00:09:50Z",
                            "host_id": "prod-core-00001",
                            "severity": "INFO",
                            "service": "zenvora-agent",
                            "body": "mTLS heartbeat acknowledged by gateway :9443",
                        }
                    ]
                },
            )
            return

        # Alerts
        if path == "/api/v1/alerts/rules":
            if method == "GET":
                self._json(route, 200, {"rules": self.alert_rules})
                return
            if method == "POST":
                created = {
                    "id": self._next_id("rule"),
                    "name": body.get("name", "Custom Rule"),
                    "metric_name": body.get("metric_name", "system.cpu.utilization"),
                    "aggregation": body.get("aggregation", "avg"),
                    "operator": body.get("operator", ">"),
                    "threshold": float(body.get("threshold", 80)),
                    "window_seconds": int(body.get("window_seconds", 300)),
                    "severity": body.get("severity", "warning"),
                    "enabled": bool(body.get("enabled", True)),
                }
                self.alert_rules.append(created)
                self._json(route, 201, created)
                return

        if path.startswith("/api/v1/alerts/rules/"):
            rule_id = path.split("/")[-1]
            if method == "PATCH":
                for r in self.alert_rules:
                    if r["id"] == rule_id:
                        r["enabled"] = bool(body.get("enabled", not r["enabled"]))
                        self._json(route, 200, r)
                        return
            if method == "DELETE":
                self.alert_rules = [r for r in self.alert_rules if r["id"] != rule_id]
                self._json(route, 200, {"deleted": True})
                return

        # Incidents & RCA
        if path == "/api/v1/incidents":
            self._json(route, 200, {"incidents": self.incidents})
            return

        if path.startswith("/api/v1/incidents/") and path.endswith("/rca"):
            inc_id = path.split("/")[-2]
            self._json(
                route,
                200,
                {
                    "incident_id": inc_id,
                    "root_cause_entity_id": "pg-primary-01",
                    "llm_provider": "deterministic-template (air-gapped)",
                    "llm_summary": (
                        "Deterministic BFS + z-score correlation identified pg-primary-01 "
                        "connection pool saturation. Evidence [ev-topo-1] confirms 1-hop propagation."
                    ),
                    "cited_evidence_ids": ["ev-topo-1"],
                    "evidence_ids": ["ev-topo-1"],
                    "candidates": [
                        {
                            "entity_id": "pg-primary-01",
                            "entity_name": "pg-primary-01",
                            "entity_type": "database",
                            "score": 0.94,
                            "topology_hop": 1,
                            "topology_path": ["prod-core-00001", "checkout-api", "pg-primary-01"],
                            "z_score": 4.82,
                            "ewma_score": 0.91,
                            "change_correlated": True,
                            "evidence_ids": ["ev-topo-1"],
                        }
                    ],
                    "evidence_items": [
                        {
                            "evidence_id": "ev-topo-1",
                            "kind": "topology",
                            "entity_id": "pg-primary-01",
                            "summary": "Upstream edge prod-core-00001 -> checkout-api -> pg-primary-01",
                            "score_contribution": 0.94,
                        }
                    ],
                },
            )
            return

        if path.startswith("/api/v1/incidents/") and method == "PATCH":
            inc_id = path.split("/")[-1]
            for inc in self.incidents:
                if inc["id"] == inc_id:
                    inc["status"] = body.get("status", inc["status"])
                    self._json(route, 200, inc)
                    return

        # Admin: resolution, audit logs, SSO
        if path == "/api/v1/resolution/candidates":
            self._json(
                route,
                200,
                {"candidates": self.candidates, "merge_links": self.merge_links},
            )
            return

        if path == "/api/v1/audit-logs":
            self._json(route, 200, {"logs": self.audit_logs})
            return

        if path in ("/api/v1/sso/providers", "/api/v1/enterprise/sso/providers"):
            self._json(route, 200, {"providers": self.sso_providers})
            return

        # Topology
        if path == "/api/v1/topology":
            self._json(
                route,
                200,
                {
                    "nodes": [
                        {
                            "id": "node-gw-01",
                            "label": "edge-gateway-01",
                            "entity_type": "gateway",
                            "external_id": "prod-core-00001",
                            "severity": "warning",
                            "incident_count": 1,
                        },
                        {
                            "id": "node-db-01",
                            "label": "pg-primary-01",
                            "entity_type": "database",
                            "external_id": "prod-core-00008",
                            "severity": "critical",
                            "incident_count": 1,
                        },
                    ],
                    "edges": [
                        {
                            "id": "edge-gw-db",
                            "source": "node-gw-01",
                            "target": "node-db-01",
                            "relationship_type": "depends_on",
                            "label": "depends_on",
                        }
                    ],
                    "incidents": [],
                },
            )
            return

        if path == "/api/v1/topology/cmdb-diff":
            self._json(
                route,
                200,
                {
                    "monitored_missing_from_cmdb": [],
                    "cmdb_unmonitored": [],
                    "matched_count": 1,
                },
            )
            return

        # Connections & Universal Telemetry Studio
        if path == "/api/v1/connections/sources":
            self._json(route, 200, {"sources": self.sources})
            return
        if path == "/api/v1/connections/connectors":
            self._json(route, 200, {"connectors": self.connectors})
            return
        if path == "/api/v1/connections/agents/enrollment-tokens":
            self._json(route, 200, {"tokens": self.enrollment_tokens})
            return
        if path == "/api/v1/connections/agents":
            self._json(route, 200, {"agents": self.enrolled_agents})
            return
        if path == "/api/v1/connections/ai-engine":
            self._json(route, 200, self.ai_engine)
            return
        if path == "/api/v1/telemetry/profiles/seed-presets" and method == "POST":
            self.profiles = self._preset_profiles()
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
            self._json(route, 200, {"profiles": self.profiles})
            return
        if path == "/api/v1/telemetry/targets":
            self._json(route, 200, {"targets": self.targets})
            return
        if path == "/api/v1/telemetry/json-endpoints":
            self._json(route, 200, {"endpoints": self.json_endpoints})
            return

        self._json(route, 200, {})


def run_e2e() -> None:
    ui_dir = Path(__file__).resolve().parents[1]
    proc = start_preview_server(ui_dir)
    backend = MockCriticalFlowsBackend()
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

            # Journey 1: SignInModal (API Bearer + MNC Demo)
            page.goto(f"{BASE_URL}/#/metrics", wait_until="networkidle")
            page.locator('[data-testid="app-shell"]').wait_for(state="visible")
            page.get_by_role("button", name="Dark", exact=True).click()

            page.get_by_role("button", name="Workspace authentication menu").click()
            page.get_by_role("menuitem", name="Workspace Authentication & SSO").click()
            sign_in = page.get_by_role("dialog", name="Workspace Authentication")
            sign_in.wait_for(state="visible")
            sign_in.get_by_role("tab", name="API Token").click()
            sign_in.get_by_label("Bearer Token").fill("hb_test_phase11_token_0001")
            sign_in.get_by_role("button", name="Apply Token").click()
            sign_in.wait_for(state="detached")

            page.get_by_role("button", name="Workspace authentication menu").click()
            page.get_by_role("menuitem", name="Workspace Authentication & SSO").click()
            sign_in.wait_for(state="visible")
            sign_in.get_by_role("tab", name="MNC Demo").click()
            sign_in.get_by_role("button", name="Enter MNC Pitch Demo").click()
            sign_in.wait_for(state="detached")
            assert (
                page.get_by_role("button", name="Pitch Demo", exact=True).get_attribute("aria-pressed")
                == "true"
            )
            page.get_by_role("button", name="Live", exact=True).click()
            assert (
                page.get_by_role("button", name="Live", exact=True).get_attribute("aria-pressed")
                == "true"
            )
            print("PASS Journey 1: SignInModal (API Token + MNC Demo -> Live)")

            # Journey 2: #/connections onboarding & Universal Telemetry dry-run test
            page.keyboard.press("Control+k")
            palette = page.get_by_role("dialog", name="Command palette")
            palette.wait_for(state="visible")
            search_input = page.get_by_role("combobox", name="Search commands")
            search_input.fill("Integrations Hub")
            search_input.press("Enter")
            palette.wait_for(state="detached")
            page.wait_for_function("() => window.location.hash === '#/connections'")
            page.get_by_role("heading", name="Guided Integrations, Discovery & Credential Hub").wait_for(
                state="visible"
            )

            page.get_by_role("tab", name="Universal Telemetry Studio").click()
            page.get_by_role("button", name="Seed 5 Built-In Presets").click()
            page.wait_for_function(
                """() => {
                    const sel = document.querySelector('select[aria-label="Mapping Profile"]');
                    return sel && sel.value === 'prof-redfish';
                }"""
            )
            page.get_by_role("button", name="Run Dry-Run Test").click()
            page.get_by_text("storage.volume.capacity_bytes").wait_for(state="visible")
            page.get_by_text("<= 128B per value").wait_for(state="visible")
            print("PASS Journey 2: #/connections Universal Telemetry Studio seed & dry-run")

            # Journey 3: #/metrics Visual Builder + PromQL Studio + Instant Table + Live Push
            page.goto(f"{BASE_URL}/#/metrics", wait_until="networkidle")
            page.get_by_label("Metric", exact=True).wait_for(state="visible")
            page.get_by_label("Aggregation", exact=True).select_option("avg")
            page.get_by_role("button", name="PromQL Studio").click()
            studio = page.locator('dialog[open][closedby="any"]')
            studio.wait_for(state="visible")
            studio.get_by_role("heading", name="PromQL Studio").wait_for(state="visible")
            studio.get_by_label("PromQL Expression").wait_for(state="visible")
            studio.get_by_role("button", name="Run Query").click()

            studio.get_by_role("button", name="Instant", exact=True).click()
            studio.get_by_role("button", name="Run Query").click()
            studio.get_by_role("button", name="Close", exact=True).last.click()
            studio.wait_for(state="detached")

            page.get_by_role("region", name="Instant PromQL Results").wait_for(state="visible")
            page.get_by_role("button", name="Range Chart", exact=True).click()
            page.get_by_role("button", name="ClickHouse", exact=True).click()
            page.get_by_role("button", name="Live Push", exact=True).click()
            assert (
                page.get_by_role("button", name="Live Push", exact=True).get_attribute("aria-pressed")
                == "true"
            )
            print("PASS Journey 3: #/metrics Visual Builder + PromQL Studio + Instant Table + Live Push")

            # Journey 4: #/hosts 10,000+ virtualized scroll & filter (in Pitch Demo mode)
            page.goto(f"{BASE_URL}/#/hosts", wait_until="networkidle")
            page.get_by_role("button", name="Pitch Demo", exact=True).click()
            page.get_by_text("Demo Fleet (10,000)").wait_for(state="visible")
            grid = page.locator('table[role="grid"][aria-rowcount="10000"]')
            grid.wait_for(state="visible")
            row_count_initial = grid.locator("tbody tr").count()
            assert 0 < row_count_initial < 80, f"Expected < 80 mounted rows, got {row_count_initial}"

            region = page.get_by_role("region", name="Discovered hosts")
            region.evaluate("el => { el.scrollTop = 4400; el.dispatchEvent(new Event('scroll')); }")
            page.wait_for_timeout(100)
            row_count_scrolled = grid.locator("tbody tr").count()
            assert 0 < row_count_scrolled < 80, f"Expected < 80 mounted rows after scroll, got {row_count_scrolled}"

            page.get_by_label("Filter hosts").fill("prod-core-00042")
            page.locator('table[role="grid"][aria-rowcount="1"]').wait_for(state="visible")
            page.get_by_text("prod-core-00042").first.wait_for(state="visible")
            page.get_by_label("Filter hosts").fill("")
            page.get_by_role("button", name="Live", exact=True).click()
            print("PASS Journey 4: #/hosts 10,000-row VirtualTable scroll & filter")

            # Journey 5: #/alerts -> #/incidents -> AiEvidenceDrawer
            page.goto(f"{BASE_URL}/#/alerts", wait_until="networkidle")
            page.get_by_role("heading", name="Create Alert Rule").wait_for(state="visible")
            page.get_by_text("High CPU Utilization").wait_for(state="visible")
            page.get_by_role("button", name="Preview").first.click()
            alert_drawer = page.locator('dialog[open][closedby="any"]')
            alert_drawer.wait_for(state="visible")
            page.keyboard.press("Escape")
            alert_drawer.wait_for(state="detached")

            page.goto(f"{BASE_URL}/#/incidents", wait_until="networkidle")
            page.get_by_text("Payment Gateway Latency Spike").wait_for(state="visible")
            page.get_by_role("button", name="AI Evidence").first.click()
            ai_drawer = page.locator('dialog[open][closedby="any"]')
            ai_drawer.wait_for(state="visible")
            ai_drawer.get_by_role("heading", name="AI Root Cause Evidence").wait_for(state="visible")
            ai_drawer.get_by_text("pg-primary-01").first.wait_for(state="visible")
            page.keyboard.press("Escape")
            ai_drawer.wait_for(state="detached")
            print("PASS Journey 5: #/alerts -> #/incidents -> AiEvidenceDrawer")

            # Journey 6: #/admin SLA cards + #/topology 2D Cytoscape default
            page.goto(f"{BASE_URL}/#/admin", wait_until="networkidle")
            sla_section = page.get_by_role("region", name="SLA & Capacity Reports")
            sla_section.wait_for(state="visible")
            assert sla_section.is_visible()

            page.goto(f"{BASE_URL}/#/topology", wait_until="networkidle")
            page.locator("canvas").first.wait_for(state="visible")
            print("PASS Journey 6: #/admin SLA cards + #/topology 2D Cytoscape default")

            # Theme & responsive viewport checks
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
            print("PASS Theme & Viewport Gate: Dark/Light + 0 horizontal overflow (1440x900 & 375x812)")

            # Air-Gap & Console/Page Error Gate
            assert len(woff2_200_urls) >= 1, "Expected at least one local .woff2 font response with HTTP 200"
            assert len(external_requests) == 0, f"Unexpected external requests: {external_requests}"
            assert len(console_errors) == 0, f"Console errors observed: {console_errors}"
            assert len(page_errors) == 0, f"Page errors observed: {page_errors}"
            print(
                f"PASS Air-Gap & Error Gate (woff2_200={len(woff2_200_urls)}, external=0, errors=0)"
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
