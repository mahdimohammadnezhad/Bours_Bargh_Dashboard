"""Iran Energy Exchange (IEE) collector - the Free Power market's history.

The delayed, authoritative half of the Free Power dataset: IEE's per-contract
daily statistics for the Free Power derivative (forward) market. TSETMC
supplies the same contracts live (tsetmc_collector.py); the two are merged
per contract and day in app/services/free_power.py, IEE's rows winning.

VERIFIED against live responses - see docs/DATA_SOURCES.md. Found by driving
newsite.iee.ir's Statistics page (بازار برق > برق آزاد > مشتقه برق آزاد,
tab آمار) with Playwright + network interception:

    GET {base}/PowerMarket/GetDerivativeFreePowerMarketStatistics
        ?Lang=fa&start=0&PageNumber=1&PageSize=<n>
        &FromDate=<jalali Y/M/D>&ToDate=<jalali Y/M/D>
    -> {"results": [{"date": "1405/06/14", "energySymbol": "DDP00PFBEXW050621",
                      "contract": "بارپايه هفتگي 14050621",
                      "avgPrice": "59000", "maxPrice": "59,000",
                      "minPrice": "59,000", "tradeNo": "2",
                      "tradeVolumeTooltip": "300", "closingPrice": "59,000",
                      "tradeValue": "2,973,600,000",
                      "kiloWattHours": "50,400"}, ...],
        "isSuccess": true, ...}

The report has no data before 1404/01/27 for this market (checked from
1390/01/01). A whole-history request stopped working by 2026-10-11 (~32s,
then HTTP 400), while one-Jalali-year windows answer in seconds - so it is
read one Jalali year per request: the full history once per process start,
then only the current year (plus the previous one during Farvardin) every
IEE_SYNC_INTERVAL_SECONDS. IEE's WAF answers request bursts with 403, hence
the spacing between requests and the long interval.
"""

import asyncio
from datetime import timedelta
from typing import Any

import httpx
import jdatetime

from app.collectors.base import BaseCollector, DailyTrade, NormalizedQuote
from app.core.config import get_settings
from app.core.logging import get_logger
from app.services.free_power import iee_trade
from app.services.weather import tehran_today

settings = get_settings()
logger = get_logger(__name__)

STATISTICS_PATH = "/PowerMarket/GetDerivativeFreePowerMarketStatistics"
EARLIEST_JALALI_YEAR = 1404
REQUEST_SPACING_SECONDS = 2.0

_HEADERS = {
    "User-Agent": "Mozilla/5.0 (compatible; ElectricityMarketDashboard/1.0; +data-collector)",
    "Accept": "application/json",
}


def year_window(jalali_year: int, today: jdatetime.date) -> tuple[str, str]:
    """('YYYY/01/01', last day of that year or today, whichever is earlier)."""
    start = jdatetime.date(jalali_year, 1, 1)
    end = min(jdatetime.date(jalali_year + 1, 1, 1) - timedelta(days=1), today)
    return start.strftime("%Y/%m/%d"), end.strftime("%Y/%m/%d")


class IEEFreePowerCollector(BaseCollector):
    source_id = "iee_new"
    name = "IEE — Free Power statistics"
    base_url = settings.IEE_NEW_BASE_URL
    configured = True

    def __init__(self) -> None:
        super().__init__()
        self.history_synced = False

    @property
    def min_poll_interval(self) -> float:  # type: ignore[override]
        # A failed sync is retried after a couple of minutes, not a full interval.
        if self.state.consecutive_failures:
            return settings.IEE_RETRY_INTERVAL_SECONDS
        return settings.IEE_SYNC_INTERVAL_SECONDS

    def years_to_fetch(self, today: jdatetime.date) -> list[int]:
        if not self.history_synced:
            return list(range(EARLIEST_JALALI_YEAR, today.year + 1))
        # Early Farvardin: last year's final days may still be published.
        return [today.year - 1, today.year] if today.month == 1 else [today.year]

    async def fetch_raw(self, client: httpx.AsyncClient) -> Any:
        today = jdatetime.date.fromgregorian(date=tehran_today())
        rows: list[dict] = []
        for i, year in enumerate(self.years_to_fetch(today)):
            if i:
                await asyncio.sleep(REQUEST_SPACING_SECONDS)
            from_date, to_date = year_window(year, today)
            response = await client.get(
                f"{self.base_url}{STATISTICS_PATH}",
                params={
                    "Lang": "fa",
                    "start": "0",
                    "PageNumber": "1",
                    "PageSize": "10000",
                    "FromDate": from_date,
                    "ToDate": to_date,
                },
                headers=_HEADERS,
                timeout=30.0,
            )
            response.raise_for_status()
            body = response.json()
            if not isinstance(body, dict) or not body.get("isSuccess"):
                raise ValueError(f"IEE statistics {year}: isSuccess=false")
            results = body.get("results")
            rows.extend(r for r in results or [] if isinstance(r, dict))
        self.history_synced = True
        return {"rows": rows}

    def parse(self, raw: Any) -> list[NormalizedQuote]:
        return []

    def parse_trades(self, raw: Any) -> list[DailyTrade]:
        rows = raw.get("rows") if isinstance(raw, dict) else None
        trades: list[DailyTrade] = []
        for row in rows or []:
            try:
                trade = iee_trade(row)
            except Exception as exc:  # noqa: BLE001 - one bad row must not drop the batch
                logger.warning("iee: skipping unparseable statistics row: %s", exc)
                continue
            if trade is not None:
                trades.append(trade)
        return trades
