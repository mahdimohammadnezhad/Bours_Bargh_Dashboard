"""Free Power overview and unusual days, over the stored daily series.

Both read free_power_daily (app/services/free_power.py) for one series - all
forward base-load contracts, weekly, or monthly - and return numbers only;
all wording is the frontend's. Below MIN_TRADING_DAYS a section answers
"insufficient_data" rather than presenting statistics on a handful of days.
"""

from __future__ import annotations

import math
import statistics
from collections import defaultdict
from datetime import timedelta

import jdatetime
from sqlalchemy.ext.asyncio import AsyncSession

from app.analytics import daily_anomalies
from app.analytics.stats import percentile_rank
from app.schemas.analytics import (
    AnomaliesOut,
    AnomalyOut,
    DayOut,
    LastDayOut,
    MonthSummaryOut,
    OverviewOut,
    PriceExtremeOut,
    TypeSummaryOut,
    WindowStatsOut,
)
from app.services.free_power import CONTRACT_TYPES, DayAggregate, daily_aggregates, jalali

MIN_TRADING_DAYS = 10
MOMENTUM_DAYS = 20


def _change_pct(new: float, old: float) -> float:
    return (new / old - 1) * 100


def _day_out(a: DayAggregate) -> DayOut:
    return DayOut(
        day=a.day,
        jalali=jalali(a.day),
        price=a.price,
        min_price=a.min_price,
        max_price=a.max_price,
        volume=a.volume,
        energy_kwh=a.energy_kwh,
        value=a.value,
        trades=a.trades,
        contracts=a.contracts,
        provisional=a.provisional,
    )


def _last_day(days: list[DayAggregate]) -> LastDayOut | None:
    if not days:
        return None
    last = days[-1]
    prev = days[-2] if len(days) > 1 else None
    return LastDayOut(
        day=last.day,
        jalali=jalali(last.day),
        price=last.price,
        provisional=last.provisional,
        prev_day=prev.day if prev else None,
        prev_price=prev.price if prev else None,
        change_pct=_change_pct(last.price, prev.price) if prev else None,
    )


def _window_stats(window: list[DayAggregate], history: list[DayAggregate]) -> WindowStatsOut:
    prices = [a.price for a in window]
    lowest = min(window, key=lambda a: a.price)
    highest = max(window, key=lambda a: a.price)
    energy = sum(a.energy_kwh for a in window)
    value = sum(a.value for a in window)
    returns = [math.log(b / a) for a, b in zip(prices, prices[1:])]
    all_prices = [a.price for a in history]
    momentum = (
        _change_pct(all_prices[-1], all_prices[-1 - MOMENTUM_DAYS]) if len(all_prices) > MOMENTUM_DAYS else None
    )
    mean = statistics.fmean(prices)
    return WindowStatsOut(
        vwap=value / energy if energy else mean,
        mean=mean,
        median=statistics.median(prices),
        low=PriceExtremeOut(day=lowest.day, jalali=jalali(lowest.day), price=lowest.price),
        high=PriceExtremeOut(day=highest.day, jalali=jalali(highest.day), price=highest.price),
        dispersion_pct=statistics.pstdev(prices) / mean * 100 if len(prices) > 1 else 0.0,
        daily_volatility_pct=statistics.pstdev(returns) * 100 if len(returns) > 1 else None,
        trend_pct=_change_pct(prices[-1], prices[0]) if len(prices) > 1 else None,
        momentum_20d_pct=momentum,
        last_percentile=percentile_rank(prices[-1], prices),
        total_value=value,
        total_volume=sum(a.volume for a in window),
        total_energy_kwh=energy,
        total_trades=sum(a.trades for a in window),
    )


def _months(days: list[DayAggregate]) -> list[MonthSummaryOut]:
    groups: dict[tuple[int, int], list[DayAggregate]] = defaultdict(list)
    for a in days:
        j = jdatetime.date.fromgregorian(date=a.day)
        groups[(j.year, j.month)].append(a)
    out = []
    for (year, month), rows in sorted(groups.items(), reverse=True):
        energy = sum(r.energy_kwh for r in rows)
        value = sum(r.value for r in rows)
        out.append(
            MonthSummaryOut(
                label=f"{year}/{month:02d}",
                year=year,
                month=month,
                vwap=value / energy,
                low=min(r.price for r in rows),
                high=max(r.price for r in rows),
                first_price=rows[0].price,
                last_price=rows[-1].price,
                trading_days=len(rows),
                value=value,
                volume=sum(r.volume for r in rows),
                trades=sum(r.trades for r in rows),
            )
        )
    return out


async def get_overview(session: AsyncSession, series: str, window_days: int) -> OverviewOut:
    history = await daily_aggregates(session, series)
    if len(history) < MIN_TRADING_DAYS:
        return OverviewOut(
            status="insufficient_data",
            series=series,
            window_days=window_days,
            trading_days=len(history),
            min_required=MIN_TRADING_DAYS,
        )
    start = history[-1].day - timedelta(days=window_days)
    window = [a for a in history if a.day > start]
    by_type: list[TypeSummaryOut] = []
    for ctype in CONTRACT_TYPES:
        rows = history if series == ctype else await daily_aggregates(session, ctype)
        if not rows:
            continue
        in_window = [a for a in rows if a.day > start]
        energy = sum(a.energy_kwh for a in in_window)
        by_type.append(
            TypeSummaryOut(
                contract_type=ctype,
                last=_last_day(rows),
                window_vwap=sum(a.value for a in in_window) / energy if energy else None,
                window_trading_days=len(in_window),
            )
        )
    return OverviewOut(
        status="ok",
        series=series,
        window_days=window_days,
        trading_days=len(history),
        min_required=MIN_TRADING_DAYS,
        first_day=history[0].day,
        window_start=window[0].day,
        last=_last_day(history),
        stats=_window_stats(window, history),
        by_type=by_type,
        days=[_day_out(a) for a in window],
        months=_months(history),
    )


async def get_anomalies(session: AsyncSession, series: str, window_days: int) -> AnomaliesOut:
    history = await daily_aggregates(session, series)
    min_required = daily_anomalies.MIN_BASELINE_DAYS + 1
    if len(history) < min_required:
        return AnomaliesOut(
            status="insufficient_data",
            series=series,
            window_days=window_days,
            checked_days=0,
            min_required=min_required,
        )
    since = history[-1].day - timedelta(days=window_days)
    by_day = {a.day: (i, a) for i, a in enumerate(history)}
    found = daily_anomalies.detect([(a.day, a.price, a.energy_kwh) for a in history], since=since)
    anomalies: list[AnomalyOut] = []
    for f in found:
        i, a = by_day[f.day]
        prev = history[i - 1] if i else None
        anomalies.append(
            AnomalyOut(
                day=f.day,
                jalali=jalali(f.day),
                kind=f.kind,
                severity=f.severity,
                score=f.score,
                value=f.value,
                typical_low=f.typical_low,
                typical_high=f.typical_high,
                price=a.price,
                prev_day=prev.day if prev else None,
                prev_price=prev.price if prev else None,
                energy_kwh=a.energy_kwh,
                trades=a.trades,
                provisional=a.provisional,
            )
        )
    return AnomaliesOut(
        status="ok",
        series=series,
        window_days=window_days,
        checked_days=sum(1 for a in history if a.day >= since),
        min_required=min_required,
        baseline_days=daily_anomalies.BASELINE_DAYS,
        threshold=daily_anomalies.THRESHOLD,
        anomalies=anomalies,
    )
