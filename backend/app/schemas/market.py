from datetime import date, datetime
from typing import Any

from pydantic import BaseModel, ConfigDict


class QuoteOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    source_id: str
    source_symbol: str
    instrument_symbol: str | None = None
    observed_at: datetime
    last_price: float | None = None
    close_price: float | None = None
    price_change: float | None = None
    price_change_percent: float | None = None
    volume: float | None = None
    value: float | None = None
    transaction_count: int | None = None
    is_stale: bool = False
    # Collector-specific context that doesn't have its own column (contract
    # name, market-state text, etc.) - see MarketQuote.raw. Frontend uses
    # this for display only, never for calculations.
    raw: dict[str, Any] | None = None


class SourceHealthOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    source_id: str
    name: str
    status: str
    last_success_at: datetime | None = None
    last_error: str | None = None
    last_error_at: datetime | None = None
    consecutive_failures: int = 0
    latency_ms: float | None = None
    stale_seconds: float | None = None
    poll_interval_seconds: float | None = None


class CollectorLogOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    source_id: str
    started_at: datetime
    finished_at: datetime | None = None
    status: str
    http_status: int | None = None
    latency_ms: float | None = None
    records_fetched: int = 0
    records_inserted: int = 0
    records_skipped: int = 0
    error_message: str | None = None


class CoverageOut(BaseModel):
    first_day: date
    last_day: date
    last_final_day: date | None  # latest day IEE has published
    trading_days: int
    contracts: int
    final_rows: int
    provisional_rows: int


class AgreementItemOut(BaseModel):
    symbol: str
    contract_name: str
    day: date
    jalali: str
    tsetmc_price: float
    iee_price: float
    diff_pct: float
    tsetmc_trades: int
    iee_trades: int
    status: str  # matched | incomplete | mismatched


class AgreementOut(BaseModel):
    days: int
    checked: int
    matched: int
    incomplete: int
    mismatched: int
    items: list[AgreementItemOut]


class WeatherStatusOut(BaseModel):
    last_fetched_at: datetime | None
    last_observed_day: date | None
    forecast_until: date | None


class ProblemOut(BaseModel):
    source_id: str
    at: datetime
    http_status: int | None
    message: str | None


class CycleCountOut(BaseModel):
    source_id: str
    success: int
    error: int


class DataStatusOut(BaseModel):
    server_time: datetime
    today: date
    sources: list[SourceHealthOut]
    weather: WeatherStatusOut
    coverage: dict[str, CoverageOut]
    latest_day: date | None
    latest_final_day: date | None
    provisional_days: list[date]  # days whose figures are TSETMC's, awaiting IEE
    agreement: AgreementOut
    cycles_24h: list[CycleCountOut]
    problems: list[ProblemOut]


class MarketStatusOut(BaseModel):
    is_active_session: bool
    server_time: datetime
    sources: list[SourceHealthOut]


class ContractDayOut(BaseModel):
    """One Free Power contract's trading on one day (free_power_daily)."""

    trade_date: date
    jalali: str
    symbol: str
    contract_type: str
    contract_name: str
    delivery_start: date | None
    delivery_end: date | None
    delivery_start_jalali: str | None
    delivery_end_jalali: str | None
    price: float
    min_price: float | None
    max_price: float | None
    last_price: float | None
    volume: float
    energy_kwh: float
    value: float
    trades: int
    source: str  # iee (final) | tsetmc (live, provisional)
    updated_at: datetime


class SeriesDayOut(BaseModel):
    day: date
    jalali: str
    price: float
    volume: float
    value: float
    trades: int
    provisional: bool


class FreePowerHistoryOut(BaseModel):
    start: date
    end: date
    contract_type: str
    rows: list[ContractDayOut]
    # Daily volume-weighted price per contract type over the same range.
    daily: dict[str, list[SeriesDayOut]]


class BoardOut(BaseModel):
    """The Free Power contracts traded on one trading day."""

    day: date | None
    jalali: str | None
    previous_day: date | None
    rows: list[ContractDayOut]
    # Per contract type: that day's volume-weighted price, and the previous trading day's.
    summary: dict[str, dict[str, float | int | bool | str | None]]
