from datetime import date, datetime, timedelta, timezone

import pytest
from sqlalchemy import select

from app.models.market import FreePowerDaily, MarketQuote
from app.services import free_power
from app.services.free_power import contract_info, daily_aggregates, seed_from_market_quotes, source_agreement, upsert_trades
from tests.factories import MONTHLY, WEEKLY, future_monthly, trade


class TestContractInfo:
    def test_weekly_contract_is_seven_days_from_its_start(self):
        info = contract_info("DDP00PFBEXW050621")
        assert info.contract_type == "weekly"
        assert info.name == "بارپایه هفتگی 14050621"
        assert info.delivery_start == date(2026, 9, 12)  # 1405/06/21
        assert info.delivery_end == date(2026, 9, 18)
        assert info.hours == 168

    def test_monthly_contract_covers_its_jalali_month(self):
        # Ordibehesht has 31 days: IEE's own kWh for 5,000 MW was 3,720,000 = 5,000 x 744.
        assert contract_info("DDP00PFBEXM040201").hours == 744
        azar = contract_info("DDP00PFBEXM050901")
        assert azar.contract_type == "monthly"
        assert (azar.delivery_start, azar.delivery_end) == (date(2026, 11, 22), date(2026, 12, 21))
        assert azar.hours == 720
        assert contract_info("DDP00PFBEXM051201").delivery_end == date(2027, 3, 20)  # Esfand 1405

    def test_unknown_symbol_is_kept_as_other(self):
        info = contract_info("SOMETHING_ELSE")
        assert info.contract_type == "other" and info.hours is None


@pytest.mark.asyncio
async def test_value_and_energy_are_derived_like_iee_when_missing(db_session):
    await upsert_trades(db_session, [trade(MONTHLY, date(2026, 9, 9), 60_000.0, volume=3_850.0, source="tsetmc")])
    await db_session.commit()
    row = (await db_session.execute(select(FreePowerDaily))).scalar_one()
    assert row.energy_kwh == 3_850 * 720
    assert row.value == 60_000 * 3_850 * 720
    assert row.contract_type == "monthly" and row.delivery_start == date(2026, 9, 23)


@pytest.mark.asyncio
async def test_iee_row_wins_and_tsetmc_never_overwrites_it(db_session):
    day = date(2026, 11, 11)
    live = trade(MONTHLY, day, 85_000.0, trades=10, source="tsetmc")
    live.last_price = 84_999.0
    await upsert_trades(db_session, [live])
    await db_session.commit()
    row = (await db_session.execute(select(FreePowerDaily))).scalar_one()
    assert (row.source, row.price) == ("tsetmc", 85_000.0)

    await upsert_trades(db_session, [trade(MONTHLY, day, 89_446.0, trades=27, source="iee")])
    await db_session.commit()
    await db_session.refresh(row)
    assert (row.source, row.price, row.trades) == ("iee", 89_446.0, 27)
    assert row.last_price == 84_999.0  # IEE has no last-trade price; TSETMC's is kept

    await upsert_trades(db_session, [trade(MONTHLY, day, 70_000.0, trades=30, source="tsetmc")])
    await db_session.commit()
    await db_session.refresh(row)
    assert (row.source, row.price) == ("iee", 89_446.0)


@pytest.mark.asyncio
async def test_daily_aggregates_weight_by_energy_and_flag_provisional_days(db_session):
    day1, day2 = date(2026, 11, 10), date(2026, 11, 11)
    await upsert_trades(
        db_session,
        [
            trade(MONTHLY, day1, 60_000.0, volume=100.0),  # 72,000 kWh
            trade(WEEKLY, day1, 40_000.0, volume=100.0),  # 16,800 kWh
            trade(MONTHLY, day2, 61_000.0, volume=100.0, source="tsetmc"),
        ],
    )
    await db_session.commit()
    rows = await daily_aggregates(db_session, "all")
    assert [r.day for r in rows] == [day1, day2]
    assert rows[0].price == pytest.approx((60_000 * 72_000 + 40_000 * 16_800) / 88_800)
    assert rows[0].contracts == 2 and not rows[0].provisional
    assert rows[1].provisional
    weekly = await daily_aggregates(db_session, "weekly")
    assert [(r.day, r.price) for r in weekly] == [(day1, 40_000.0)]


