from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends
from sqlalchemy import case, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.collectors.manager import collector_manager
from app.database.session import get_db
from app.models.market import CollectorLog, FreePowerDaily, WeatherDaily
from app.schemas.market import (
    AgreementOut,
    CoverageOut,
    CycleCountOut,
    DataStatusOut,
    ProblemOut,
    SourceHealthOut,
    WeatherStatusOut,
)
from app.services.free_power import coverage, source_agreement
from app.services.weather import tehran_today

router = APIRouter(prefix="/api/health", tags=["health"])

AGREEMENT_DAYS = 30


def _source_health(now: datetime) -> list[SourceHealthOut]:
    return [
        SourceHealthOut(
            **{k: s[k] for k in SourceHealthOut.model_fields if k in s},
            stale_seconds=(now - s["last_success_at"]).total_seconds() if s["last_success_at"] else None,
        )
        for s in collector_manager.health_snapshot()
    ]


@router.get("/sources", response_model=list[SourceHealthOut])
async def source_health() -> list[SourceHealthOut]:
    return _source_health(datetime.now(timezone.utc))


@router.get("/data-status", response_model=DataStatusOut)
async def data_status(db: AsyncSession = Depends(get_db)) -> DataStatusOut:
    """Is the Free Power data current, complete and consistent? Each
    source's state, what is stored, which days still await IEE's final
    figures, how TSETMC and IEE compare, and recent problems."""
    now = datetime.now(timezone.utc)
    cov = await coverage(db)
    weather = (
        await db.execute(
            select(
                func.max(WeatherDaily.fetched_at),
                func.max(case((WeatherDaily.is_forecast.is_(False), WeatherDaily.day))),
                func.max(case((WeatherDaily.is_forecast.is_(True), WeatherDaily.day))),
            )
        )
    ).one()
    provisional_days = (
        await db.execute(
            select(FreePowerDaily.trade_date)
            .where(FreePowerDaily.source == "tsetmc")
            .distinct()
            .order_by(FreePowerDaily.trade_date.desc())
        )
    ).scalars()
    # Only today's two sources - older logs may still name removed collectors.
    source_ids = [c.source_id for c in collector_manager.collectors]
    cycles = await db.execute(
        select(CollectorLog.source_id, CollectorLog.status, func.count())
        .where(CollectorLog.started_at >= now - timedelta(hours=24), CollectorLog.source_id.in_(source_ids))
        .group_by(CollectorLog.source_id, CollectorLog.status)
    )
    counts: dict[str, dict[str, int]] = {}
    for source_id, status, n in cycles:
        counts.setdefault(source_id, {"success": 0, "error": 0})
        if status in ("success", "error"):
            counts[source_id][status] += n
    problems = (
        await db.execute(
            select(CollectorLog)
            .where(CollectorLog.status == "error", CollectorLog.source_id.in_(source_ids))
            .order_by(CollectorLog.started_at.desc())
            .limit(8)
        )
    ).scalars()
    finals = [c["last_final_day"] for c in cov.values() if c["last_final_day"]]
    return DataStatusOut(
        server_time=now,
        today=tehran_today(),
        sources=_source_health(now),
        weather=WeatherStatusOut(last_fetched_at=weather[0], last_observed_day=weather[1], forecast_until=weather[2]),
        coverage={k: CoverageOut(**v) for k, v in cov.items()},
        latest_day=max((c["last_day"] for c in cov.values()), default=None),
        latest_final_day=max(finals, default=None),
        provisional_days=list(provisional_days),
        agreement=AgreementOut(days=AGREEMENT_DAYS, **await source_agreement(db, AGREEMENT_DAYS)),
        cycles_24h=[CycleCountOut(source_id=k, **v) for k, v in sorted(counts.items())],
        problems=[
            ProblemOut(source_id=p.source_id, at=p.started_at, http_status=p.http_status, message=p.error_message)
            for p in problems
        ],
    )


@router.get("/live")
async def liveness() -> dict:
    return {"status": "ok", "server_time": datetime.now(timezone.utc).isoformat()}
