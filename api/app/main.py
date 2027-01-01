"""Zenvora FastAPI control-plane entrypoint."""

from __future__ import annotations

import asyncio
import logging
from contextlib import asynccontextmanager
from pathlib import Path
from uuid import uuid4

import clickhouse_connect
import psycopg
from fastapi import FastAPI, Request, Response
from fastapi.encoders import jsonable_encoder
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from prometheus_client import CONTENT_TYPE_LATEST, generate_latest

from app.config import Settings, get_settings
from app.routers import admin as admin_router
from app.routers import alerts as alerts_router
from app.routers import authority as authority_router
from app.routers import autodiscovery as autodiscovery_router
from app.routers import connections as connections_router
from app.routers import connectors_manifests as connectors_manifests_router
from app.routers import correlation_policies as correlation_policies_router
from app.routers import dashboards as dashboards_router
from app.routers import enterprise as enterprise_router
from app.routers import finops as finops_router
from app.routers import flows as flows_router
from app.routers import hosts as hosts_router
from app.routers import incidents as incidents_router
from app.routers import logs as logs_router
from app.routers import metrics as metrics_router
from app.routers import overview as overview_router
from app.routers import profile_packs as profile_packs_router
from app.routers import promql as promql_router
from app.routers import rca as rca_router
from app.routers import reconciliation as reconciliation_router
from app.routers import remediation as remediation_router
from app.routers import resolution as resolution_router
from app.routers import saas_completeness as saas_completeness_router
from app.routers import service_health as service_health_router
from app.routers import sources_freshness as sources_freshness_router
from app.routers import storage_inventory as storage_inventory_router
from app.routers import storage_sources as storage_sources_router
from app.routers import telemetry_profiles as telemetry_profiles_router
from app.routers import topology as topology_router
from app.routers import traces as traces_router
from app.routers import webhooks_alerts as webhooks_alerts_router
from app.schema_compat import check_schema_compatibility, should_skip_schema_check


