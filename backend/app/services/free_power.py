"""The Free Power dataset: one stored, merged view of IEE and TSETMC.

Both sites report the same Free Power forward base-load contracts under the
same `energySymbol` (e.g. DDP00PFBEXW050621 - checked against both on the
same days). They differ only in timing:

- IEE's statistics report (webapi.iee.ir) has the complete history, each
  day's final figures published with some delay.
- TSETMC streams today's trading live.

So `free_power_daily` keeps one row per contract per trading day: IEE's row
when it exists (final), otherwise TSETMC's latest live figures for that day
(provisional, replaced as soon as IEE publishes). Everything the dashboard
shows - charts, history, forecast inputs - is read from this table.

TSETMC's own per-contract *daily history* (GetClosingPriceDailyList) is not
used: TSETMC reuses a contract's insCode for later contracts, so that list
mixes in other contracts' days under the new symbol (e.g. the 1405/07
monthly contract came back with Aug-Sep 2025 trades at 20-64k Rials).
"""

from __future__ import annotations

import re
from collections import defaultdict
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from typing import Any

import jdatetime
from sqlalchemy import case, func, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.collectors.base import DailyTrade
from app.core.logging import get_logger
from app.models.market import FreePowerDaily, MarketQuote

logger = get_logger(__name__)

SYMBOL_PREFIX = "DDP00PFBEX"
CONTRACT_TYPES = ("weekly", "monthly")
# Daily series the analytics run on: every base-load contract, or one type.
SERIES = ("all", "weekly", "monthly")
DEFAULT_SERIES = "all"
# TSETMC figures are only trusted for recent days (see module docstring):
# anything older is IEE's to report.
TSETMC_MAX_AGE_DAYS = 7

_INSERT = {"postgresql": pg_insert, "sqlite": sqlite_insert}
_TYPE_NAMES = {"W": ("weekly", "هفتگی"), "M": ("monthly", "ماهانه")}


@dataclass(frozen=True)
class ContractInfo:
    symbol: str
    contract_type: str  # weekly | monthly | other
    name: str
    delivery_start: date | None
    delivery_end: date | None
    hours: int | None


def jalali(day: date) -> str:
    return jdatetime.date.fromgregorian(date=day).strftime("%Y/%m/%d")


def contract_info(symbol: str) -> ContractInfo:
    """Decode a Free Power symbol: DDP00PFBEX + W|M + Jalali YYMMDD of the
    delivery start, e.g. DDP00PFBEXW050621 = weekly base load from 1405/06/21
    (IEE's own contract name: "بارپايه هفتگي 14050621"). Weekly = 7 days
    (168 h); monthly = the whole Jalali month - the hours IEE multiplies the
    traded MW by to get kWh (verified: 3,850 MW x 720 h = 2,772,000 for the
    1405/09 monthly contract)."""
    match = re.fullmatch(rf"{SYMBOL_PREFIX}([WM])(\d{{2}})(\d{{2}})(\d{{2}})", symbol)
    if not match:
        return ContractInfo(symbol, "other", symbol, None, None, None)
    kind, yy, mm, dd = match.group(1), int(match.group(2)), int(match.group(3)), int(match.group(4))
    contract_type, label = _TYPE_NAMES[kind]
    name = f"بارپایه {label} 14{yy:02d}{mm:02d}{dd:02d}"
    try:
        start = jdatetime.date(1400 + yy, mm, dd)
        if kind == "W":
            end = start + timedelta(days=6)
        else:
            next_month = jdatetime.date(1400 + yy + (mm == 12), mm % 12 + 1, 1)
            end = next_month - timedelta(days=1)
    except ValueError:
        return ContractInfo(symbol, contract_type, name, None, None, None)
    start_g, end_g = start.togregorian(), end.togregorian()
    return ContractInfo(symbol, contract_type, name, start_g, end_g, ((end_g - start_g).days + 1) * 24)


def parse_number(value: Any) -> float | None:
    """IEE formats numbers as comma-grouped strings ("3,528,000")."""
    if value is None:
        return None
    if isinstance(value, (int, float)):
        return float(value)
    if isinstance(value, str):
        cleaned = re.sub(r"[,\s]", "", value)
        try:
            return float(cleaned) if cleaned else None
        except ValueError:
            return None
    return None


def parse_compact_date(value: Any) -> date | None:
    """TSETMC dates are ints like 20261111."""
    try:
        text = str(int(value))
        return date(int(text[:4]), int(text[4:6]), int(text[6:8])) if len(text) == 8 else None
    except (TypeError, ValueError):
        return None


