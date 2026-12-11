from datetime import date, datetime, timezone

import pytest

from app.core.rate_limit import RateLimitMiddleware
from app.models.market import MarketQuote
from tests.factories import MONTHLY, WEEKLY, seed, trade, trading_days


@pytest.mark.asyncio
async def test_root(client):
    resp = await client.get("/")
    assert resp.status_code == 200
    assert resp.json()["status"] == "running"


@pytest.mark.asyncio
async def test_health_live(client):
    resp = await client.get("/api/health/live")
    assert resp.status_code == 200
    assert resp.json()["status"] == "ok"


@pytest.mark.asyncio
async def test_health_sources_are_the_two_free_power_sources(client):
    resp = await client.get("/api/health/sources")
    assert resp.status_code == 200
    assert {s["source_id"] for s in resp.json()} == {"tsetmc", "iee_new"}


@pytest.mark.asyncio
async def test_market_status(client):
    resp = await client.get("/api/market/status")
    assert resp.status_code == 200
    body = resp.json()
    assert "is_active_session" in body
    assert len(body["sources"]) == 2


@pytest.mark.asyncio
async def test_market_quotes_empty_db_returns_empty_list(client):
    resp = await client.get("/api/market/quotes")
    assert resp.status_code == 200
    assert resp.json() == []


@pytest.mark.asyncio
async def test_market_quotes_serve_the_live_board_only(client, db_session):
    now = datetime.now(timezone.utc)
    db_session.add(MarketQuote(source_id="tsetmc", source_symbol="TSETMC_FREE_POWER_OVERVIEW", observed_at=now, value=1.0))
    db_session.add(MarketQuote(source_id="iee_new", source_symbol="IEE_POWER_CONTRACT_1", observed_at=now, last_price=4900.0))
    await db_session.commit()
    body = (await client.get("/api/market/quotes")).json()
    assert [q["source_symbol"] for q in body] == ["TSETMC_FREE_POWER_OVERVIEW"]


@pytest.mark.asyncio
@pytest.mark.parametrize("path", ["/api/analytics/overview", "/api/analytics/anomalies"])
async def test_overview_and_anomalies_report_insufficient_data_on_empty_db(client, path):
    resp = await client.get(path)
    assert resp.status_code == 200
    body = resp.json()
    assert body["status"] == "insufficient_data"
    assert body["series"] == "all"


@pytest.mark.asyncio
async def test_overview_over_stored_free_power_days(client, db_session):
    days = trading_days(30)
    await seed(db_session, MONTHLY, days, [60_000.0 + 50 * i for i in range(30)])
    body = (await client.get("/api/analytics/overview", params={"series": "monthly", "window_days": 30})).json()
    assert body["status"] == "ok"
    assert body["last"]["jalali"] == "1405/08/20"
    assert body["months"][0]["label"] == "1405/08"
    assert body["days"][-1]["day"] == days[-1].isoformat()


@pytest.mark.asyncio
async def test_history_returns_contract_days_and_daily_series(client, db_session):
    days = trading_days(5)
    await seed(db_session, MONTHLY, days, [60_000.0] * 5)
    await seed(db_session, WEEKLY, days[-2:], [40_000.0] * 2)
    body = (await client.get("/api/history/free-power", params={"start": days[0].isoformat(), "end": days[-1].isoformat()})).json()
    assert len(body["rows"]) == 7
    assert body["rows"][0]["trade_date"] == days[-1].isoformat()  # newest first
    assert set(body["daily"]) == {"all", "weekly", "monthly"}
    assert len(body["daily"]["weekly"]) == 2 and len(body["daily"]["all"]) == 5
    weekly_only = (await client.get("/api/history/free-power", params={"contract_type": "weekly", "start": days[0].isoformat()})).json()
    assert {r["contract_type"] for r in weekly_only["rows"]} == {"weekly"} and set(weekly_only["daily"]) == {"weekly"}


@pytest.mark.asyncio
async def test_history_defaults_to_the_latest_stored_day(client, db_session):
    await seed(db_session, MONTHLY, [date(2026, 11, 11)], [89_446.0])
    body = (await client.get("/api/history/free-power")).json()
    assert body["end"] == "2026-11-11"
    assert [r["jalali"] for r in body["rows"]] == ["1405/08/20"]
    assert body["rows"][0]["delivery_start_jalali"] == "1405/07/01"


