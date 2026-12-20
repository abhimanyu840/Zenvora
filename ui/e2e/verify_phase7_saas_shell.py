"""Phase 7 Playwright E2E verifier for Zenvora Charcoal SaaS shell & auth."""

from __future__ import annotations

import json
import os
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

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


def handle_api_route(route: Route) -> None:
    url = route.request.url
    if "/api/v1/metrics/query" in url:
        route.fulfill(
            status=200,
            content_type="application/json",
            body=json.dumps(
                {
                    "points": [
                        {
                            "timestamp": "2026-12-05T08:00:00Z",
                            "value": 42.5,
                            "host_id": "dev-host-01",
                            "metric_name": "system.cpu.utilization",
                            "unit": "%",
                        }
                    ]
                }
            ),
        )
        return

    if "/api/v1/metrics/stream" in url:
        route.fulfill(
            status=200,
            content_type="text/event-stream",
            body=(
                "event: sample\n"
                'data: {"timestamp":"2026-12-05T08:01:00Z","value":44.2,'
                '"host_id":"dev-host-01","metric_name":"system.cpu.utilization","unit":"%"}\n\n'
            ),
        )
        return

    if "/api/v1/hosts" in url:
        route.fulfill(
            status=200,
            content_type="application/json",
            body=json.dumps(
                {
                    "hosts": [
                        {
                            "host_id": "edge-node-02",
                            "last_seen": "2026-12-05T10:00:00Z",
                            "metric_count": 420,
                            "status": "online",
                        }
                    ]
                }
            ),
        )
        return

    if "/api/v1/enterprise/sso/providers" in url:
        route.fulfill(
            status=200,
            content_type="application/json",
            body=json.dumps(
                {
                    "providers": [
                        {
                            "id": "okta-enterprise",
                            "name": "Okta Enterprise",
                            "protocol": "oidc",
                            "issuer": "sso.corp.internal/okta",
                        }
                    ]
                }
            ),
        )
        return

    if "/api/v1/enterprise/sso/saml/exchange" in url:
        route.fulfill(
            status=200,
            content_type="application/json",
            body=json.dumps(
                {
                    "authenticated": True,
                    "tenant_id": "default",
                    "role": "admin",
                    "auth_method": "saml",
                }
            ),
        )
        return

    route.fulfill(status=200, content_type="application/json", body="{}")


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


def wait_for_rail_width(page: Page, expected_width: float, timeout_sec: float = 2.0) -> float:
    rail = page.locator('aside[aria-label="Workspace navigation rail"]')
    deadline = time.monotonic() + timeout_sec
    last_width = -1.0
    while time.monotonic() < deadline:
        box = rail.bounding_box()
        if box is not None:
            last_width = box["width"]
            if abs(last_width - expected_width) <= 2.0:
                return last_width
        time.sleep(0.05)
    raise AssertionError(f"Rail width did not settle to {expected_width}px (last={last_width}px)")


