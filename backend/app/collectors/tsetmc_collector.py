"""TSETMC Energy Exchange (electricity) collector - Free Power ("برق آزاد") market.

The live half of the Free Power dataset: what is trading right now. IEE
supplies the history of the same contracts (iee_collector.py); the two are
merged per contract and day in app/services/free_power.py.

VERIFIED against live responses - endpoints and parameters were captured
via real browser network traffic (Playwright + network interception) while
navigating tsetmc.ir's "بورس انرژی ایران" > "برق آزاد" tab. See
docs/DATA_SOURCES.md for the investigation notes and sample payloads.

`flow=60` is the Free electricity market (flow=64 is TSETMC's general
"Power" board) - confirmed by flow=60's aggregate numbers from
`GetPowerOverview` matching a specific contract's own `GetClosingPriceInfo`
numbers exactly on days when only one contract traded.

Endpoints, all under {base} = https://cdn.tsetmc.com/api:

    GET /Energy/GetPowerOverview/60
        -> {"powerOverview": {"totalCount", "totalValue", "mazadCount",
             "mazadValue", "f60_MarketActivityQTotCap",
             "f60_MarketActivityZTotTran", "marketStateTitle", ...}}
        "بازار برق آزاد در یک نگاه" (Free Power Market At a Glance).

    GET /BestLimits/GetBestLimitsTopPower/EnergyPowerBuy/60/4/0
    GET /BestLimits/GetBestLimitsTopPower/EnergyPowerSell/60/4/0
        -> {"bestLimitsTop": [{"insCode", "title",
             "powerInstrumentDate": {"loadType": 0, "energySymbol", ...},
             "pMeDem", "qTitMeDem", "zOrdMeDem",   (demand/buy side)
             "pMeOf", "qTitMeOf", "zOrdMeOf",       (offer/sell side)
             "val"}, ...]}
        Best bids ("برترین قیمت تقاضا - بار پایه") and offers ("برترین قیمت
        عرضه - بار پایه"); the trailing `/0` is loadType 0 = base load.

    GET /ClosingPrice/GetClosingPriceInfo/{insCode}
        Per-contract day so far: pClosing (volume-weighted price), pDrCotVal
        (last trade), priceMin/priceMax, zTotTran (trades), qTotTran5J
        (MW traded) and finalLastDate (the trading day these figures are
        for - yesterday's until today's first trade).

Not used: `GetClosingPriceDailyList/{insCode}` (per-contract daily history).
TSETMC reuses insCodes for later contracts, so that history mixes in other
contracts' days under the new symbol; IEE's report is the history instead.
"""

from datetime import datetime, timezone
from typing import Any

import httpx

from app.collectors.base import BaseCollector, DailyTrade, NormalizedQuote
from app.core.config import get_settings
from app.core.logging import get_logger
from app.services.free_power import tsetmc_trade
from app.services.weather import tehran_today

settings = get_settings()
logger = get_logger(__name__)

FREE_POWER_FLOW_ID = 60
BEST_LIMITS_TOP = 4
BASE_LOAD_TYPE = 0

_HEADERS = {
    "User-Agent": "Mozilla/5.0 (compatible; ElectricityMarketDashboard/1.0; +data-collector)",
    "Accept": "application/json",
}


