"""Runs forecast / patterns / recommendation over the Free Power daily series.

Series (app/services/free_power.py::SERIES): all forward base-load contracts
(default), weekly contracts only, or monthly contracts only - each day's
volume-weighted average price from free_power_daily (IEE history + today's
TSETMC trading), plus the national daily temperatures (weather_daily).

Free Power has only ~1.5 years of history (forward trading at IEE began
1404/01), so the thresholds are lower than the analytics package defaults
and the monthly outlook honestly reports insufficient_data (it needs 3+
years to learn and validate seasonality).

The analysis takes about a second of pure-Python work, so it runs in a
worker thread (never on the event loop that serves the WebSocket) and each
series' result is cached until its inputs change - checked with a cheap
fingerprint on every request.
"""

from __future__ import annotations

import asyncio
import math
import statistics
from dataclasses import dataclass
from datetime import date, datetime, timezone

from sqlalchemy.ext.asyncio import AsyncSession

from app.analytics.forecast import DailyForecast, MonthlyOutlook, build_daily_forecast, build_monthly_outlook
from app.analytics.patterns import PatternsResult, build_patterns
from app.analytics.recommendation import Recommendation, build_recommendation
from app.analytics.stats import percentile_rank
from app.services.free_power import DEFAULT_SERIES, daily_series
from app.services.weather import load_temperatures, tehran_today

HISTORY_TRADING_DAYS = 120
VOLATILITY_WINDOW = 20


@dataclass(frozen=True)
class SeriesConfig:
    key: str
    min_trading_days: int
    min_pattern_days: int
    min_year_days: int


# Weekly and monthly contracts each trade on ~2 of 3 trading days (about
# 120 days each by 1405/08), the combined series on nearly all of them.
SERIES_CONFIG: dict[str, SeriesConfig] = {
    "all": SeriesConfig("all", 120, 120, 40),
    "weekly": SeriesConfig("weekly", 100, 100, 30),
    "monthly": SeriesConfig("monthly", 100, 100, 30),
}


@dataclass
class AnalysisBundle:
    series: str
    fingerprint: tuple
    generated_at: datetime
    today: date
    daily_rows: list[tuple[date, float, float, float]]
    temps: dict[date, float]
    forecast_days: set[date]
    daily: DailyForecast
    monthly: MonthlyOutlook
    patterns: PatternsResult
    recommendation: Recommendation
    volatility_percentile: float | None


_cache: dict[str, AnalysisBundle] = {}
_lock = asyncio.Lock()


def _volatility_percentile(prices: list[float]) -> float | None:
    if len(prices) < VOLATILITY_WINDOW * 3:
        return None
    logp = [math.log(p) for p in prices]
    returns = [b - a for a, b in zip(logp, logp[1:])]
    vols = [statistics.pstdev(returns[i - VOLATILITY_WINDOW : i]) for i in range(VOLATILITY_WINDOW, len(returns) + 1)]
    return percentile_rank(vols[-1], vols)


def analyse(
    daily: list[tuple[date, float, float, float]],
    temps: dict[date, float],
    forecast_days: set[date],
    today: date,
    fingerprint: tuple = (),
    series: str = DEFAULT_SERIES,
) -> AnalysisBundle:
    config = SERIES_CONFIG[series]
    prices = [(d, p) for d, p, _, _ in daily]
    daily_forecast = build_daily_forecast(prices, temps, min_trading_days=config.min_trading_days)
    monthly = build_monthly_outlook(daily, temps, forecast_days, today)
    patterns = build_patterns(daily, temps, today, min_days=config.min_pattern_days, min_year_days=config.min_year_days)
    volatility_percentile = _volatility_percentile([p for _, p in prices])
    recommendation = build_recommendation(monthly, daily_forecast, patterns, volatility_percentile)
    return AnalysisBundle(
        series=series,
        fingerprint=fingerprint,
        generated_at=datetime.now(timezone.utc),
        today=today,
        daily_rows=daily,
        temps=temps,
        forecast_days=forecast_days,
        daily=daily_forecast,
        monthly=monthly,
        patterns=patterns,
        recommendation=recommendation,
        volatility_percentile=volatility_percentile,
    )


async def get_analysis(session: AsyncSession, series: str = DEFAULT_SERIES) -> AnalysisBundle:
    daily = await daily_series(session, series)
    temps, forecast_days = await load_temperatures(session)
    today = tehran_today()
    fingerprint = (
        today,
        len(daily),
        daily[-1] if daily else None,
        len(temps),
        round(sum(temps.values()), 2),
        len(forecast_days),
    )
    cached = _cache.get(series)
    if cached is not None and cached.fingerprint == fingerprint:
        return cached
    async with _lock:
        cached = _cache.get(series)
        if cached is not None and cached.fingerprint == fingerprint:
            return cached
        bundle = await asyncio.to_thread(analyse, daily, temps, forecast_days, today, fingerprint, series)
        _cache[series] = bundle
        return bundle
