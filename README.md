# Iran Free Power Market Dashboard

A real-time dashboard for Iran's Free Power (برق آزاد) market - forward base-load contracts, weekly and monthly: today's trading from TSETMC, the full history from the Iran Energy Exchange (IEE), stored as one dataset and analyzed for decision support. See `docs/ARCHITECTURE.md` for the full system design and `docs/DATA_SOURCES.md` for exactly what is and isn't known about the upstream data sources.

## Read this first: current data-source status

**One market, one dataset, two sources - both VERIFIED and live.** TSETMC and IEE report the same Free Power contracts under the same `energySymbol`; TSETMC shows the day as it trades, IEE publishes each day's final figures with a delay. `TSETMCCollector` polls the TSETMC Free Power board (flow 60: overview, best bids/offers, each listed contract's day so far) every 5 s in session; `IEEFreePowerCollector` reads IEE's per-contract daily statistics report every 15 minutes. `app/services/free_power.py` merges them into the `free_power_daily` table: IEE's final row where it exists, TSETMC's live figures for days IEE has not published yet. Endpoints, sample responses and unit notes: `docs/DATA_SOURCES.md`.

Not collected: the old IEE site (a stale build of the same app on the same API) and the main regulated power market.

This environment only reached these sites after the user added them to their VPN's allow-list — direct access was unreliable/blocked before that (see `docs/DATA_SOURCES.md` for that history). If you're running this from a network that can't reach `tsetmc.*`/`iee.ir`, the TSETMC/IEE-new collectors will show `degraded`/`down` rather than fabricated data — that's the project's explicit ground rule against inventing market data, not a bug.

## What's implemented (Phase 1 + 2)

**Phase 1 — data pipeline & live dashboard:**
- `TSETMCCollector` — polls the **verified, live** TSETMC Energy API, with retry, exponential backoff + jitter, circuit breaker, 429/403 handling, and defensive parsing that skips bad records instead of crashing.
- `IEEFreePowerCollector` — reads the **verified, live** IEE `webapi.iee.ir` Free Power statistics report (full history once per start, then the current Jalali year every 15 minutes).
- PostgreSQL/TimescaleDB schema (Alembic-migrated) for sources, instruments, quotes, collector logs, and health.
- Redis cache for the latest snapshot (degrades to DB-only if Redis is down — never a hard dependency).
- FastAPI REST API + `/ws/market` WebSocket that pushes only changed data.
- Next.js/TypeScript/Tailwind dashboard, four pages: Free Power market (live board, weekly/monthly prices, order book), Analytics, Historical data (one dataset, CSV export) and Data status (freshness, coverage, TSETMC vs IEE cross-check) — all reading real state, no placeholder numbers.

**Phase 2 — overview and unusual days** (`app/services/analytics_service.py`, `app/analytics/daily_anomalies.py`), on the daily Free Power series (all contracts, weekly or monthly): the latest price and its change, the period's weighted average, low/high, trend and volatility, weekly vs monthly, a monthly summary; and price jumps / volume spikes, each day judged against the trading days before it.

Tests for collectors, API endpoints, and the full analytics module (stats/anomalies/regime/decision-support, unit + DB-backed), all mocked or synthetic — no test depends on a live external site.