def tsetmc_trade(symbol: str, info: dict, as_of: date) -> DailyTrade | None:
    """A contract's day from TSETMC's live closing-price info, if it is a
    trading day recent enough to trust (see TSETMC_MAX_AGE_DAYS)."""
    trade_date = parse_compact_date(info.get("finalLastDate") or info.get("dEven"))
    trades = int(parse_number(info.get("zTotTran")) or 0)
    price = parse_number(info.get("pClosing"))
    if trade_date is None or not trades or not price or price <= 1:
        return None
    if not (as_of - timedelta(days=TSETMC_MAX_AGE_DAYS) <= trade_date <= as_of):
        return None
    delivery_end = contract_info(symbol).delivery_end
    if delivery_end is not None and trade_date > delivery_end:
        return None
    last = parse_number(info.get("pDrCotVal"))
    low, high = parse_number(info.get("priceMin")), parse_number(info.get("priceMax"))
    return DailyTrade(
        symbol=symbol,
        trade_date=trade_date,
        price=price,
        volume=parse_number(info.get("qTotTran5J")) or 0.0,
        trades=trades,
        source="tsetmc",
        min_price=low if low and low > 1 else None,
        max_price=high if high and high > 1 else None,
        last_price=last if last and last > 1 else None,
    )


def iee_trade(row: dict) -> DailyTrade | None:
    """One row of IEE's GetDerivativeFreePowerMarketStatistics report."""
    symbol = row.get("energySymbol")
    trades = int(parse_number(row.get("tradeNo")) or 0)
    # Days without trades carry a placeholder price ("1" before a
    # contract's first trade, else the previous close) - not observations.
    price = parse_number(row.get("closingPrice")) or parse_number(row.get("avgPrice"))
    parts = str(row.get("date") or "").split("/")
    if not symbol or not trades or not price or price <= 1 or len(parts) != 3:
        return None
    try:
        trade_date = jdatetime.date(*(int(p) for p in parts)).togregorian()
    except ValueError:
        return None
    return DailyTrade(
        symbol=symbol,
        trade_date=trade_date,
        price=price,
        volume=parse_number(row.get("tradeVolumeTooltip")) or 0.0,
        trades=trades,
        source="iee",
        min_price=parse_number(row.get("minPrice")),
        max_price=parse_number(row.get("maxPrice")),
        energy_kwh=parse_number(row.get("kiloWattHours")),
        value=parse_number(row.get("tradeValue")),
        contract_name=row.get("contract"),
    )


async def upsert_trades(session: AsyncSession, trades: list[DailyTrade]) -> int:
    """Store daily trades. An IEE row always wins; a TSETMC row only fills a
    contract-day IEE has not published yet. Does not commit."""
    if not trades:
        return 0
    dialect = session.bind.dialect.name if session.bind is not None else "postgresql"
    insert_ = _INSERT.get(dialect, pg_insert)
    now = datetime.now(timezone.utc)
    for t in trades:
        info = contract_info(t.symbol)
        energy = t.energy_kwh if t.energy_kwh is not None else t.volume * (info.hours or 0)
        values = {
            "trade_date": t.trade_date,
            "symbol": t.symbol,
            "contract_type": info.contract_type,
            "contract_name": info.name,
            "delivery_start": info.delivery_start,
            "delivery_end": info.delivery_end,
            "price": t.price,
            "min_price": t.min_price,
            "max_price": t.max_price,
            "last_price": t.last_price,
            "volume": t.volume,
            "energy_kwh": energy,
            "value": t.value if t.value is not None else t.price * energy,
            "trades": t.trades,
            "source": t.source,
            "updated_at": now,
        }
        stmt = insert_(FreePowerDaily).values(**values)
        update = {k: stmt.excluded[k] for k in values if k not in ("symbol", "trade_date")}
        # IEE has no last-trade price; keep TSETMC's when IEE takes the row over.
        update["last_price"] = func.coalesce(stmt.excluded.last_price, FreePowerDaily.last_price)
        stmt = stmt.on_conflict_do_update(
            index_elements=["symbol", "trade_date"],
            set_=update,
            where=None if t.source == "iee" else FreePowerDaily.source != "iee",
        )
        await session.execute(stmt)
    return len(trades)


