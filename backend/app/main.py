import asyncio
from contextlib import asynccontextmanager

import httpx
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.api import routes_analytics, routes_health, routes_history, routes_market, ws
from app.cache.redis_client import cache
from app.collectors.manager import collector_manager
from app.core.config import get_settings
from app.core.logging import get_logger, setup_logging
from app.core.rate_limit import RateLimitMiddleware
from app.database.session import SessionLocal, db_write_lock, init_db
from app.services.free_power import seed_from_market_quotes
from app.services.weather import refresh_weather

settings = get_settings()
setup_logging(settings.LOG_LEVEL)
logger = get_logger(__name__)

_background_tasks: set[asyncio.Task] = set()


async def seed_free_power() -> None:
    """Carry already-collected Free Power data over into free_power_daily
    (first start after the upgrade only; a no-op once the table has rows).
    Monkeypatched to a noop in tests (see tests/conftest.py)."""
    try:
        async with db_write_lock(), SessionLocal() as session:
            await seed_from_market_quotes(session)
    except Exception as exc:  # noqa: BLE001 - the collectors refill it anyway
        logger.warning("free_power seed failed: %r", exc)


async def maybe_run_background_refresh() -> None:
    """Keep the forecast's temperature input (incremental archive + the
    latest 16-day forecast) fresh for as long as the app runs. Price data
    needs no job of its own: the TSETMC and IEE collectors store it. Fire-
    and-forget; failures are logged and retried at the next refresh.
    Monkeypatched to a noop in tests so the suite makes no network calls."""

    async def _run() -> None:
        while True:
            try:
                async with httpx.AsyncClient(follow_redirects=True) as client, SessionLocal() as session:
                    await refresh_weather(session, client)
            except Exception as exc:  # noqa: BLE001 - background task, must not crash the app
                logger.warning("weather refresh failed: %r", exc)
            await asyncio.sleep(settings.FORECAST_REFRESH_HOURS * 3600)

    task = asyncio.create_task(_run())
    _background_tasks.add(task)
    task.add_done_callback(_background_tasks.discard)


@asynccontextmanager
async def lifespan(app: FastAPI):
    logger.info("Starting %s (env=%s)", settings.APP_NAME, settings.ENV)
    await cache.connect()
    try:
        await init_db()
    except Exception as exc:  # noqa: BLE001
        logger.error("Database initialization failed - API will run in degraded mode: %s", exc)
    await seed_free_power()
    await collector_manager.start()
    await maybe_run_background_refresh()
    yield
    await collector_manager.stop()
    await cache.disconnect()
    logger.info("Shutdown complete")


app = FastAPI(title=settings.APP_NAME, lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins_list,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)
app.add_middleware(RateLimitMiddleware, requests_per_minute=settings.RATE_LIMIT_REQUESTS_PER_MINUTE)

app.include_router(routes_health.router)
app.include_router(routes_market.router)
app.include_router(routes_history.router)
app.include_router(routes_analytics.router)
app.include_router(ws.router)


@app.get("/")
async def root() -> dict:
    return {"name": settings.APP_NAME, "status": "running", "docs": "/docs"}