def create_app(settings: Settings | None = None) -> FastAPI:
    cfg = settings or get_settings()

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        if not should_skip_schema_check():
            await asyncio.to_thread(
                check_schema_compatibility,
                cfg.pg_app_dsn,
                cfg.ch_host,
                ch_port=cfg.ch_port,
                ch_user=cfg.ch_user,
                ch_password=cfg.ch_password,
                ch_db=cfg.ch_db,
            )
        yield

    app = FastAPI(title="Zenvora Control Plane", version="0.1.0", lifespan=lifespan)
    app.state.settings = cfg
    app.state.sse_poll_interval_seconds = cfg.sse_poll_interval_seconds

    app.add_middleware(
        CORSMiddleware,
        allow_origins=cfg.cors_origins,
        allow_credentials=True,
        allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
        allow_headers=[
            "Authorization",
            "Content-Type",
            "X-SAML-Assertion",
            "X-Kiosk-Token",
            "X-Tenant-ID",
        ],
    )

    app.include_router(metrics_router.router)
    app.include_router(promql_router.router)
    app.include_router(logs_router.router)
    app.include_router(traces_router.router)
    app.include_router(hosts_router.router)
    app.include_router(alerts_router.router)
    app.include_router(incidents_router.router)
    app.include_router(topology_router.router)
    app.include_router(rca_router.router)
    app.include_router(resolution_router.router)
    app.include_router(enterprise_router.router)
    app.include_router(telemetry_profiles_router.router)
    app.include_router(profile_packs_router.router)
    app.include_router(autodiscovery_router.router)
    app.include_router(connections_router.router)
    app.include_router(overview_router.router)
    app.include_router(admin_router.router)
    app.include_router(dashboards_router.router)
    app.include_router(service_health_router.router)
    app.include_router(sources_freshness_router.router)
    app.include_router(saas_completeness_router.router)
    app.include_router(storage_sources_router.router)
    app.include_router(storage_inventory_router.router)
    app.include_router(flows_router.router)
    app.include_router(webhooks_alerts_router.router)
    app.include_router(correlation_policies_router.router)
    app.include_router(connectors_manifests_router.router)
    app.include_router(authority_router.router)
    app.include_router(reconciliation_router.router)
    app.include_router(remediation_router.router)
    app.include_router(finops_router.router)

    if cfg.agent_dist_dir and Path(cfg.agent_dist_dir).is_dir():
        app.mount(
            "/api/v1/agent-dist",
            StaticFiles(directory=cfg.agent_dist_dir),
            name="agent-dist",
        )

    @app.middleware("http")
    async def request_id_middleware(request: Request, call_next):
        req_id = request.headers.get("X-Request-ID") or str(uuid4())
        request.state.request_id = req_id
        response = await call_next(request)
        response.headers["X-Request-ID"] = req_id
        return response

    @app.exception_handler(RequestValidationError)
    async def validation_error_handler(
        request: Request, exc: RequestValidationError
    ) -> JSONResponse:
        sanitized = []
        sensitive_markers = ("secret", "token", "csr_pem")
        for err in exc.errors():
            clean = {k: v for k, v in err.items() if k != "input"}
            loc_str = str(err.get("loc", "")).lower()
            if not any(m in loc_str for m in sensitive_markers) and "input" in err:
                clean["input"] = err["input"]
            sanitized.append(clean)
        return JSONResponse(status_code=422, content={"detail": jsonable_encoder(sanitized)})

    @app.exception_handler(Exception)
    async def unhandled_exception_handler(request: Request, exc: Exception) -> JSONResponse:
        req_id = getattr(request.state, "request_id", str(uuid4()))
        logging.getLogger("zenvora.api").exception(
            "Unhandled exception request_id=%s", req_id, exc_info=exc
        )
        return JSONResponse(
            status_code=500,
            content={"detail": "Internal server error", "request_id": req_id},
        )

    @app.get("/healthz")
    async def healthz() -> dict[str, str]:
        return {"status": "ok"}

    @app.get("/readyz")
    async def readyz() -> Response:
        def _check_pg() -> bool:
            with psycopg.connect(cfg.pg_app_dsn, connect_timeout=2) as conn:
                with conn.cursor() as cur:
                    cur.execute("SELECT 1")
            return True

        def _check_ch() -> bool:
            client = clickhouse_connect.get_client(
                host=cfg.ch_host,
                port=cfg.ch_port,
                username=cfg.ch_user,
                password=cfg.ch_password,
                database=cfg.ch_db,
                connect_timeout=2,
            )
            try:
                client.command("SELECT 1")
                return True
            finally:
                client.close()

        def _check_valkey() -> bool:
            from app.services.health_probe import check_valkey_sync

            return check_valkey_sync(
                cfg.valkey_host,
                cfg.valkey_port,
                cfg.valkey_password,
                timeout=1.5,
            )

        results = await asyncio.gather(
            asyncio.to_thread(_check_pg),
            asyncio.to_thread(_check_ch),
            asyncio.to_thread(_check_valkey),
            return_exceptions=True,
        )
        pg_ok = not isinstance(results[0], Exception) and results[0] is True
        ch_ok = not isinstance(results[1], Exception) and results[1] is True
        valkey_ok = not isinstance(results[2], Exception) and results[2] is True
        failing = [
            name
            for name, ok in (("postgres", pg_ok), ("clickhouse", ch_ok))
            if not ok
        ]
        if failing:
            payload: dict[str, object] = {"status": "not_ready", "failing": failing}
            if not valkey_ok:
                payload["valkey"] = "degraded"
            return JSONResponse(payload, status_code=503)
        if not valkey_ok:
            return JSONResponse(
                {"status": "ready", "valkey": "degraded"}, status_code=200
            )
        return JSONResponse({"status": "ready"}, status_code=200)

    @app.get("/metrics")
    async def metrics() -> Response:
        return Response(content=generate_latest(), media_type=CONTENT_TYPE_LATEST)

    return app


app = create_app()
