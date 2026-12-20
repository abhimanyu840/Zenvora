"""Local mock ManageEngine ServiceDesk Plus v3 REST server for tests and E2E."""

from __future__ import annotations

import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any
from urllib.parse import parse_qs, urlparse

DEFAULT_SDP_ASSETS: list[dict[str, Any]] = [
    {
        "id": "101",
        "name": "web-01.prod.internal",
        "asset_tag": "AST-0101",
        "product_type": {"name": "Server"},
        "ip_address": "10.20.1.10",
        "serial_number": "SN-WEB-01",
        "state": {"name": "In Use"},
    },
    {
        "id": "102",
        "name": "core-sw-01.net.internal",
        "asset_tag": "AST-0102",
        "product_type": {"name": "Switch"},
        "ip_address": "10.20.5.1",
        "serial_number": "SN-SW-01",
        "state": {"name": "In Use"},
    },
]

DEFAULT_SDP_CIS: list[dict[str, Any]] = [
    {
        "id": "201",
        "name": "payments-api.prod.internal",
        "ci_type": {"name": "Service"},
        "ci_attributes": {"fqdn": "payments-api.prod.internal", "ip_address": "10.20.2.15"},
    }
]

DEFAULT_SDP_REQUESTS: list[dict[str, Any]] = [
    {
        "id": "3001",
        "subject": "High CPU utilization on web-01.prod.internal",
        "priority": {"name": "High"},
        "status": {"name": "Open"},
        "created_time": {"value": "1764936000000"},
        "assets": [{"id": "101", "name": "web-01.prod.internal"}],
    }
]


class MockServiceDeskPlusServer:
    """In-process ThreadingHTTPServer serving ServiceDesk Plus v3 REST endpoints."""

    def __init__(
        self,
        *,
        host: str = "127.0.0.1",
        port: int = 0,
        assets: list[dict[str, Any]] | None = None,
        cis: list[dict[str, Any]] | None = None,
        requests: list[dict[str, Any]] | None = None,
    ) -> None:
        self._host = host
        self._port = port
        self.assets = list(assets) if assets is not None else list(DEFAULT_SDP_ASSETS)
        self.cis = list(cis) if cis is not None else list(DEFAULT_SDP_CIS)
        self.requests = list(requests) if requests is not None else list(DEFAULT_SDP_REQUESTS)
        self._server: ThreadingHTTPServer | None = None
        self._thread: threading.Thread | None = None

    @property
    def base_url(self) -> str:
        if self._server is None:
            raise RuntimeError("MockServiceDeskPlusServer is not started")
        addr, port = self._server.server_address[:2]
        return f"http://{addr}:{port}"

    def start(self) -> MockServiceDeskPlusServer:
        parent = self

        class _Handler(BaseHTTPRequestHandler):
            def address_string(self) -> str:
                # Bypass Windows reverse-DNS lookup on 127.0.0.1.
                return self.client_address[0]

            def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
                return

            def do_GET(self) -> None:  # noqa: N802
                parsed = urlparse(self.path)
                qs = parse_qs(parsed.query)
                row_count = 100
                start_index = 1
                raw_input = qs.get("input_data", [None])[0]
                if raw_input:
                    try:
                        parsed_input = json.loads(raw_input)
                        list_info = parsed_input.get("list_info", {})
                        row_count = int(list_info.get("row_count", row_count))
                        start_index = int(list_info.get("start_index", start_index))
                    except (ValueError, TypeError):
                        pass

                offset = max(0, start_index - 1)
                if parsed.path == "/api/v3/assets":
                    key = "assets"
                    source = parent.assets
                elif parsed.path == "/api/v3/cmdb/ci":
                    key = "cis"
                    source = parent.cis
                elif parsed.path == "/api/v3/requests":
                    key = "requests"
                    source = parent.requests
                else:
                    self._send_json(
                        404,
                        {"response_status": [{"status_code": 4004, "status": "failed"}]},
                    )
                    return

                chunk = source[offset : offset + row_count]
                has_more = (offset + len(chunk)) < len(source)
                self._send_json(
                    200,
                    {
                        "response_status": [{"status_code": 2000, "status": "success"}],
                        "list_info": {
                            "has_more_rows": has_more,
                            "total_count": len(source),
                            "start_index": start_index,
                            "row_count": len(chunk),
                        },
                        key: chunk,
                    },
                )

            def _send_json(self, status: int, body: dict[str, Any]) -> None:
                raw = json.dumps(body).encode("utf-8")
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)

        self._server = ThreadingHTTPServer((self._host, self._port), _Handler)
        self._thread = threading.Thread(target=self._server.serve_forever, daemon=True)
        self._thread.start()
        return self

    def stop(self) -> None:
        if self._server is not None:
            self._server.shutdown()
            self._server.server_close()
            self._server = None
        if self._thread is not None:
            self._thread.join(timeout=2.0)
            self._thread = None

    def __enter__(self) -> MockServiceDeskPlusServer:
        return self.start()

    def __exit__(self, exc_type: Any, exc: Any, tb: Any) -> None:
        self.stop()
