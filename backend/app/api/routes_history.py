"""Historical data: the one stored Free Power dataset (free_power_daily) -
every forward base-load contract's daily trading, IEE's final figures merged
with today's live TSETMC figures (see app/services/free_power.py)."""

from datetime import date, timedelta

from fastapi import APIRouter, Depends, Query
from sqlalchemy.ext.asyncio import AsyncSession

from app.database.session import get_db
from app.models.market import FreePowerDaily
from app.schemas.market import ContractDayOut, FreePowerHistoryOut, SeriesDayOut
from app.services.free_power import CONTRACT_TYPES, contract_days, daily_aggregates, jalali, latest_trading_day
from app.services.weather import tehran_today

router = APIRouter(prefix="/api/history", tags=["history"])

DEFAULT_RANGE_DAYS = 90


def contract_day_out(row: FreePowerDaily) -> ContractDayOut:
    return ContractDayOut(
        trade_date=row.trade_date,
        jalali=jalali(row.trade_date),
        symbol=row.symbol,
        contract_type=row.contract_type,
        contract_name=row.contract_name,
        delivery_start=row.delivery_start,
        delivery_end=row.delivery_end,
        delivery_start_jalali=jalali(row.delivery_start) if row.delivery_start else None,
        delivery_end_jalali=jalali(row.delivery_end) if row.delivery_end else None,
        price=row.price,
        min_price=row.min_price,
        max_price=row.max_price,
        last_price=row.last_price,
        volume=row.volume,
        energy_kwh=row.energy_kwh,
        value=row.value,
        trades=row.trades,
        source=row.source,
        updated_at=row.updated_at,
    )


@router.get("/free-power", response_model=FreePowerHistoryOut)
async def free_power_history(
    start: date | None = Query(None, description="first trading day (Gregorian); default: 90 days before `end`"),
    end: date | None = Query(None, description="last trading day (Gregorian); default: the latest stored"),
    contract_type: str = Query("all", pattern="^(all|weekly|monthly)$"),
    db: AsyncSession = Depends(get_db),
) -> FreePowerHistoryOut:
    end = end or await latest_trading_day(db) or tehran_today()
    start = start or end - timedelta(days=DEFAULT_RANGE_DAYS)
    rows = await contract_days(db, start, end, contract_type)
    daily: dict[str, list[SeriesDayOut]] = {}
    for series in ("all", *CONTRACT_TYPES):
        if contract_type != "all" and series != contract_type:
            continue
        daily[series] = [
            SeriesDayOut(
                day=a.day,
                jalali=jalali(a.day),
                price=a.price,
                volume=a.volume,
                value=a.value,
                trades=a.trades,
                provisional=a.provisional,
            )
            for a in await daily_aggregates(db, series, start, end)
        ]
    return FreePowerHistoryOut(
        start=start,
        end=end,
        contract_type=contract_type,
        rows=[contract_day_out(r) for r in rows],
        daily=daily,
    )