def run_e2e() -> None:
    ui_dir = Path(__file__).resolve().parents[1]
    proc = start_preview_server(ui_dir)
    external_requests: list[str] = []
    woff2_200_urls: set[str] = set()
    console_errors: list[str] = []
    page_errors: list[str] = []

    try:
        wait_for_server(BASE_URL)
        with sync_playwright() as pw:
            browser = pw.chromium.launch(headless=True)
            context = browser.new_context(viewport={"width": 1440, "height": 900})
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
            page.route("**/api/v1/**", handle_api_route)

            # Case 1: Desktop (1440x900) & Laptop (1280x800) theme + rail collapse
            for vp in ({"width": 1440, "height": 900}, {"width": 1280, "height": 800}):
                page.set_viewport_size(vp)
                page.goto(f"{BASE_URL}/#/metrics", wait_until="networkidle")
                page.locator('[data-testid="app-shell"]').wait_for(state="visible")
                page.locator('[data-testid="metric-chart"]').wait_for(state="visible")

                # Reset to dark & expanded if needed
                page.get_by_role("button", name="Dark", exact=True).click()
                assert page.locator('[data-testid="app-shell"]').get_attribute("data-theme") == "dark"
                assert_canvas_bg(page, "rgb(18, 20, 23)", f"Charcoal Dark {vp['width']}x{vp['height']}")

                rail = page.locator('aside[aria-label="Workspace navigation rail"]')
                if rail.get_attribute("data-collapsed") == "true":
                    page.get_by_role("button", name="Toggle navigation rail").click()
                wait_for_rail_width(page, 240.0)
                assert_no_horizontal_overflow(page, f"Desktop expanded {vp['width']}x{vp['height']}")

                page.get_by_role("button", name="Toggle navigation rail").click()
                wait_for_rail_width(page, 64.0)
                assert rail.get_attribute("data-collapsed") == "true"
                assert_no_horizontal_overflow(page, f"Desktop collapsed {vp['width']}x{vp['height']}")

                page.get_by_role("button", name="Toggle navigation rail").click()
                wait_for_rail_width(page, 240.0)

                page.get_by_role("button", name="Light", exact=True).click()
                assert page.locator('[data-testid="app-shell"]').get_attribute("data-theme") == "light"
                assert_canvas_bg(page, "rgb(245, 246, 248)", f"Alabaster Light {vp['width']}x{vp['height']}")
                page.get_by_role("button", name="Dark", exact=True).click()
            print("PASS Case 1: Desktop 1440x900 & Laptop 1280x800 theme + rail collapse")

            # Case 2: Mobile (375x812) hidden desktop rail & mobile Drawer nav
            page.set_viewport_size({"width": 375, "height": 812})
            page.goto(f"{BASE_URL}/#/metrics", wait_until="networkidle")
            rail = page.locator('aside[aria-label="Workspace navigation rail"]')
            if rail.is_visible():
                raise AssertionError("Desktop navigation rail should be hidden at 375x812")
            assert_no_horizontal_overflow(page, "Mobile 375x812 initial")

            menu_btn = page.get_by_role("button", name="Open navigation menu")
            menu_btn.wait_for(state="visible")
            menu_btn.click()

            drawer = page.locator("dialog[open]")
            drawer.wait_for(state="visible")
            assert "Zenvora Navigation" in drawer.inner_text()
            assert_no_horizontal_overflow(page, "Mobile 375x812 with Drawer open")
            drawer.get_by_role("button", name="Close").click()
            drawer.wait_for(state="detached")
            print("PASS Case 2: Mobile 375x812 Drawer navigation & zero overflow")

            # Case 3: Command Palette (Ctrl+K, Escape, backdrop click, Arrow/Enter -> #/hosts)
            page.set_viewport_size({"width": 1440, "height": 900})
            page.goto(f"{BASE_URL}/#/metrics", wait_until="networkidle")
            page.keyboard.press("Control+k")
            palette = page.get_by_role("dialog", name="Command palette")
            palette.wait_for(state="visible")

            page.keyboard.press("Escape")
            palette.wait_for(state="detached")
            page.evaluate("() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))")

            page.keyboard.press("Control+k")
            palette.wait_for(state="visible")
            # Click backdrop outside centered 560px dialog
            page.mouse.click(12, 12)
            palette.wait_for(state="detached")
            page.evaluate("() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))")

            page.keyboard.press("Control+k")
            palette.wait_for(state="visible")
            search_input = page.get_by_role("combobox", name="Search commands")
            # Move down 4 rows from Command Center -> Service Topology -> Problems & RCA -> Alert Policies -> Monitored Estate
            for _ in range(4):
                search_input.press("ArrowDown")
            search_input.press("Enter")
            palette.wait_for(state="detached")
            page.wait_for_function("() => window.location.hash === '#/hosts'")
            page.get_by_text("edge-node-02").wait_for(state="visible")
            print("PASS Case 3: Command Palette Ctrl+K, Escape, backdrop dismiss, Arrow/Enter -> #/hosts")

            # Case 4: SignInModal & localStorage persistence across reload
            page.goto(f"{BASE_URL}/#/metrics", wait_until="networkidle")
            page.get_by_role("button", name="Light", exact=True).click()
            page.get_by_role("button", name="Toggle navigation rail").click()
            wait_for_rail_width(page, 64.0)

            tenant_trigger = page.get_by_role("button", name="Switch tenant workspace")
            tenant_trigger.click()
            page.get_by_role("menuitem", name="EMEA Core Banking").click()

            auth_menu_trigger = page.get_by_role("button", name="Workspace authentication menu")
            auth_menu_trigger.click()
            page.get_by_role("menuitem", name="Workspace Authentication & SSO").click()

            sign_in_dialog = page.get_by_role("dialog", name="Workspace Authentication")
            sign_in_dialog.wait_for(state="visible")
            sign_in_dialog.get_by_role("tab", name="API Token").click()
            sign_in_dialog.get_by_label("Bearer Token").fill("hb_test_e2e_token_0001")
            sign_in_dialog.get_by_role("button", name="Apply Token").click()
            sign_in_dialog.wait_for(state="detached")

            # Reopen and activate MNC Demo
            auth_menu_trigger.click()
            page.get_by_role("menuitem", name="Workspace Authentication & SSO").click()
            sign_in_dialog.wait_for(state="visible")
            sign_in_dialog.get_by_role("tab", name="MNC Demo").click()
            sign_in_dialog.get_by_role("button", name="Enter MNC Pitch Demo").click()
            sign_in_dialog.wait_for(state="detached")

            stored = page.evaluate(
                """() => ({
                    theme: window.localStorage.getItem('zenvora.themeMode'),
                    rail: window.localStorage.getItem('zenvora.railCollapsed'),
                    tenant: window.localStorage.getItem('zenvora.activeTenantId'),
                    dataMode: window.localStorage.getItem('zenvora.dataMode'),
                    rawAll: JSON.stringify(window.localStorage)
                })"""
            )
            assert stored["theme"] == "light", stored
            assert stored["rail"] == "true", stored
            assert stored["tenant"] == "emea-core", stored
            assert stored["dataMode"] == "demo", stored
            assert "hb_test_e2e_token_0001" not in stored["rawAll"], "Token leaked to localStorage!"

            page.reload(wait_until="networkidle")
            shell = page.locator('[data-testid="app-shell"]')
            shell.wait_for(state="visible")
            assert shell.get_attribute("data-theme") == "light"
            assert_canvas_bg(page, "rgb(245, 246, 248)", "Alabaster Light after reload")
            assert page.locator('aside[aria-label="Workspace navigation rail"]').get_attribute("data-collapsed") == "true"
            assert "EMEA Core Banking" in page.get_by_role("button", name="Switch tenant workspace").inner_text()
            assert page.get_by_role("button", name="Pitch Demo", exact=True).get_attribute("aria-pressed") == "true"
            print("PASS Case 4: SignInModal token/demo & localStorage persistence across reload")

            # Case 5: Air-Gap & Console Gate on /#/metrics
            page.evaluate("() => window.localStorage.clear()")
            page.goto(f"{BASE_URL}/#/metrics", wait_until="networkidle")
            page.locator('[data-testid="metric-chart"]').wait_for(state="visible")
            assert len(woff2_200_urls) >= 1, "Expected at least one local .woff2 font response with HTTP 200"
            assert len(external_requests) == 0, f"Unexpected external requests: {external_requests}"
            assert len(console_errors) == 0, f"Console errors observed: {console_errors}"
            assert len(page_errors) == 0, f"Page errors observed: {page_errors}"
            print(f"PASS Case 5: Air-Gap & Console Gate (woff2_200={len(woff2_200_urls)}, external=0, errors=0)")

            # Case 6: Split Login Page (#/login) at 1440x900 and 375x812
            for vp in ({"width": 1440, "height": 900}, {"width": 375, "height": 812}):
                page.set_viewport_size(vp)
                page.goto(f"{BASE_URL}/#/login", wait_until="networkidle")
                page.locator('[data-testid="login-page"]').wait_for(state="visible")
                for stat in ("10,000+", "500k", "100%"):
                    page.get_by_text(stat, exact=True).wait_for(state="visible")
                page.get_by_role("tab", name="OIDC SSO").click()
                page.get_by_role("button", name="Continue with SSO").wait_for(state="visible")
                page.get_by_role("tab", name="SAML 2.0").click()
                page.get_by_role("button", name="Continue with SAML 2.0").wait_for(state="visible")
                page.get_by_role("tab", name="API token").click()
                page.get_by_role("button", name="Sign in with API token").wait_for(state="visible")
                assert_no_horizontal_overflow(page, f"LoginPage {vp['width']}x{vp['height']}")

            page.get_by_role("button", name="Enter pitch demo").click()
            page.wait_for_function("() => window.location.hash === '#/metrics'")
            assert page.get_by_role("button", name="Pitch Demo", exact=True).get_attribute("aria-pressed") == "true"
            assert len(external_requests) == 0, f"Unexpected external requests: {external_requests}"
            assert len(console_errors) == 0, f"Console errors observed: {console_errors}"
            assert len(page_errors) == 0, f"Page errors observed: {page_errors}"
            print("PASS Case 6: Split Login Page #/login (1440x900 & 375x812) + Enter pitch demo")

            browser.close()
    finally:
        stop_preview_server(proc)


if __name__ == "__main__":
    try:
        run_e2e()
    except Exception as exc:
        print(f"FAIL: {exc}", file=sys.stderr)
        sys.exit(1)
