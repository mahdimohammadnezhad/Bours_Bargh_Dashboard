from datetime import date, timedelta

import pytest

from app.analytics import daily_anomalies
from app.analytics.stats import (
    descriptive_stats,
    percentile_rank,
    pct_change,
    rolling_mean,
    rolling_std,
    zscore_of_latest,
)
from app.services import analytics_service
from tests.factories import MONTHLY, WEEKLY, seed, trading_days

# ---- stats.py ----------------------------------------------------------


def test_descriptive_stats_basic():
    stats = descriptive_stats([1.0, 2.0, 3.0, 4.0, 5.0])
    assert stats.count == 5
    assert stats.mean == 3.0
    assert stats.median == 3.0
    assert stats.minimum == 1.0
    assert stats.maximum == 5.0
    assert stats.coefficient_of_variation is not None


def test_descriptive_stats_rejects_empty():
    with pytest.raises(ValueError):
        descriptive_stats([])


def test_percentile_rank_of_max_is_100():
    series = [10.0, 20.0, 30.0, 40.0, 50.0]
    assert percentile_rank(50.0, series) == 100.0
    assert percentile_rank(10.0, series) == 20.0


def test_rolling_mean_aligns_and_fills_none():
    means = rolling_mean([1.0, 2.0, 3.0, 4.0, 5.0], window=3)
    assert means[:2] == [None, None]
    assert means[2] == 2.0
    assert means[4] == 4.0


def test_rolling_std_of_flat_series_is_zero():
    assert all(s == 0.0 for s in rolling_std([5.0] * 10, window=4)[3:])


def test_zscore_of_latest_flags_spike():
    pattern = [10.0, 10.3, 9.7, 10.1, 9.9]
    z = zscore_of_latest([pattern[i % 5] for i in range(20)] + [100.0], window=20)
    assert z is not None and z > 5


def test_pct_change_handles_zero_previous():
    assert pct_change(5.0, 0.0) is None
    assert pct_change(11.0, 10.0) == pytest.approx(0.1)


# ---- daily_anomalies.py ----------------------------------------------------


def _noisy_prices(n: int, base: float = 50_000.0) -> list[float]:
    """Small realistic day-to-day moves (+-1..3%)."""
    moves = [0.01, -0.02, 0.015, -0.01, 0.03, -0.025, 0.005]
    prices = [base]
    for i in range(n - 1):
        prices.append(prices[-1] * (1 + moves[i % len(moves)]))
    return prices


def test_price_jump_is_flagged_against_the_days_before_it():
    days = trading_days(60)
    prices = _noisy_prices(60)
    prices[50:] = [p * 1.6 for p in prices[50:]]  # +60% overnight, then stays
    found = daily_anomalies.detect([(d, p, 1e6) for d, p in zip(days, prices)])
    jumps = [a for a in found if a.kind == "price_jump"]
    assert [a.day for a in jumps] == [days[50]]
    assert jumps[0].value == pytest.approx(61.6, abs=0.1)  # x1.6 on top of that day's own +1% move
    assert jumps[0].typical_low < 0 < jumps[0].typical_high < 20
    assert jumps[0].severity in {"medium", "high"}


def test_ordinary_noise_is_not_flagged():
    days = trading_days(80)
    assert daily_anomalies.detect([(d, p, 1e6) for d, p in zip(days, _noisy_prices(80))]) == []


def test_volume_spike_is_flagged_but_a_thin_day_is_not():
    days = trading_days(60)
    volumes = [1e6 * (1 + 0.1 * (i % 3)) for i in range(60)]
    volumes[45] = 2e7  # 20x
    volumes[52] = 1e4  # very thin day
    found = daily_anomalies.detect([(d, 50_000.0, v) for d, v in zip(days, volumes)])
    assert [(a.day, a.kind) for a in found] == [(days[45], "volume_spike")]
    assert found[0].value == 2e7


