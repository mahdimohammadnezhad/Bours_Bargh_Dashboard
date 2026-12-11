from datetime import date, datetime, timedelta, timezone

import httpx
import jdatetime
import pytest

from app.collectors import iee_collector
from app.collectors.base import BaseCollector, NormalizedQuote
from app.collectors.iee_collector import IEEFreePowerCollector, year_window
from app.collectors.tsetmc_collector import TSETMCCollector
from app.services.market_service import quote_fingerprint
from app.services.weather import tehran_today
from tests.factories import future_monthly

# Shaped exactly like real responses captured live on 2026-09-05 from
# tsetmc.ir's "بورس انرژی ایران" > "برق آزاد" tab via Playwright network
# capture (not guessed - see docs/DATA_SOURCES.md) - mocks used only in
# tests, per project rule that mock data is never allowed in production
# code paths.
# Live capture 2026-10-21 (tsetmc.ir showed: physical 95.982 B, 3 trades,
# forward 0, total 95.982 B).
SAMPLE_OVERVIEW = {
    "powerOverview": {
        "totalCount": 3,
        "totalValue": 95981760000.0,
        "mazadCount": 0,
        "mazadValue": 0.0,
        "f60_MarketActivityQTotCap": 0.0,
        "dggPlus60_MarketActivityQTotCap": 95981760000.0,
        "f60_MarketActivityZTotTran": 0.0,
        "marketStateTitle": "بسته",
    }
}
SAMPLE_DEMAND = {
    "bestLimitsTop": [
        {
            "insCode": "24591292296063193",
            "title": "بارپايه هفتگي 14050621",
            "powerInstrumentDate": {"loadType": 0, "energySymbol": "DDP00PFBEXW050621"},
            "val": 16800000000.00,
            "qTitMeDem": 2000,
            "zOrdMeDem": 1,
            "pMeDem": 50000.000,
            "pMeOf": 0.0,
            "zOrdMeOf": 0,
            "qTitMeOf": 0,
        }
    ]
}
SAMPLE_SUPPLY = {
    "bestLimitsTop": [
        {
            "insCode": "25228469814401417",
            "title": "بارپايه ماهانه 14050701",
            "powerInstrumentDate": {"loadType": 0, "energySymbol": "DDP00PFBEXM050701"},
            "val": 448200000000.00,
            "qTitMeDem": 0,
            "zOrdMeDem": 0,
            "pMeDem": 0.0,
            "pMeOf": 50000.000,
            "zOrdMeOf": 4,
            "qTitMeOf": 12450,
        },
        {
            "insCode": "12294662990767012",
            "title": "بارپايه ماهانه 14050801",
            "powerInstrumentDate": {"loadType": 0, "energySymbol": "DDP00PFBEXM050801"},
            "val": 63000000000.00,
            "qTitMeDem": 0,
            "zOrdMeDem": 0,
            "pMeDem": 0.0,
            "pMeOf": 50000.000,
            "zOrdMeOf": 1,
            "qTitMeOf": 1750,
        },
    ]
}
SAMPLE_CONTRACTS = {
    "24591292296063193": {
        "closingPriceInfo": {
            "pClosing": 59000.00,
            "pDrCotVal": 59000.00,
            "zTotTran": 2.0,
            "qTotTran5J": 300.0,
            "qTotCap": 2973600000.00,
        }
    }
}
SAMPLE_TSETMC_RAW = {
    "overview": SAMPLE_OVERVIEW,
    "demand": SAMPLE_DEMAND,
    "supply": SAMPLE_SUPPLY,
    "contracts": SAMPLE_CONTRACTS,
}


def _compact(d: date) -> int:
    return int(d.strftime("%Y%m%d"))