@pytest.mark.asyncio
async def test_board_shows_the_latest_day_and_each_types_last_price(client, db_session):
    days = trading_days(3)
    await seed(db_session, MONTHLY, days, [60_000.0, 62_000.0, 64_000.0])
    await seed(db_session, WEEKLY, days[:2], [40_000.0, 41_000.0])  # no weekly trade on the last day
    body = (await client.get("/api/market/board")).json()
    assert body["day"] == days[-1].isoformat()
    assert [r["symbol"] for r in body["rows"]] == [MONTHLY]
    assert body["summary"]["monthly"]["price"] == 64_000.0
    assert body["summary"]["monthly"]["previous_price"] == 62_000.0
    weekly = body["summary"]["weekly"]
    assert weekly["traded_today"] is False and weekly["price"] == 41_000.0 and weekly["price_day"] == days[1].isoformat()


@pytest.mark.asyncio
async def test_board_on_an_empty_database(client):
    body = (await client.get("/api/market/board")).json()
    assert body["day"] is None and body["rows"] == []


@pytest.mark.asyncio
async def test_data_status_reports_coverage_and_pending_days(client, db_session):
    days = trading_days(3)
    await seed(db_session, MONTHLY, days[:2], [60_000.0, 61_000.0])
    from app.services.free_power import upsert_trades

    await upsert_trades(db_session, [trade(WEEKLY, days[2], 40_000.0, source="tsetmc")])
    await db_session.commit()
    body = (await client.get("/api/health/data-status")).json()
    assert {s["source_id"] for s in body["sources"]} == {"tsetmc", "iee_new"}
    assert body["coverage"]["monthly"]["trading_days"] == 2
    assert body["coverage"]["weekly"]["provisional_rows"] == 1
    assert body["coverage"]["weekly"]["last_final_day"] is None
    assert body["provisional_days"] == [days[2].isoformat()]
    assert body["latest_day"] == days[2].isoformat() and body["latest_final_day"] == days[1].isoformat()
    assert body["agreement"]["checked"] == 0


def _rate_limited_app(requests_per_minute: int):
    from starlette.applications import Starlette
    from starlette.responses import PlainTextResponse
    from starlette.routing import Route, WebSocketRoute

    async def ok(request):
        return PlainTextResponse("ok")

    async def ws_ok(websocket):
        await websocket.accept()
        await websocket.send_text("hi")
        await websocket.close()

    app = Starlette(routes=[Route("/thing", ok), WebSocketRoute("/ws/thing", ws_ok)])
    app.add_middleware(RateLimitMiddleware, requests_per_minute=requests_per_minute)
    return app


class TestRateLimitMiddleware:
    def test_allows_requests_under_the_limit(self):
        from starlette.testclient import TestClient

        client = TestClient(_rate_limited_app(requests_per_minute=3))
        for _ in range(3):
            assert client.get("/thing").status_code == 200

    def test_blocks_requests_over_the_limit_with_429_and_retry_after(self):
        from starlette.testclient import TestClient

        client = TestClient(_rate_limited_app(requests_per_minute=2))
        assert client.get("/thing").status_code == 200
        assert client.get("/thing").status_code == 200
        resp = client.get("/thing")
        assert resp.status_code == 429
        assert "Retry-After" in resp.headers

    def test_websocket_paths_are_exempt_from_the_limit(self):
        from starlette.testclient import TestClient

        client = TestClient(_rate_limited_app(requests_per_minute=1))
        # Burn the one allowed HTTP request so the limit is now exhausted.
        assert client.get("/thing").status_code == 200
        assert client.get("/thing").status_code == 429
        # The WebSocket route must still connect - it's on the exempt prefix.
        with client.websocket_connect("/ws/thing") as ws:
            assert ws.receive_text() == "hi"

    def test_zero_disables_rate_limiting(self):
        from starlette.testclient import TestClient

        client = TestClient(_rate_limited_app(requests_per_minute=0))
        for _ in range(10):
            assert client.get("/thing").status_code == 200
