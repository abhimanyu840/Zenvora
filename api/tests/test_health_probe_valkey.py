"""Unit tests for Valkey RESP2 AUTH handling in health_probe and /readyz."""

from __future__ import annotations

import asyncio
import socket
import threading
from typing import Any
from uuid import UUID

import pytest
from fastapi.testclient import TestClient

from app.config import Settings, _parse_valkey_endpoint
from app.main import create_app
from app.services.health_probe import clear_health_cache, probe_system_health


class _FakeValkeyServer:
    """Minimal loopback RESP2 server implementing AUTH and PING."""

    def __init__(self, required_password: str = "") -> None:
        self.required_password = required_password
        self._sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        self._sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        self._sock.bind(("127.0.0.1", 0))
        self._sock.listen(16)
        self._sock.settimeout(0.2)
        self.host, self.port = self._sock.getsockname()
        self._stop = threading.Event()
        self._thread = threading.Thread(target=self._serve, daemon=True)

    def start(self) -> _FakeValkeyServer:
        self._thread.start()
        return self

    def stop(self) -> None:
        self._stop.set()
        self._thread.join(timeout=2.0)
        self._sock.close()

    def _read_resp_array(self, buf: bytearray, conn: socket.socket) -> list[str] | None:
        while True:
            if buf.startswith(b"*"):
                nl = buf.find(b"\r\n")
                if nl != -1:
                    argc = int(buf[1:nl])
                    pos = nl + 2
                    args: list[str] = []
                    complete = True
                    for _ in range(argc):
                        if pos >= len(buf) or buf[pos : pos + 1] != b"$":
                            complete = False
                            break
                        len_nl = buf.find(b"\r\n", pos)
                        if len_nl == -1:
                            complete = False
                            break
                        blen = int(buf[pos + 1 : len_nl])
                        start = len_nl + 2
                        end = start + blen
                        if end + 2 > len(buf):
                            complete = False
                            break
                        args.append(buf[start:end].decode("utf-8"))
                        pos = end + 2
                    if complete:
                        del buf[:pos]
                        return args
            chunk = conn.recv(4096)
            if not chunk:
                return None
            buf.extend(chunk)

    def _handle(self, conn: socket.socket) -> None:
        with conn:
            conn.settimeout(1.0)
            authed = not self.required_password
            buf = bytearray()
            while not self._stop.is_set():
                try:
                    cmd = self._read_resp_array(buf, conn)
                except OSError:
                    return
                if not cmd:
                    return
                op = cmd[0].upper()
                if op == "AUTH":
                    pw = cmd[1] if len(cmd) > 1 else ""
                    if self.required_password and pw == self.required_password:
                        authed = True
                        conn.sendall(b"+OK\r\n")
                    else:
                        conn.sendall(b"-WRONGPASS invalid username-password pair\r\n")
                elif op == "PING":
                    if not authed:
                        conn.sendall(b"-NOAUTH Authentication required.\r\n")
                    else:
                        conn.sendall(b"+PONG\r\n")
                else:
                    conn.sendall(b"-ERR unknown command\r\n")

    def _serve(self) -> None:
        while not self._stop.is_set():
            try:
                conn, _ = self._sock.accept()
            except TimeoutError:
                continue
            except OSError:
                return
            t = threading.Thread(target=self._handle, args=(conn,), daemon=True)
            t.start()


@pytest.fixture()
def settings_base() -> Settings:
    return Settings(
        pg_app_dsn="postgresql://u:p@127.0.0.1:5432/zenvora",
        ch_host="127.0.0.1",
        ch_port=8123,
        ch_user="default",
        ch_password="pw",
        ch_db="zenvora",
        cors_origins=["http://localhost:5173"],
    )