class TestTSETMCCollectorParse:
    def test_parses_free_power_overview(self):
        quotes = TSETMCCollector().parse(SAMPLE_TSETMC_RAW)
        overview = next(q for q in quotes if q.source_symbol == "TSETMC_FREE_POWER_OVERVIEW")
        # The site's "ارزش کل معاملات برق آزاد" (physical + forward).
        assert overview.value == 95981760000.0
        assert overview.transaction_count == 3
        assert overview.raw["marketStateTitle"] == "بسته"

    def test_overview_total_counts_forward_trades_too(self):
        # Live capture 2026-10-11: all trades were forward ("سلف"), none physical.
        forward_day = {
            "powerOverview": {
                **SAMPLE_OVERVIEW["powerOverview"],
                "totalCount": 0,
                "totalValue": 0.0,
                "f60_MarketActivityQTotCap": 265090356000.0,
                "dggPlus60_MarketActivityQTotCap": 265090356000.0,
                "f60_MarketActivityZTotTran": 7.0,
            }
        }
        overview = TSETMCCollector()._parse_overview(forward_day)
        assert overview.value == 265090356000.0
        assert overview.transaction_count == 7

    def test_missing_order_book_levels_become_explicit_empty_rows(self):
        # One bid on the site -> levels 2-4 must be cleared, not left stale.
        by_symbol = {q.source_symbol: q for q in TSETMCCollector().parse(SAMPLE_TSETMC_RAW)}
        assert by_symbol["TSETMC_FREE_DEMAND_L1"].last_price == 50000.0
        for level in (2, 3, 4):
            empty = by_symbol[f"TSETMC_FREE_DEMAND_L{level}"]
            assert empty.last_price is None and empty.raw == {"empty": True}

    def test_parses_demand_and_supply_price_levels(self):
        by_symbol = {q.source_symbol: q for q in TSETMCCollector().parse(SAMPLE_TSETMC_RAW)}
        demand_l1 = by_symbol["TSETMC_FREE_DEMAND_L1"]
        assert demand_l1.last_price == 50000.0  # from pMeDem, not pMeOf
        assert demand_l1.volume == 2000.0
        assert demand_l1.transaction_count == 1
        supply_l1 = by_symbol["TSETMC_FREE_SUPPLY_L1"]
        assert supply_l1.last_price == 50000.0  # from pMeOf
        assert supply_l1.volume == 12450.0
        assert supply_l1.transaction_count == 4
        assert by_symbol["TSETMC_FREE_SUPPLY_L2"].value == 63000000000.0

    def test_parses_per_contract_current_price(self):
        quotes = TSETMCCollector().parse(SAMPLE_TSETMC_RAW)
        contract = next(q for q in quotes if q.source_symbol == "DDP00PFBEXW050621")
        assert contract.last_price == 59000.0
        assert contract.transaction_count == 2

    def _contract_quote(self, **info):
        raw = {**SAMPLE_TSETMC_RAW, "contracts": {"24591292296063193": {"closingPriceInfo": info}}}
        return next(q for q in TSETMCCollector().parse(raw) if q.source_symbol == "DDP00PFBEXW050621")

    def test_contract_change_is_computed_against_yesterdays_price(self):
        # Live 2026-10-11 values: priceChange stays 0.0 mid-session.
        q = self._contract_quote(pClosing=67937.0, pDrCotVal=67000.0, priceChange=0.0, priceYesterday=45000.0, zTotTran=8.0)
        assert q.price_change == 22937.0
        assert q.price_change_percent == pytest.approx(50.97, abs=0.01)

    def test_placeholder_yesterday_price_gives_no_change_instead_of_a_huge_one(self):
        # First trading day: priceYesterday=1.0 would otherwise mean +8,524,300%.
        q = self._contract_quote(pClosing=85244.0, pDrCotVal=87610.0, priceChange=0.0, priceYesterday=1.0, zTotTran=81.0)
        assert q.last_price == 85244.0
        assert q.price_change is None and q.price_change_percent is None

    def test_placeholder_price_of_one_is_not_shown_as_a_price(self):
        q = self._contract_quote(pClosing=1.0, pDrCotVal=1.0, priceYesterday=1.0, zTotTran=0.0)
        assert q.last_price is None and q.close_price is None

    def test_unparseable_numeric_field_becomes_none_not_crash(self):
        broken = {
            **SAMPLE_TSETMC_RAW,
            "overview": {"powerOverview": {**SAMPLE_OVERVIEW["powerOverview"], "dggPlus60_MarketActivityQTotCap": "not-a-number"}},
        }
        overview = next(q for q in TSETMCCollector().parse(broken) if q.source_symbol == "TSETMC_FREE_POWER_OVERVIEW")
        assert overview.value is None

    def test_empty_payload_returns_empty_list(self):
        assert TSETMCCollector().parse({}) == []
        assert TSETMCCollector().parse([]) == []
        assert TSETMCCollector().parse_trades({}) == []