async def seed_from_market_quotes(session: AsyncSession) -> int:
    """First start after the upgrade: build free_power_daily from what was
    already collected into market_quotes (IEE per-contract statistics rows,
    and TSETMC live snapshots for days IEE had not published), so the
    dashboard has its full history without waiting for the network."""
    if await session.scalar(select(func.count()).select_from(FreePowerDaily)):
        return 0
    trades: list[DailyTrade] = []
    iee_rows = await session.execute(
        select(MarketQuote.raw).where(
            MarketQuote.source_id == "iee_new", MarketQuote.source_symbol.like(f"{SYMBOL_PREFIX}%")
        )
    )
    trades += [t for (raw,) in iee_rows if isinstance(raw, dict) and (t := iee_trade(raw))]

    latest: dict[tuple[str, date], tuple[datetime, DailyTrade]] = {}
    tsetmc_rows = await session.execute(
        select(MarketQuote.source_symbol, MarketQuote.observed_at, MarketQuote.raw).where(
            MarketQuote.source_id == "tsetmc", MarketQuote.source_symbol.like(f"{SYMBOL_PREFIX}%")
        )
    )
    for symbol, observed_at, raw in tsetmc_rows:
        # Live snapshots carry finalLastDate; the old daily-list rows do not.
        if not isinstance(raw, dict) or "finalLastDate" not in raw:
            continue
        trade = tsetmc_trade(symbol, raw, observed_at.date())
        if trade is None:
            continue
        key = (symbol, trade.trade_date)
        if key not in latest or observed_at > latest[key][0]:
            latest[key] = (observed_at, trade)
    iee_keys = {(t.symbol, t.trade_date) for t in trades}
    trades += [t for key, (_, t) in latest.items() if key not in iee_keys]

    written = await upsert_trades(session, trades)
    await session.commit()
    logger.info("free_power: seeded %d contract-days from market_quotes", written)
    return written


@dataclass
class DayAggregate:
    day: date
    price: float  # volume-weighted over the day's contracts
    min_price: float | None
    max_price: float | None
    volume: float
    energy_kwh: float
    value: float
    trades: int
    contracts: int
    provisional: bool  # some of it is TSETMC live data IEE has not confirmed yet


def _type_filter(stmt, series: str):  # noqa: ANN001, ANN202
    if series in CONTRACT_TYPES:
        return stmt.where(FreePowerDaily.contract_type == series)
    return stmt.where(FreePowerDaily.contract_type.in_(CONTRACT_TYPES))


async def daily_aggregates(
    session: AsyncSession, series: str = DEFAULT_SERIES, start: date | None = None, end: date | None = None
) -> list[DayAggregate]:
    """One row per trading day for the series: price = total value / total kWh."""
    stmt = _type_filter(
        select(
            FreePowerDaily.trade_date,
            func.sum(FreePowerDaily.value),
            func.sum(FreePowerDaily.energy_kwh),
            func.sum(FreePowerDaily.volume),
            func.sum(FreePowerDaily.trades),
            func.count(),
            func.min(FreePowerDaily.min_price),
            func.max(FreePowerDaily.max_price),
            func.max(case((FreePowerDaily.source == "tsetmc", 1), else_=0)),
        ),
        series,
    )
    if start is not None:
        stmt = stmt.where(FreePowerDaily.trade_date >= start)
    if end is not None:
        stmt = stmt.where(FreePowerDaily.trade_date <= end)
    rows = await session.execute(stmt.group_by(FreePowerDaily.trade_date).order_by(FreePowerDaily.trade_date))
    return [
        DayAggregate(
            day=day,
            price=value / energy,
            min_price=low,
            max_price=high,
            volume=float(volume or 0),
            energy_kwh=float(energy),
            value=float(value),
            trades=int(trades or 0),
            contracts=int(contracts),
            provisional=bool(provisional),
        )
        for day, value, energy, volume, trades, contracts, low, high, provisional in rows
        if energy and value
    ]


async def daily_series(session: AsyncSession, series: str = DEFAULT_SERIES) -> list[tuple[date, float, float, float]]:
    """(day, price, value, volume) - the shape the forecast/pattern code takes."""
    return [(a.day, a.price, a.value, a.volume) for a in await daily_aggregates(session, series)]


async def contract_days(
    session: AsyncSession, start: date, end: date, contract_type: str | None = None
) -> list[FreePowerDaily]:
    stmt = select(FreePowerDaily).where(FreePowerDaily.trade_date >= start, FreePowerDaily.trade_date <= end)
    if contract_type in CONTRACT_TYPES:
        stmt = stmt.where(FreePowerDaily.contract_type == contract_type)
    stmt = stmt.order_by(FreePowerDaily.trade_date.desc(), FreePowerDaily.contract_type, FreePowerDaily.symbol)
    return list((await session.execute(stmt)).scalars().all())


async def latest_trading_day(session: AsyncSession) -> date | None:
    return await session.scalar(select(func.max(FreePowerDaily.trade_date)))