def test_parse_valkey_endpoint_extracts_password(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("ZENVORA_VALKEY_URL", "redis://:s3cr3t@valkey.internal:6380/0")
    monkeypatch.delenv("ZENVORA_VALKEY_PASSWORD", raising=False)
    assert _parse_valkey_endpoint() == ("valkey.internal", 6380, "s3cr3t")

    monkeypatch.setenv("ZENVORA_VALKEY_URL", "redis://valkey.internal:6379/0")
    monkeypatch.setenv("ZENVORA_VALKEY_PASSWORD", "env-pw")
    assert _parse_valkey_endpoint() == ("valkey.internal", 6379, "env-pw")


def test_probe_system_health_valkey_auth_modes(
    settings_base: Settings,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    clear_health_cache()

    # Fake PG/CH succeed so only Valkey varies.
    class _FakeCursor:
        def __enter__(self) -> _FakeCursor:
            return self

        def __exit__(self, *_: Any) -> None:
            return None

        def execute(self, *_: Any) -> None:
            return None

    class _FakeConn:
        def __enter__(self) -> _FakeConn:
            return self

        def __exit__(self, *_: Any) -> None:
            return None

        def cursor(self) -> _FakeCursor:
            return _FakeCursor()

    class _FakeCH:
        def command(self, *_: Any) -> int:
            return 1

        def close(self) -> None:
            return None

    monkeypatch.setattr(
        "app.services.health_probe.psycopg.Connection.connect",
        lambda *a, **k: _FakeConn(),
    )
    monkeypatch.setattr(
        "app.services.health_probe.clickhouse_connect.get_client",
        lambda **k: _FakeCH(),
    )

    tid = UUID("00000000-0000-0000-0000-000000000001")

    # (a) Unauthenticated server + empty password -> healthy
    open_srv = _FakeValkeyServer("").start()
    try:
        s = Settings(
            **{
                **settings_base.__dict__,
                "valkey_host": open_srv.host,
                "valkey_port": open_srv.port,
                "valkey_password": "",
            }
        )
        res = asyncio.run(probe_system_health(tid, s, store=None, ttl_seconds=0.0))
        assert res["components"]["valkey"]["status"] == "healthy"
    finally:
        open_srv.stop()

    # (b) Auth server + matching password -> healthy
    auth_srv = _FakeValkeyServer("top-secret-valkey-pw").start()
    try:
        s_ok = Settings(
            **{
                **settings_base.__dict__,
                "valkey_host": auth_srv.host,
                "valkey_port": auth_srv.port,
                "valkey_password": "top-secret-valkey-pw",
            }
        )
        res_ok = asyncio.run(probe_system_health(tid, s_ok, store=None, ttl_seconds=0.0))
        assert res_ok["components"]["valkey"]["status"] == "healthy"

        # (c) Auth server + wrong password -> degraded, secret not leaked
        s_bad = Settings(
            **{
                **settings_base.__dict__,
                "valkey_host": auth_srv.host,
                "valkey_port": auth_srv.port,
                "valkey_password": "wrong-password-leak-check",
            }
        )
        res_bad = asyncio.run(probe_system_health(tid, s_bad, store=None, ttl_seconds=0.0))
        assert res_bad["components"]["valkey"]["status"] == "degraded"
        assert "wrong-password-leak-check" not in str(res_bad)

        # (d) Auth server + empty password -> degraded (-NOAUTH)
        s_none = Settings(
            **{
                **settings_base.__dict__,
                "valkey_host": auth_srv.host,
                "valkey_port": auth_srv.port,
                "valkey_password": "",
            }
        )
        res_none = asyncio.run(probe_system_health(tid, s_none, store=None, ttl_seconds=0.0))
        assert res_none["components"]["valkey"]["status"] == "degraded"
    finally:
        auth_srv.stop()


def test_readyz_endpoint_uses_valkey_auth(
    settings_base: Settings,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    class _FakeCursor:
        def __enter__(self) -> _FakeCursor:
            return self

        def __exit__(self, *_: Any) -> None:
            return None

        def execute(self, *_: Any) -> None:
            return None

    class _FakeConn:
        def __enter__(self) -> _FakeConn:
            return self

        def __exit__(self, *_: Any) -> None:
            return None

        def cursor(self) -> _FakeCursor:
            return _FakeCursor()

    class _FakeCH:
        def command(self, *_: Any) -> int:
            return 1

        def close(self) -> None:
            return None

    monkeypatch.setattr("app.main.psycopg.connect", lambda *a, **k: _FakeConn())
    monkeypatch.setattr("app.main.clickhouse_connect.get_client", lambda **k: _FakeCH())

    auth_srv = _FakeValkeyServer("readyz-secret").start()
    try:
        app_ok = create_app(
            Settings(
                **{
                    **settings_base.__dict__,
                    "valkey_host": auth_srv.host,
                    "valkey_port": auth_srv.port,
                    "valkey_password": "readyz-secret",
                }
            )
        )
        with TestClient(app_ok) as client:
            r = client.get("/readyz")
            assert r.status_code == 200
            assert r.json() == {"status": "ready"}

        app_bad = create_app(
            Settings(
                **{
                    **settings_base.__dict__,
                    "valkey_host": auth_srv.host,
                    "valkey_port": auth_srv.port,
                    "valkey_password": "bad",
                }
            )
        )
        with TestClient(app_bad) as client:
            r = client.get("/readyz")
            assert r.status_code == 503
            assert r.json() == {"status": "not_ready", "failing": ["valkey"]}

        app_noauth = create_app(
            Settings(
                **{
                    **settings_base.__dict__,
                    "valkey_host": auth_srv.host,
                    "valkey_port": auth_srv.port,
                    "valkey_password": "",
                }
            )
        )
        with TestClient(app_noauth) as client:
            r = client.get("/readyz")
            assert r.status_code == 503
            assert r.json() == {"status": "not_ready", "failing": ["valkey"]}
    finally:
        auth_srv.stop()
