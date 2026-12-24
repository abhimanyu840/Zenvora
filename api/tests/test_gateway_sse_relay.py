"""Unit tests for authenticated API -> Gateway SSE live stream relay (B-2)."""

from __future__ import annotations

import asyncio
import hmac
import http.server
import json
import threading
from types import SimpleNamespace
from typing import Any

import httpx
import pytest

from app.routers.metrics import _relay_gateway_live_stream


class _FakeGatewaySSE:
    """Minimal loopback HTTP server simulating gateway /v1/live/stream auth."""

    def __init__(self, expected_key: str) -> None:
        self.expected_key = expected_key
        outer = self

        class _Handler(http.server.BaseHTTPRequestHandler):
            def address_string(self) -> str:
                return self.client_address[0]

            def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
                return

            def do_GET(self) -> None:
                if not self.path.startswith("/v1/live/stream"):
                    self.send_response(404)
                    self.end_headers()
                    return
                provided = self.headers.get("X-Internal-Live-Key", "")
                if not outer.expected_key or not hmac.compare_digest(provided, outer.expected_key):
                    self.send_response(401)
                    self.end_headers()
                    return
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream")
                self.end_headers()
                payload = json.dumps({
                    "tenant_id": "00000000-0000-0000-0000-000000000001",
                    "host_id": "pilot-linux-01",
                    "metric_name": "system.cpu.utilization",
                    "value": 0.42,
                    "timestamp": "2026-12-24T00:00:00Z",
                })
                self.wfile.write(f"event: sample\ndata: {payload}\n\n".encode())
                self.wfile.flush()

        self._server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), _Handler)
        self.url = f"http://127.0.0.1:{self._server.server_address[1]}"
        self._thread = threading.Thread(target=self._server.serve_forever, daemon=True)

    def start(self) -> _FakeGatewaySSE:
        self._thread.start()
        return self

    def stop(self) -> None:
        self._server.shutdown()
        self._server.server_close()
        self._thread.join(timeout=2.0)


class _FakeRequest:
    def __init__(self, base_url: str, internal_key: str) -> None:
        self.app = SimpleNamespace(
            state=SimpleNamespace(
                settings=SimpleNamespace(
                    gateway_live_url=base_url,
                    gateway_live_internal_key=internal_key,
                )
            )
        )
        self.headers: dict[str, str] = {}

    async def is_disconnected(self) -> bool:
        return False


def test_relay_gateway_live_stream_accepts_valid_internal_key() -> None:
    gw = _FakeGatewaySSE("shared-live-key-123").start()
    try:
        req = _FakeRequest(gw.url, "shared-live-key-123")

        async def _collect() -> list[Any]:
            return [
                evt
                async for evt in _relay_gateway_live_stream(
                    req,  # type: ignore[arg-type]
                    "00000000-0000-0000-0000-000000000001",
                    "system.cpu.utilization",
                    "pilot-linux-01",
                )
            ]

        events = asyncio.run(_collect())
        assert len(events) == 1
        assert events[0].event == "sample"
        assert events[0].id == "2026-12-24T00:00:00Z"
    finally:
        gw.stop()


def test_relay_gateway_live_stream_rejects_wrong_internal_key() -> None:
    gw = _FakeGatewaySSE("shared-live-key-123").start()
    try:
        req = _FakeRequest(gw.url, "wrong-key")

        async def _collect() -> list[Any]:
            return [
                evt
                async for evt in _relay_gateway_live_stream(
                    req,  # type: ignore[arg-type]
                    "00000000-0000-0000-0000-000000000001",
                    "system.cpu.utilization",
                    None,
                )
            ]

        with pytest.raises(httpx.HTTPStatusError) as exc_info:
            asyncio.run(_collect())
        assert exc_info.value.response.status_code == 401
    finally:
        gw.stop()