def _iee_quote(symbol: str, day: date, price: float, trades: int) -> MarketQuote:
    return MarketQuote(
        source_id="iee_new",
        source_symbol=symbol,
        observed_at=datetime(day.year, day.month, day.day, tzinfo=timezone.utc),
        last_price=price,
        volume=100.0,
        transaction_count=trades,
        raw={
            "date": free_power.jalali(day),
            "energySymbol": symbol,
            "closingPrice": f"{price:,.0f}",
            "tradeNo": str(trades),
            "tradeVolumeTooltip": "100",
        },
    )


def _tsetmc_snapshot(symbol: str, observed_at: datetime, trade_day: date, price: float, trades: int) -> MarketQuote:
    return MarketQuote(
        source_id="tsetmc",
        source_symbol=symbol,
        observed_at=observed_at,
        last_price=price,
        transaction_count=trades,
        raw={
            "finalLastDate": int(trade_day.strftime("%Y%m%d")),
            "pClosing": price,
            "zTotTran": float(trades),
            "qTotTran5J": 100.0,
        },
    )


@pytest.mark.asyncio
async def test_seed_carries_over_iee_history_and_unconfirmed_tsetmc_days(db_session):
    symbol = future_monthly()
    today = datetime.now(timezone.utc).replace(hour=8, minute=0, second=0, microsecond=0)
    yesterday = (today - timedelta(days=1)).date()
    db_session.add(_iee_quote(symbol, yesterday, 87_136.0, 20))
    # TSETMC: yesterday (IEE has it - ignored), today twice (latest wins).
    db_session.add(_tsetmc_snapshot(symbol, today - timedelta(days=1), yesterday, 80_000.0, 5))
    db_session.add(_tsetmc_snapshot(symbol, today, today.date(), 88_000.0, 3))
    db_session.add(_tsetmc_snapshot(symbol, today + timedelta(minutes=30), today.date(), 89_000.0, 6))
    # An old TSETMC daily-list row (no finalLastDate) - never used.
    db_session.add(
        MarketQuote(
            source_id="tsetmc", source_symbol=symbol, observed_at=datetime(2025, 8, 12, tzinfo=timezone.utc),
            last_price=64_000.0, transaction_count=3, raw={"dEven": 20250812, "pClosing": 64000.0, "zTotTran": 3.0},
        )
    )
    await db_session.commit()

    assert await seed_from_market_quotes(db_session) == 2
    rows = {(r.trade_date, r.source): r for r in (await db_session.execute(select(FreePowerDaily))).scalars()}
    assert set(rows) == {(yesterday, "iee"), (today.date(), "tsetmc")}
    assert rows[(yesterday, "iee")].price == 87_136.0
    assert rows[(today.date(), "tsetmc")].price == 89_000.0
    assert await seed_from_market_quotes(db_session) == 0  # once only


@pytest.mark.asyncio
async def test_agreement_compares_tsetmcs_last_figures_with_iee(db_session):
    symbol = future_monthly()
    now = datetime.now(timezone.utc).replace(hour=12, minute=0, second=0, microsecond=0)
    d1, d2, d3 = ((now - timedelta(days=k)).date() for k in (3, 2, 1))
    for d, live_price, live_trades, iee_price, iee_trades in (
        (d1, 50_000.0, 10, 50_000.0, 10),  # matched
        (d2, 48_000.0, 4, 50_500.0, 12),  # followed only part of the day
        (d3, 52_000.0, 9, 55_000.0, 9),  # same trades, different price
    ):
        db_session.add(_tsetmc_snapshot(symbol, datetime(d.year, d.month, d.day, 11, tzinfo=timezone.utc), d, live_price, live_trades))
        await upsert_trades(db_session, [trade(symbol, d, iee_price, trades=iee_trades, source="iee")])
    await db_session.commit()

    result = await source_agreement(db_session, days=30)
    assert (result["checked"], result["matched"], result["incomplete"], result["mismatched"]) == (3, 1, 1, 1)
    by_day = {i["day"]: i for i in result["items"]}
    assert by_day[d3]["diff_pct"] == pytest.approx((52_000 / 55_000 - 1) * 100)