class TestTSETMCDailyTrades:
    """The live half of free_power_daily: each listed contract's day so far."""

    symbol = future_monthly()  # still tradable today

    def _trades(self, **info):
        row = {**SAMPLE_SUPPLY["bestLimitsTop"][0], "powerInstrumentDate": {"loadType": 0, "energySymbol": self.symbol}}
        raw = {
            **SAMPLE_TSETMC_RAW,
            "supply": {"bestLimitsTop": [row]},
            "contracts": {"25228469814401417": {"closingPriceInfo": info}},
        }
        return TSETMCCollector().parse_trades(raw)

    def test_contract_trading_today_becomes_a_provisional_daily_row(self):
        today = tehran_today()
        # Live 2026-11-11 values for the 1405/09 monthly contract.
        [trade] = self._trades(
            finalLastDate=_compact(today), pClosing=89446.0, pDrCotVal=84999.0, priceMin=84999.0,
            priceMax=90000.0, zTotTran=27.0, qTotTran5J=28782.0, qTotCap=1853589404160.0,
        )
        assert trade.symbol == self.symbol  # merged with IEE on energySymbol, not insCode
        assert trade.trade_date == today
        assert trade.source == "tsetmc"
        assert trade.price == 89446.0 and trade.last_price == 84999.0
        assert (trade.min_price, trade.max_price) == (84999.0, 90000.0)
        assert trade.volume == 28782.0 and trade.trades == 27
        assert trade.value is None  # derived from the contract's hours when stored, like IEE's

    def test_untraded_contract_gives_no_row(self):
        assert self._trades(finalLastDate=_compact(tehran_today()), pClosing=1.0, zTotTran=0.0) == []

    def test_yesterdays_figures_keep_their_own_date(self):
        # Before today's first trade, the info still describes the last trading day.
        yesterday = tehran_today() - timedelta(days=1)
        [trade] = self._trades(finalLastDate=_compact(yesterday), pClosing=87136.0, zTotTran=20.0, qTotTran5J=6990.0)
        assert trade.trade_date == yesterday

    def test_old_days_are_left_to_iee(self):
        # TSETMC reuses insCodes; an old finalLastDate may belong to another contract.
        old = tehran_today() - timedelta(days=30)
        assert self._trades(finalLastDate=_compact(old), pClosing=64000.0, zTotTran=3.0, qTotTran5J=6000.0) == []

    def test_contract_past_its_delivery_gives_no_row(self):
        # The 1405/07 monthly contract ended 2026-10-22; a later date is another contract's.
        raw = {**SAMPLE_TSETMC_RAW, "contracts": {"25228469814401417": {"closingPriceInfo": {
            "finalLastDate": _compact(tehran_today()), "pClosing": 5e4, "zTotTran": 1}}}}
        assert tehran_today() > date(2026, 10, 22)
        assert TSETMCCollector().parse_trades(raw) == []

    def test_contract_without_known_symbol_is_skipped(self):
        raw = {**SAMPLE_TSETMC_RAW, "contracts": {"999": {"closingPriceInfo": {"finalLastDate": _compact(tehran_today()), "pClosing": 5e4, "zTotTran": 1}}}}
        assert TSETMCCollector().parse_trades(raw) == []


