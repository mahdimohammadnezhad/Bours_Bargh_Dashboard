import type {
  AnomaliesResponse,
  Board,
  DataStatus,
  ForecastResponse,
  FreePowerHistory,
  MarketStatus,
  Overview,
  PatternsResponse,
  RecommendationResponse,
  Series,
} from "./types";
import { DEFAULT_SERIES } from "./types";

const API_BASE = process.env.NEXT_PUBLIC_API_BASE_URL ?? "http://localhost:8000";

async function getJson<T>(path: string, params?: Record<string, string | undefined>): Promise<T> {
  const url = new URL(path, API_BASE);
  for (const [key, value] of Object.entries(params ?? {})) {
    if (value !== undefined) url.searchParams.set(key, value);
  }
  const res = await fetch(url.toString(), { cache: "no-store" });
  if (!res.ok) {
    throw new Error(`${path} failed: HTTP ${res.status}`);
  }
  return res.json() as Promise<T>;
}

export const api = {
  marketStatus: () => getJson<MarketStatus>("/api/market/status"),
  board: (day?: string) => getJson<Board>("/api/market/board", { day }),
  history: (start?: string, end?: string, contractType: Series = "all") =>
    getJson<FreePowerHistory>("/api/history/free-power", { start, end, contract_type: contractType }),
  dataStatus: () => getJson<DataStatus>("/api/health/data-status"),
  overview: (series: Series = DEFAULT_SERIES, windowDays = 90) =>
    getJson<Overview>("/api/analytics/overview", { series, window_days: String(windowDays) }),
  anomalies: (series: Series = DEFAULT_SERIES, windowDays = 180) =>
    getJson<AnomaliesResponse>("/api/analytics/anomalies", { series, window_days: String(windowDays) }),
  forecast: (series: Series = DEFAULT_SERIES) => getJson<ForecastResponse>("/api/analytics/forecast", { series }),
  patterns: (series: Series = DEFAULT_SERIES) => getJson<PatternsResponse>("/api/analytics/patterns", { series }),
  recommendations: (series: Series = DEFAULT_SERIES) =>
    getJson<RecommendationResponse>("/api/analytics/recommendations", { series }),
};

export const WS_URL = process.env.NEXT_PUBLIC_WS_URL ?? "ws://localhost:8000/ws/market";
