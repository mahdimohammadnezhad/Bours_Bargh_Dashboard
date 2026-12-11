"""Test data for free_power_daily."""

from datetime import date, timedelta

from app.collectors.base import DailyTrade
from app.services.free_power import upsert_trades

WEEKLY = "DDP00PFBEXW050621"  # weekly base load from 1405/06/21: 168 h
MONTHLY = "DDP00PFBEXM050701"  # monthly base load, Mehr 1405: 30 days = 720 h
TRADING_WEEKDAYS = {5, 6, 0, 1, 2}  # Sat..Wed


def future_monthly() -> str:
    """A monthly contract delivering next Farvardin - still tradable on any
    recent day, which live (TSETMC) figures require."""
    import jdatetime

    next_year = jdatetime.date.today().year + 1
    return f"DDP00PFBEXM{next_year % 100:02d}0101"


def trading_days(n: int, end: date = date(2026, 11, 11)) -> list[date]:
    """The n trading days (Sat-Wed) up to and including `end`, oldest first."""
    days: list[date] = []
    d = end
    while len(days) < n:
        if d.weekday() in TRADING_WEEKDAYS:
            days.append(d)
        d -= timedelta(days=1)
    return days[::-1]


def trade(symbol: str, day: date, price: float, volume: float = 100.0, trades: int = 5, source: str = "iee") -> DailyTrade:
    return DailyTrade(symbol=symbol, trade_date=day, price=price, volume=volume, trades=trades, source=source)


async def seed(db_session, symbol: str, days: list[date], prices: list[float], volume: float = 100.0, source: str = "iee") -> None:
    await upsert_trades(db_session, [trade(symbol, d, p, volume, source=source) for d, p in zip(days, prices)])
    await db_session.commit()