class TSETMCCollector(BaseCollector):
    source_id = "tsetmc"
    name = "TSETMC — Free Power live board"
    base_url = settings.TSETMC_BASE_URL
    configured = True

    async def fetch_raw(self, client: httpx.AsyncClient) -> Any:
        overview = await self._get(client, f"/Energy/GetPowerOverview/{FREE_POWER_FLOW_ID}")
        demand = await self._get(
            client, f"/BestLimits/GetBestLimitsTopPower/EnergyPowerBuy/{FREE_POWER_FLOW_ID}/{BEST_LIMITS_TOP}/{BASE_LOAD_TYPE}"
        )
        supply = await self._get(
            client, f"/BestLimits/GetBestLimitsTopPower/EnergyPowerSell/{FREE_POWER_FLOW_ID}/{BEST_LIMITS_TOP}/{BASE_LOAD_TYPE}"
        )

        contracts: dict[str, Any] = {}
        for ins_code in self._extract_ins_codes(demand) | self._extract_ins_codes(supply):
            try:
                contracts[ins_code] = await self._get(client, f"/ClosingPrice/GetClosingPriceInfo/{ins_code}")
            except httpx.HTTPError as exc:
                logger.warning("tsetmc: GetClosingPriceInfo failed for %s: %s", ins_code, exc)

        return {"overview": overview, "demand": demand, "supply": supply, "contracts": contracts}

    async def _get(self, client: httpx.AsyncClient, path: str) -> Any:
        response = await client.get(f"{self.base_url}{path}", timeout=settings.HTTP_TIMEOUT_SECONDS, headers=_HEADERS)
        response.raise_for_status()
        return response.json()

    @staticmethod
    def _extract_ins_codes(best_limits_raw: Any) -> set[str]:
        rows = best_limits_raw.get("bestLimitsTop") if isinstance(best_limits_raw, dict) else None
        if not isinstance(rows, list):
            return set()
        return {row["insCode"] for row in rows if isinstance(row, dict) and row.get("insCode")}

    @staticmethod
    def _extract_symbol_map(best_limits_raw: Any) -> dict[str, str]:
        rows = best_limits_raw.get("bestLimitsTop") if isinstance(best_limits_raw, dict) else None
        if not isinstance(rows, list):
            return {}
        mapping: dict[str, str] = {}
        for row in rows:
            if not isinstance(row, dict) or not row.get("insCode"):
                continue
            symbol = (row.get("powerInstrumentDate") or {}).get("energySymbol")
            if symbol:
                mapping[row["insCode"]] = symbol
        return mapping

    def _symbol_map(self, raw: dict) -> dict[str, str]:
        # energySymbol (e.g. "DDP00PFBEXW050621") is the identifier IEE's
        # statistics use for the same contract, so it is what both sources
        # are merged on - not TSETMC's opaque insCode.
        return {**self._extract_symbol_map(raw.get("demand")), **self._extract_symbol_map(raw.get("supply"))}

    def parse(self, raw: Any) -> list[NormalizedQuote]:
        if not isinstance(raw, dict):
            return []
        quotes: list[NormalizedQuote] = []

        overview = self._parse_overview(raw.get("overview"))
        if overview is not None:
            quotes.append(overview)

        quotes.extend(self._parse_best_limits(raw.get("demand"), side="DEMAND"))
        quotes.extend(self._parse_best_limits(raw.get("supply"), side="SUPPLY"))
        quotes.extend(self._parse_contracts(raw.get("contracts"), self._symbol_map(raw)))
        return quotes

    def parse_trades(self, raw: Any) -> list[DailyTrade]:
        """Each listed contract's trading day from its closing-price info."""
        if not isinstance(raw, dict) or not isinstance(raw.get("contracts"), dict):
            return []
        symbol_map = self._symbol_map(raw)
        today = tehran_today()
        trades: list[DailyTrade] = []
        for ins_code, payload in raw["contracts"].items():
            info = payload.get("closingPriceInfo") if isinstance(payload, dict) else None
            symbol = symbol_map.get(ins_code)
            if not isinstance(info, dict) or not symbol:
                continue
            try:
                trade = tsetmc_trade(symbol, info, today)
            except Exception as exc:  # noqa: BLE001 - one bad contract must not drop the rest
                logger.warning("tsetmc: skipping unparseable trade for %s: %s", symbol, exc)
                continue
            if trade is not None:
                trades.append(trade)
        return trades

    @staticmethod
    def _contract_symbol(ins_code: str, symbol_map: dict[str, str]) -> str:
        return symbol_map.get(ins_code) or f"INSCODE_{ins_code}"

    def _parse_overview(self, raw: Any) -> NormalizedQuote | None:
        if not isinstance(raw, dict):
            return None
        overview = raw.get("powerOverview") if isinstance(raw.get("powerOverview"), dict) else raw
        # The tsetmc.ir "بازار برق آزاد در یک نگاه" panel reads these fields
        # (matched row by row against the site on 2026-10-11 and 2026-10-21):
        #   totalValue / totalCount      -> physical Free market (فیزیکی)
        #   f60_MarketActivityQTotCap /
        #   f60_MarketActivityZTotTran   -> Free power forward ("سلف") trades
        #   dggPlus60_MarketActivityQTotCap -> total = physical + forward
        total_field = f"dggPlus{FREE_POWER_FLOW_ID}_MarketActivityQTotCap"
        if total_field not in overview:
            return None
        try:
            physical_count = self._to_int(overview.get("totalCount"))
            forward_count = self._to_int(overview.get(f"f{FREE_POWER_FLOW_ID}_MarketActivityZTotTran"))
            return NormalizedQuote(
                source_id=self.source_id,
                source_symbol="TSETMC_FREE_POWER_OVERVIEW",
                observed_at=datetime.now(timezone.utc),
                value=self._to_float(overview.get(total_field)),
                transaction_count=(physical_count or 0) + (forward_count or 0)
                if physical_count is not None or forward_count is not None
                else None,
                raw=overview,
            )
        except Exception as exc:  # noqa: BLE001
            logger.warning("tsetmc: skipping unparseable Free power overview: %s", exc)
            return None

    def _parse_best_limits(self, raw: Any, side: str) -> list[NormalizedQuote]:
        if not isinstance(raw, dict):
            return []
        rows = raw.get("bestLimitsTop")
        if not isinstance(rows, list):
            return []

        price_field, volume_field, count_field = (
            ("pMeDem", "qTitMeDem", "zOrdMeDem") if side == "DEMAND" else ("pMeOf", "qTitMeOf", "zOrdMeOf")
        )
        observed_at = datetime.now(timezone.utc)
        quotes: list[NormalizedQuote] = []
        # Always report all levels. When the book has fewer orders than
        # before, a missing level must become an explicit empty row - stored
        # quotes only change when written, so otherwise yesterday's bid stays
        # on screen as if it were live (seen 2026-10-21: one bid at 90,000 on
        # tsetmc.ir, three stale Oct-14 bids still shown under it).
        for level in range(len(rows) + 1, BEST_LIMITS_TOP + 1):
            quotes.append(
                NormalizedQuote(
                    source_id=self.source_id,
                    source_symbol=f"TSETMC_FREE_{side}_L{level}",
                    observed_at=observed_at,
                    raw={"empty": True},
                )
            )
        for level, row in enumerate(rows[:BEST_LIMITS_TOP], start=1):
            if not isinstance(row, dict):
                continue
            try:
                quotes.append(
                    NormalizedQuote(
                        source_id=self.source_id,
                        source_symbol=f"TSETMC_FREE_{side}_L{level}",
                        observed_at=observed_at,
                        last_price=self._to_float(row.get(price_field)),
                        volume=self._to_float(row.get(volume_field)),
                        value=self._to_float(row.get("val")),
                        transaction_count=self._to_int(row.get(count_field)),
                        raw=row,
                    )
                )
            except Exception as exc:  # noqa: BLE001 - one bad row must not drop the batch
                logger.warning("tsetmc: skipping unparseable best-limits row (%s L%d): %s", side, level, exc)
                continue
        return quotes

    def _parse_contracts(self, raw: Any, symbol_map: dict[str, str]) -> list[NormalizedQuote]:
        if not isinstance(raw, dict):
            return []
        observed_at = datetime.now(timezone.utc)
        quotes: list[NormalizedQuote] = []
        for ins_code, payload in raw.items():
            info = payload.get("closingPriceInfo") if isinstance(payload, dict) else None
            if not isinstance(info, dict):
                continue
            try:
                last_price = self._real_price(info.get("pClosing"))
                yesterday = self._real_price(info.get("priceYesterday"))
                # Live `priceChange` stays 0.0 during the session (e.g. 67,937
                # vs a 45,000 previous close on 2026-10-11), so the change is
                # computed from the same two fields TSETMC displays.
                change = last_price - yesterday if last_price is not None and yesterday is not None else None
                quotes.append(
                    NormalizedQuote(
                        source_id=self.source_id,
                        source_symbol=self._contract_symbol(ins_code, symbol_map),
                        observed_at=observed_at,
                        last_price=last_price,
                        close_price=self._real_price(info.get("pDrCotVal")),
                        price_change=change,
                        price_change_percent=change / yesterday * 100 if change is not None else None,
                        volume=self._to_float(info.get("qTotTran5J")),
                        value=self._to_float(info.get("qTotCap")),
                        transaction_count=self._to_int(info.get("zTotTran")),
                        raw=info,
                    )
                )
            except Exception as exc:  # noqa: BLE001
                logger.warning("tsetmc: skipping unparseable contract %s: %s", ins_code, exc)
                continue
        return quotes

    @classmethod
    def _real_price(cls, value: Any) -> float | None:
        """TSETMC fills price fields with 1 when there is no price yet (e.g.
        priceYesterday of a contract on its first trading day). No real
        electricity price is <= 1 Rial, so treat those as missing - one such
        placeholder as the reference would show an +8,500,000% change."""
        price = cls._to_float(value)
        return price if price is not None and price > 1 else None

    @staticmethod
    def _to_float(value: Any) -> float | None:
        if value is None:
            return None
        try:
            return float(value)
        except (TypeError, ValueError):
            return None

    @staticmethod
    def _to_int(value: Any) -> int | None:
        if value is None:
            return None
        try:
            return int(float(value))
        except (TypeError, ValueError):
            return None