# Trimmed to 2 of the 261 rows seen live on 2026-09-05 from
# https://webapi.iee.ir/api/PowerMarket/GetDerivativeFreePowerMarketStatistics
SAMPLE_IEE_STATS = {
    "results": [
        {
            "date": "1405/06/14",
            "energySymbol": "DDP00PFBEXW050621",
            "contract": "بارپايه هفتگي 14050621",
            "avgPrice": "59000",
            "maxPrice": "59,000",
            "minPrice": "59,000",
            "tradeNo": "2",
            "tradeVolumeTooltip": "300",
            "closingPrice": "59,000",
            "tradeValue": "2,973,600,000",
            "kiloWattHours": "50,400",
        },
        {
            "date": "1404/01/27",
            "energySymbol": "DDP00PFBEXM040201",
            "contract": "بارپايه ماهانه 14040201",
            "avgPrice": "63600",
            "maxPrice": "64,000",
            "minPrice": "62,000",
            "tradeNo": "4",
            "tradeVolumeTooltip": "5,000",
            "closingPrice": "63,600",
            "tradeValue": "236,592,000,000",
            "kiloWattHours": "3,720,000",
        },
    ],
    "isSuccess": True,
    "pagedMetaData": [{"totalCount": 261}],
}


class TestIEEFreePowerCollector:
    def test_parses_statistics_rows_into_final_daily_trades(self):
        trades = IEEFreePowerCollector().parse_trades({"rows": SAMPLE_IEE_STATS["results"]})
        weekly = next(t for t in trades if t.symbol == "DDP00PFBEXW050621")
        assert weekly.source == "iee"
        assert weekly.trade_date == date(2026, 9, 5)  # 1405/06/14
        assert weekly.price == 59000.0 and weekly.trades == 2 and weekly.volume == 300.0
        assert weekly.energy_kwh == 50400.0 and weekly.value == 2973600000.0
        monthly = next(t for t in trades if t.symbol == "DDP00PFBEXM040201")
        assert (monthly.min_price, monthly.max_price) == (62000.0, 64000.0)

    def test_days_without_trades_are_not_observations(self):
        # Untraded days carry a placeholder closing price ("1", or the previous close).
        row = {**SAMPLE_IEE_STATS["results"][0], "tradeNo": "0", "closingPrice": "1"}
        assert IEEFreePowerCollector().parse_trades({"rows": [row]}) == []

    def test_quotes_are_not_produced(self):
        assert IEEFreePowerCollector().parse({"rows": SAMPLE_IEE_STATS["results"]}) == []

    def test_full_history_first_then_only_the_current_year(self):
        collector = IEEFreePowerCollector()
        mehr = jdatetime.date(1405, 7, 20)
        assert collector.years_to_fetch(mehr) == [1404, 1405]
        collector.history_synced = True
        assert collector.years_to_fetch(mehr) == [1405]
        assert collector.years_to_fetch(jdatetime.date(1406, 1, 10)) == [1405, 1406]

    def test_year_window_stops_at_today(self):
        today = jdatetime.date(1405, 8, 21)
        assert year_window(1404, today) == ("1404/01/01", "1404/12/29")
        assert year_window(1405, today) == ("1405/01/01", "1405/08/21")

    def test_sync_interval_and_faster_retry_after_a_failure(self):
        from app.core.config import get_settings

        settings = get_settings()
        collector = IEEFreePowerCollector()
        assert collector.min_poll_interval == settings.IEE_SYNC_INTERVAL_SECONDS
        collector.state.consecutive_failures = 1
        assert collector.min_poll_interval == settings.IEE_RETRY_INTERVAL_SECONDS

    @pytest.mark.asyncio
    async def test_fetch_raw_requests_one_jalali_year_per_call(self, respx_mock, monkeypatch):
        monkeypatch.setattr(iee_collector, "REQUEST_SPACING_SECONDS", 0)
        collector = IEEFreePowerCollector()
        route = respx_mock.get(f"{collector.base_url}{iee_collector.STATISTICS_PATH}").mock(
            return_value=httpx.Response(200, json=SAMPLE_IEE_STATS)
        )
        async with httpx.AsyncClient() as client:
            raw = await collector.fetch_raw(client)
        this_year = jdatetime.date.fromgregorian(date=tehran_today()).year
        assert route.call_count == this_year - iee_collector.EARLIEST_JALALI_YEAR + 1
        assert route.calls[0].request.url.params["FromDate"] == "1404/01/01"
        assert route.calls[0].request.url.params["ToDate"] == "1404/12/29"
        assert len(raw["rows"]) == 2 * route.call_count
        assert collector.history_synced

    @pytest.mark.asyncio
    async def test_unsuccessful_report_is_an_error_not_an_empty_history(self, respx_mock, monkeypatch):
        monkeypatch.setattr(iee_collector, "REQUEST_SPACING_SECONDS", 0)
        collector = IEEFreePowerCollector()
        respx_mock.get(f"{collector.base_url}{iee_collector.STATISTICS_PATH}").mock(
            return_value=httpx.Response(200, json={"isSuccess": False, "results": None})
        )
        async with httpx.AsyncClient() as client:
            result = await collector.run_cycle(client)
        assert result.status == "error"
        assert not collector.history_synced


