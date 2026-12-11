from datetime import timedelta

import pytest

from app.models.market import WeatherDaily
from app.services.free_power import upsert_trades
from app.services.weather import ARCHIVE_SOURCE, FORECAST_SOURCE, LOCATION
from tests.factories import MONTHLY, trade
from tests.test_forecast import synthetic_market


async def _seed(db_session, keep_days: int | None = None) -> None:
    """A synthetic Free Power history as monthly-contract trading days.
    keep_days: only the last N calendar days of prices (a young market)."""
    rows, temps, today = synthetic_market()
    if keep_days is not None:
        rows = [r for r in rows if r[0] > today - timedelta(days=keep_days)]
    await upsert_trades(db_session, [trade(MONTHLY, d, price, volume=kwh / 720) for d, price, _, kwh in rows])
    for d, t in temps.items():
        forecast = d > today
        db_session.add(
            WeatherDaily(
                location=LOCATION,
                day=d,
                t_mean=t,
                is_forecast=forecast,
                source=FORECAST_SOURCE if forecast else ARCHIVE_SOURCE,
            )
        )
    await db_session.commit()


@pytest.mark.asyncio
@pytest.mark.parametrize("path", ["/api/analytics/forecast", "/api/analytics/patterns", "/api/analytics/recommendations"])
async def test_empty_database_reports_insufficient_data(client, path):
    response = await client.get(path)
    assert response.status_code == 200
    assert response.json()["status"] == "insufficient_data"


@pytest.mark.asyncio
@pytest.mark.parametrize("series", ["nonsense", "power", "free_physical"])
async def test_only_free_power_series_are_accepted(client, series):
    response = await client.get("/api/analytics/forecast", params={"series": series})
    assert response.status_code == 422


@pytest.mark.asyncio
async def test_long_history_forecast_patterns_and_recommendations(client, db_session):
    await _seed(db_session)
    params = {"series": "monthly"}

    forecast = (await client.get("/api/analytics/forecast", params=params)).json()
    assert forecast["status"] == "ok"
    assert forecast["series"]["series"] == "monthly"
    assert forecast["monthly"]["status"] == "ok"
    assert len(forecast["monthly"]["points"]) == 6
    monthly_models = {s["model"] for s in forecast["monthly"]["validation"]["scores"]}
    assert monthly_models >= {"naive", "drift", "temp_season"}
    assert set(forecast["monthly"]["models"]) == monthly_models  # every model is switchable
    selected = forecast["monthly"]["validation"]["selected_model"]
    assert forecast["monthly"]["models"][selected] == forecast["monthly"]["points"]
    assert forecast["daily"]["status"] == "ok"
    assert set(forecast["daily"]["models"]) == {s["model"] for s in forecast["daily"]["validation"]["scores"]}
    assert forecast["history"] and forecast["temperature"]
    assert any(t["is_forecast"] for t in forecast["temperature"])

    patterns = (await client.get("/api/analytics/patterns", params=params)).json()
    assert patterns["status"] == "ok"
    assert len(patterns["seasonal"]) == 12
    assert patterns["analogues"] and "jalali" in patterns["analogues"][0]

    rec = (await client.get("/api/analytics/recommendations", params=params)).json()
    assert rec["status"] == "ok"
    assert rec["signal"] in {"upward_pressure", "downward_pressure", "mixed"}
    assert rec["evidence"]

    # Only monthly contracts were seeded: the weekly series has nothing yet.
    weekly = (await client.get("/api/analytics/forecast", params={"series": "weekly"})).json()
    assert weekly["status"] == "insufficient_data"


@pytest.mark.asyncio
async def test_all_contracts_is_the_default_and_handles_a_short_history(client, db_session):
    # ~1.5 years, like Free Power: a daily forecast and patterns are possible,
    # a validated monthly outlook is not - that must be said, not faked.
    await _seed(db_session, keep_days=560)

    forecast = (await client.get("/api/analytics/forecast")).json()
    assert forecast["series"]["series"] == "all"
    assert forecast["daily"]["status"] == "ok"
    assert forecast["monthly"]["status"] == "insufficient_data"
    assert forecast["monthly"]["points"] == []

    rec = (await client.get("/api/analytics/recommendations")).json()
    assert rec["status"] == "ok"
    assert "short_history" in rec["caution"]
    assert not any(e["key"].startswith("outlook_") for e in rec["evidence"])
    directional = [e for e in rec["evidence"] if e["direction"] != 0 and e["strength"] > 0]
    if len(directional) < 2:
        assert rec["signal"] == "mixed"  # one vote is not a signal
