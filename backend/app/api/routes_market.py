from datetime import date, datetime, timedelta, timezone

from fastapi import APIRouter, Depends, Query
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.routes_history import contract_day_out
from app.collectors.manager import collector_manager, is_active_session
from app.database.session import get_db
from app.schemas.market import BoardOut, MarketStatusOut, QuoteOut, SourceHealthOut
from app.services.free_power import CONTRACT_TYPES, contract_days, daily_aggregates, jalali, latest_trading_day
from app.services.market_service import get_latest_quotes

router = APIRouter(prefix="/api/market", tags=["market"])

# The live board: TSETMC's Free Power overview, order book and contracts.
LIVE_SOURCE = "tsetmc"


@router.get("/status", response_model=MarketStatusOut)
async def market_status() -> MarketStatusOut:
    now = datetime.now(timezone.utc)
    sources = [
        SourceHealthOut(
            **{k: s[k] for k in SourceHealthOut.model_fields if k in s},
            stale_seconds=(now - s["last_success_at"]).total_seconds() if s["last_success_at"] else None,
        )
        for s in collector_manager.health_snapshot()
    ]
    return MarketStatusOut(is_active_session=is_active_session(now), server_time=now, sources=sources)


@router.get("/quotes", response_model=list[QuoteOut])
async def latest_quotes(db: AsyncSession = Depends(get_db)) -> list[QuoteOut]:
    rows = await get_latest_quotes(db, source_id=LIVE_SOURCE)
    return [
        QuoteOut(
            source_id=row.source_id,
            source_symbol=row.source_symbol,
            observed_at=row.observed_at,
            last_price=float(row.last_price) if row.last_price is not None else None,
            close_price=float(row.close_price) if row.close_price is not None else None,
            price_change=float(row.price_change) if row.price_change is not None else None,
            price_change_percent=float(row.price_change_percent) if row.price_change_percent is not None else None,
            volume=float(row.volume) if row.volume is not None else None,
            value=float(row.value) if row.value is not None else None,
            transaction_count=row.transaction_count,
            is_stale=row.is_stale,
            raw=row.raw,
        )
        for row in rows
    ]


@router.get("/board", response_model=BoardOut)
async def board(
    day: date | None = Query(None, description="trading day (Gregorian); default: the latest stored"),
    db: AsyncSession = Depends(get_db),
) -> BoardOut:
    """Every Free Power contract traded on one day, plus each contract type's
    volume-weighted price that day and on the previous trading day."""
    day = day or await latest_trading_day(db)
    if day is None:
        return BoardOut(day=None, jalali=None, previous_day=None, rows=[], summary={})
    rows = await contract_days(db, day, day)
    summary: dict[str, dict] = {}
    previous_day: date | None = None
    for series in ("all", *CONTRACT_TYPES):
        recent = await daily_aggregates(db, series, end=day, start=day - timedelta(days=60))
        if series == "all" and len(recent) > 1:
            previous_day = recent[-2].day
        # A type that did not trade that day shows its last price (and day).
        last = recent[-1] if recent else None
        prev = recent[-2] if len(recent) > 1 else None
        today = last if last and last.day == day else None
        summary[series] = {
            "traded_today": today is not None,
            "price": last.price if last else None,
            "price_day": last.day.isoformat() if last else None,
            "price_jalali": jalali(last.day) if last else None,
            "previous_price": prev.price if prev else None,
            "previous_jalali": jalali(prev.day) if prev else None,
            "volume": today.volume if today else 0,
            "value": today.value if today else 0,
            "trades": today.trades if today else 0,
            "contracts": today.contracts if today else 0,
            "provisional": today.provisional if today else False,
        }
    return BoardOut(
        day=day,
        jalali=jalali(day),
        previous_day=previous_day,
        rows=[contract_day_out(r) for r in rows],
        summary=summary,
    )