class TestNormalizedQuoteValidity:
    def test_negative_price_is_invalid(self):
        q = NormalizedQuote(source_id="x", source_symbol="a", observed_at=datetime.now(timezone.utc), last_price=-1)
        assert not q.is_valid()

    def test_far_future_timestamp_is_invalid(self):
        q = NormalizedQuote(source_id="x", source_symbol="a", observed_at=datetime.now(timezone.utc) + timedelta(days=1))
        assert not q.is_valid()

    def test_normal_quote_is_valid(self):
        q = NormalizedQuote(source_id="x", source_symbol="a", observed_at=datetime.now(timezone.utc), last_price=100, volume=10)
        assert q.is_valid()


class _FlakyCollector(BaseCollector):
    """Test double: fails a configurable number of times, then succeeds."""

    source_id = "flaky"
    name = "Flaky Test Collector"
    base_url = "http://example.invalid"
    configured = True

    def __init__(self, fail_times: int) -> None:
        super().__init__()
        self._fail_times = fail_times
        self._calls = 0

    async def fetch_raw(self, client: httpx.AsyncClient):
        self._calls += 1
        if self._calls <= self._fail_times:
            raise httpx.ConnectError("simulated connection failure")
        return {"ok": [{"insCode": "X", "pDrCotVal": "1"}]}

    def parse(self, raw):
        return [
            NormalizedQuote(
                source_id=self.source_id,
                source_symbol=item["insCode"],
                observed_at=datetime.now(timezone.utc),
                last_price=float(item["pDrCotVal"]),
            )
            for item in raw.get("ok", [])
        ]


class TestCircuitBreakerAndBackoff:
    @pytest.mark.asyncio
    async def test_repeated_failures_open_the_circuit(self):
        from app.core.config import get_settings

        settings = get_settings()
        collector = _FlakyCollector(fail_times=999)

        async with httpx.AsyncClient() as client:
            for _ in range(settings.CIRCUIT_BREAKER_FAILURE_THRESHOLD):
                result = await collector.run_cycle(client)
                assert result.status == "error"

        assert collector.state.status == "down"
        assert collector._circuit_is_open()

        # While open, run_cycle must short-circuit without calling fetch_raw again.
        calls_before = collector._calls
        async with httpx.AsyncClient() as client:
            result = await collector.run_cycle(client)
        assert result.status == "skipped"
        assert collector._calls == calls_before

    @pytest.mark.asyncio
    async def test_recovers_after_transient_failures_within_retry_budget(self):
        from app.core.config import get_settings

        settings = get_settings()
        assert settings.MAX_RETRIES >= 2
        collector = _FlakyCollector(fail_times=settings.MAX_RETRIES - 1)

        async with httpx.AsyncClient() as client:
            result = await collector.run_cycle(client)

        assert result.status == "success"
        assert collector.state.status == "healthy"
        assert collector.state.consecutive_failures == 0