AGREEMENT_TOLERANCE_PCT = 0.5


async def source_agreement(session: AsyncSession, days: int = 30) -> dict[str, Any]:
    """Cross-check the two sources: for each recent contract-day IEE has
    published, TSETMC's last live figures for it (kept in market_quotes)
    against IEE's final ones. `incomplete` = TSETMC was not followed to the
    end of that day (fewer trades seen), which is not a disagreement."""
    since = datetime.now(timezone.utc) - timedelta(days=days)
    seen: dict[tuple[str, date], tuple[datetime, DailyTrade]] = {}
    rows = await session.execute(
        select(MarketQuote.source_symbol, MarketQuote.observed_at, MarketQuote.raw).where(
            MarketQuote.source_id == "tsetmc",
            MarketQuote.source_symbol.like(f"{SYMBOL_PREFIX}%"),
            MarketQuote.observed_at >= since,
        )
    )
    for symbol, observed_at, raw in rows:
        if not isinstance(raw, dict) or "finalLastDate" not in raw:
            continue
        trade = tsetmc_trade(symbol, raw, observed_at.date())
        if trade is not None and ((key := (symbol, trade.trade_date)) not in seen or observed_at > seen[key][0]):
            seen[key] = (observed_at, trade)
    if not seen:
        return {"checked": 0, "matched": 0, "incomplete": 0, "mismatched": 0, "items": []}
    final = await session.execute(
        select(FreePowerDaily).where(
            FreePowerDaily.source == "iee", FreePowerDaily.trade_date >= min(d for _, d in seen)
        )
    )
    items: list[dict[str, Any]] = []
    for row in final.scalars():
        hit = seen.get((row.symbol, row.trade_date))
        if hit is None:
            continue
        live = hit[1]
        diff_pct = (live.price / row.price - 1) * 100
        if live.trades < row.trades:
            status = "incomplete"
        elif abs(diff_pct) <= AGREEMENT_TOLERANCE_PCT and live.trades == row.trades:
            status = "matched"
        else:
            status = "mismatched"
        items.append(
            {
                "symbol": row.symbol,
                "contract_name": row.contract_name,
                "day": row.trade_date,
                "jalali": jalali(row.trade_date),
                "tsetmc_price": live.price,
                "iee_price": row.price,
                "diff_pct": diff_pct,
                "tsetmc_trades": live.trades,
                "iee_trades": row.trades,
                "status": status,
            }
        )
    items.sort(key=lambda i: (i["day"], i["symbol"]), reverse=True)
    return {
        "checked": len(items),
        "matched": sum(i["status"] == "matched" for i in items),
        "incomplete": sum(i["status"] == "incomplete" for i in items),
        "mismatched": sum(i["status"] == "mismatched" for i in items),
        "items": items,
    }


async def coverage(session: AsyncSession) -> dict[str, dict[str, Any]]:
    """Per contract type: span, trading days, contracts, and how much is final."""
    out: dict[str, dict[str, Any]] = {}
    rows = await session.execute(
        select(
            FreePowerDaily.contract_type,
            FreePowerDaily.source,
            func.min(FreePowerDaily.trade_date),
            func.max(FreePowerDaily.trade_date),
            func.count(func.distinct(FreePowerDaily.trade_date)),
            func.count(func.distinct(FreePowerDaily.symbol)),
            func.count(),
        ).group_by(FreePowerDaily.contract_type, FreePowerDaily.source)
    )
    acc: dict[str, dict[str, Any]] = defaultdict(dict)
    for ctype, source, first, last, days, symbols, rows_n in rows:
        acc[ctype][source] = {"first": first, "last": last, "days": days, "symbols": symbols, "rows": rows_n}
    for ctype, by_source in acc.items():
        days_total = await session.scalar(
            select(func.count(func.distinct(FreePowerDaily.trade_date))).where(FreePowerDaily.contract_type == ctype)
        )
        symbols_total = await session.scalar(
            select(func.count(func.distinct(FreePowerDaily.symbol))).where(FreePowerDaily.contract_type == ctype)
        )
        firsts = [s["first"] for s in by_source.values()]
        lasts = [s["last"] for s in by_source.values()]
        out[ctype] = {
            "first_day": min(firsts),
            "last_day": max(lasts),
            "last_final_day": by_source.get("iee", {}).get("last"),
            "trading_days": int(days_total or 0),
            "contracts": int(symbols_total or 0),
            "final_rows": int(by_source.get("iee", {}).get("rows", 0)),
            "provisional_rows": int(by_source.get("tsetmc", {}).get("rows", 0)),
        }
    return out