def test_since_limits_the_report_and_needs_a_baseline():
    days = trading_days(60)
    prices = _noisy_prices(60)
    prices[10] *= 2.0  # too early: fewer than MIN_BASELINE_DAYS before it
    prices[40:] = [p * 1.6 for p in prices[40:]]
    rows = [(d, p, 1e6) for d, p in zip(days, prices)]
    assert all(a.day >= days[daily_anomalies.MIN_BASELINE_DAYS] for a in daily_anomalies.detect(rows))
    assert daily_anomalies.detect(rows, since=days[45]) == []


# ---- analytics_service.py (free_power_daily) ---------------------------------


@pytest.mark.asyncio
async def test_overview_reports_insufficient_data_on_a_short_history(db_session):
    await seed(db_session, MONTHLY, trading_days(5), [50_000.0] * 5)
    out = await analytics_service.get_overview(db_session, "all", 90)
    assert out.status == "insufficient_data"
    assert out.trading_days == 5


@pytest.mark.asyncio
async def test_overview_summarises_the_series_and_each_contract_type(db_session):
    days = trading_days(40)
    await seed(db_session, MONTHLY, days, [60_000.0 + 100 * i for i in range(40)])
    await seed(db_session, WEEKLY, days[::2], [40_000.0] * len(days[::2]))
    out = await analytics_service.get_overview(db_session, "monthly", 30)
    assert out.status == "ok"
    assert out.last.price == pytest.approx(63_900.0)
    assert out.last.change_pct == pytest.approx(100 * (63_900 / 63_800 - 1))
    assert out.stats.high.price == pytest.approx(63_900.0) and out.stats.low.day >= out.window_start
    assert {t.contract_type for t in out.by_type} == {"weekly", "monthly"}
    weekly = next(t for t in out.by_type if t.contract_type == "weekly")
    assert weekly.last.price == pytest.approx(40_000.0)
    assert sum(m.trading_days for m in out.months) == 40
    assert out.days[-1].day == days[-1] and not out.days[-1].provisional


@pytest.mark.asyncio
async def test_overview_all_weights_contracts_by_energy(db_session):
    day = trading_days(1)[0]
    days = trading_days(12)
    await seed(db_session, MONTHLY, days, [60_000.0] * 12, volume=100.0)  # 72,000 kWh/day
    await seed(db_session, WEEKLY, days, [40_000.0] * 12, volume=100.0)  # 16,800 kWh/day
    out = await analytics_service.get_overview(db_session, "all", 90)
    expected = (60_000 * 72_000 + 40_000 * 16_800) / (72_000 + 16_800)
    assert out.last.day == day
    assert out.last.price == pytest.approx(expected)


@pytest.mark.asyncio
async def test_anomalies_find_a_seeded_price_jump(db_session):
    days = trading_days(60)
    prices = _noisy_prices(60)
    prices[55:] = [p * 1.8 for p in prices[55:]]
    await seed(db_session, MONTHLY, days, prices)
    out = await analytics_service.get_anomalies(db_session, "all", 180)
    assert out.status == "ok"
    assert [(a.day, a.kind) for a in out.anomalies] == [(days[55], "price_jump")]
    assert out.anomalies[0].prev_price == pytest.approx(prices[54])


@pytest.mark.asyncio
async def test_anomalies_need_a_baseline(db_session):
    await seed(db_session, MONTHLY, trading_days(10), [50_000.0] * 10)
    out = await analytics_service.get_anomalies(db_session, "all", 180)
    assert out.status == "insufficient_data"


def test_trading_days_helper_skips_thursday_and_friday():
    assert all(d.weekday() not in (3, 4) for d in trading_days(20))
    assert trading_days(1, end=date(2026, 11, 12))[0] == date(2026, 11, 11)  # Thu -> Wed
    assert trading_days(2)[0] == date(2026, 11, 11) - timedelta(days=1)