def test_only_the_two_free_power_sources_are_collected():
    from app.collectors.manager import CollectorManager
    from app.core.config import get_settings

    manager = CollectorManager()
    by_id = {c.source_id: c for c in manager.collectors}
    assert set(by_id) == {"tsetmc", "iee_new"}
    # IEE is a periodic history sync, not a live poll; TSETMC keeps the live interval.
    assert manager._effective_interval(by_id["iee_new"]) >= get_settings().IEE_SYNC_INTERVAL_SECONDS
    assert by_id["tsetmc"].min_poll_interval == 0.0


class TestQuoteFingerprint:
    def test_ignores_observation_time(self):
        now = datetime.now(timezone.utc)
        q1 = NormalizedQuote(source_id="s", source_symbol="a", observed_at=now, last_price=1)
        q2 = NormalizedQuote(source_id="s", source_symbol="a", observed_at=now + timedelta(seconds=5), last_price=1)
        assert quote_fingerprint(q1) == quote_fingerprint(q2)

    def test_changed_price_changes_fingerprint(self):
        now = datetime.now(timezone.utc)
        q1 = NormalizedQuote(source_id="s", source_symbol="a", observed_at=now, last_price=1)
        q2 = NormalizedQuote(source_id="s", source_symbol="a", observed_at=now, last_price=2)
        assert quote_fingerprint(q1) != quote_fingerprint(q2)

    def test_raw_only_change_changes_fingerprint(self):
        # e.g. the market flipping from open to closed with totals unchanged.
        now = datetime.now(timezone.utc)
        q1 = NormalizedQuote(source_id="s", source_symbol="a", observed_at=now, value=1, raw={"marketStateTitle": "باز"})
        q2 = NormalizedQuote(source_id="s", source_symbol="a", observed_at=now, value=1, raw={"marketStateTitle": "بسته"})
        assert quote_fingerprint(q1) != quote_fingerprint(q2)


@pytest.mark.asyncio
async def test_tsetmc_collector_fetch_raw_uses_mocked_http(respx_mock):
    from app.collectors.tsetmc_collector import BASE_LOAD_TYPE, BEST_LIMITS_TOP, FREE_POWER_FLOW_ID

    collector = TSETMCCollector()
    base = collector.base_url
    respx_mock.get(f"{base}/Energy/GetPowerOverview/{FREE_POWER_FLOW_ID}").mock(
        return_value=httpx.Response(200, json=SAMPLE_OVERVIEW)
    )
    respx_mock.get(f"{base}/BestLimits/GetBestLimitsTopPower/EnergyPowerBuy/{FREE_POWER_FLOW_ID}/{BEST_LIMITS_TOP}/{BASE_LOAD_TYPE}").mock(
        return_value=httpx.Response(200, json=SAMPLE_DEMAND)
    )
    respx_mock.get(f"{base}/BestLimits/GetBestLimitsTopPower/EnergyPowerSell/{FREE_POWER_FLOW_ID}/{BEST_LIMITS_TOP}/{BASE_LOAD_TYPE}").mock(
        return_value=httpx.Response(200, json=SAMPLE_SUPPLY)
    )
    all_ins_codes = ["24591292296063193", "25228469814401417", "12294662990767012"]
    for ins_code in all_ins_codes:
        respx_mock.get(f"{base}/ClosingPrice/GetClosingPriceInfo/{ins_code}").mock(
            return_value=httpx.Response(200, json=SAMPLE_CONTRACTS.get(ins_code, {"closingPriceInfo": {}}))
        )

    async with httpx.AsyncClient() as client:
        raw = await collector.fetch_raw(client)

    assert raw["overview"] == SAMPLE_OVERVIEW
    assert raw["demand"] == SAMPLE_DEMAND
    assert raw["supply"] == SAMPLE_SUPPLY
    assert set(raw["contracts"].keys()) == set(all_ins_codes)
    assert "daily_history" not in raw  # TSETMC's per-contract history is not used (insCode reuse)