**Phase 3: forecast, patterns, recommendations.** These work on the same daily Free Power series (from 1404/01, IEE plus today's TSETMC) and a national temperature series (Open-Meteo). With ~1.5 years of history the 6-month outlook honestly reports `insufficient_data` (it needs 36 months); the 14-day forecast, patterns and signal work. The numbers below were measured on the main power market's 7-year history during development. See `docs/DATA_SOURCES.md`.
- **Forecast** (`app/analytics/forecast.py`):
  - Main output: a 6-month outlook from season (Jalali month), temperature (cooling/heating degrees: the weather forecast for the next 16 days, long-term normals after that), trend and the Nowruz cap reset.
  - Walk-forward validation against "no change" and "linear trend": at 3 months ahead, 12.9% vs 19.3% error and 78% vs 45% correct direction.
  - Also a 14-day view. At that horizon "no change" validated best, so the 14-day view uses that model and says why.
  - 80% ranges come from validation errors. Every model's scores are shown.
  - Every validated model's forecast is served (`models` in `/api/analytics/forecast`). The dashboard defaults to the lowest-error model and lets the user switch, for both the monthly and the 14-day view.
- **Patterns** (`app/analytics/patterns.py`): monthly seasonality vs each year's average, month-to-month transitions, weekday effect, temperature–price bins and correlation, and the 10 most similar past situations with what followed (1/5/20 trading days).
- **Recommendations** (`app/analytics/recommendation.py`): upward / downward / mixed pressure for the next 1–3 months, voted from that evidence. Each item carries its number, threshold, observed vs model label, and a weight taken from its own track record. "Agreement" is evidence consistency, not a probability. Cautions are flagged, and nothing is presented as certain.
- History and temperatures are fetched in the background at startup and refreshed every `FORECAST_REFRESH_HOURS` (default 6).

Not implemented yet: scenario analysis, alerts.

## Project structure

```
backend/            FastAPI app, collectors, DB models, Alembic migrations, tests
frontend/            Next.js dashboard
docs/                DATA_SOURCES.md, ARCHITECTURE.md, TROUBLESHOOTING.md
scripts/             local dev helper scripts (no Docker required)
docker-compose.yml   backend + frontend + TimescaleDB + Redis
.env.example         copy to .env and fill in
```

## Quick start — Docker (recommended)

```bash
cp .env.example .env
docker compose up --build
```

- Frontend: http://localhost:3000
- Backend API docs (Swagger/OpenAPI, auto-generated by FastAPI): http://localhost:8000/docs
- Backend health: http://localhost:8000/api/health/sources

## Quick start — local, no Docker

Requires Python 3.11+ (3.10 and 3.12 also verified) and Node 20+. No database server is needed: set `DATABASE_URL=sqlite+aiosqlite:///./dev.db` in `.env` (path relative to `backend/`) to use a local SQLite file. Redis is optional. For PostgreSQL/TimescaleDB instead, run `docker compose up timescaledb redis` and keep the Postgres URL.

```powershell
cp .env.example .env
# edit .env: DATABASE_URL (SQLite line above, or your Postgres), REDIS_URL optional

.\scripts\dev_backend.ps1    # installs deps, runs migrations, starts uvicorn --reload on :8000
.\scripts\dev_frontend.ps1   # installs deps, starts next dev on :3000
```

The backend reads the repo-root `.env` even though it runs from `backend/`. If `backend\.venv` was created on another computer it won't start here; see `docs/TROUBLESHOOTING.md`.

## Running tests

```powershell
cd backend
python -m venv .venv
.venv\Scripts\python.exe -m pip install -r requirements-dev.txt
.venv\Scripts\python.exe -m pytest
```

All 48+ backend tests run without any external network or database dependency (SQLite in-memory + mocked HTTP via `respx`).

## Database migrations

```powershell
cd backend
.venv\Scripts\python.exe -m alembic upgrade head      # apply
.venv\Scripts\python.exe -m alembic revision -m "..."  # new migration (hand-write ops; no live DB needed for autogenerate in this environment)
```

## API surface

| Endpoint | Description |
|---|---|
| `GET /api/health/live` | liveness probe |
| `GET /api/health/sources` | per-collector health (status, last success, errors, latency) |
| `GET /api/market/status` | overall session status + all source health |
| `GET /api/market/quotes` | latest quote per (source, instrument) |
| `GET /api/market/instruments` | known canonical instruments |
| `GET /api/history/prices?source_id=&symbol=&start=&end=` | time-series query |
| `GET /api/analytics/overview?source_id=&symbol=&lookback_days=` | descriptive stats, regime, decision-support insights (Phase 2) |
| `GET /api/analytics/anomalies?source_id=&symbol=&lookback_days=` | anomaly detection results (Phase 2) |
| `GET /api/analytics/forecast` | 6-month outlook + 14-day view for the power market, with walk-forward validation of every model |
| `GET /api/analytics/patterns` | seasonality, transitions, weekday, temperature–price, historical analogues |
| `GET /api/analytics/recommendations` | evidence-backed 1–3 month signal with per-item evidence and cautions |
| `WS /ws/market` | full snapshot on connect, diffs thereafter |

Full interactive docs at `/docs` once the backend is running.

## Deployment notes

- Set real secrets via environment variables / your platform's secret manager — never commit `.env`.
- `CORS_ORIGINS` must include your deployed frontend's origin.
- The backend container runs `alembic upgrade head` before starting `uvicorn` (see `backend/Dockerfile`) — migrations are applied automatically on deploy.
- TimescaleDB is opt-in: if your Postgres doesn't have the extension, the app still works with plain tables (see `docs/ARCHITECTURE.md` § Database).
- Nothing in this system depends on IP rotation, proxy pools, or bypassing access controls — see `docs/DATA_SOURCES.md`/`docs/ARCHITECTURE.md` for the polling/backoff strategy used instead, per the project's own ground rules.

## Troubleshooting

See `docs/TROUBLESHOOTING.md`.

## Contributing real endpoint data

The single highest-value contribution right now is verifying the data sources from a network that can reach them — see "How to help verify" in `docs/DATA_SOURCES.md`.
