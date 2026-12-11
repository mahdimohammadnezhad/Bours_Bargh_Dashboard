export type SourceStatus = "healthy" | "degraded" | "down" | "not_configured" | "unknown";

export interface SourceHealth {
  source_id: string;
  name: string;
  status: SourceStatus;
  last_success_at: string | null;
  last_error: string | null;
  last_error_at: string | null;
  consecutive_failures: number;
  latency_ms: number | null;
  stale_seconds: number | null;
  poll_interval_seconds: number | null;
}

export interface MarketStatus {
  is_active_session: boolean;
  server_time: string;
  sources: SourceHealth[];
}

export interface Quote {
  source_id: string;
  source_symbol: string;
  instrument_symbol: string | null;
  observed_at: string;
  last_price: number | null;
  close_price: number | null;
  price_change: number | null;
  price_change_percent: number | null;
  volume: number | null;
  value: number | null;
  transaction_count: number | null;
  is_stale: boolean;
  raw: Record<string, unknown> | null;
}

interface WsQuote {
  source_id: string;
  source_symbol: string;
  observed_at: string;
  last_price: number | null;
  close_price?: number | null;
  price_change?: number | null;
  price_change_percent: number | null;
  volume: number | null;
  value?: number | null;
  transaction_count?: number | null;
  raw?: Record<string, unknown> | null;
}

export interface WsSnapshotMessage {
  type: "snapshot";
  server_time: string;
  quotes: WsQuote[];
}

export interface WsQuotesMessage {
  type: "quotes";
  source: string;
  server_time: string;
  quotes: WsQuote[];
}

/** Stored Free Power trading changed (a source wrote new daily figures). */
export interface WsTradesMessage {
  type: "trades";
  source: string;
  server_time: string;
  days: string[];
}

export type WsMessage = WsSnapshotMessage | WsQuotesMessage | WsTradesMessage;

// ---- the Free Power dataset (free_power_daily) ------------------------------

/** Daily series: every forward base-load contract, or one contract type. */
export const SERIES = ["all", "weekly", "monthly"] as const;
export type Series = (typeof SERIES)[number];
export const DEFAULT_SERIES: Series = "all";
export type ContractType = "weekly" | "monthly" | "other";
/** iee = IEE's final figures; tsetmc = live, awaiting IEE. */
export type DataSourceKind = "iee" | "tsetmc";

export interface ContractDay {
  trade_date: string;
  jalali: string;
  symbol: string;
  contract_type: ContractType;
  contract_name: string;
  delivery_start: string | null;
  delivery_end: string | null;
  delivery_start_jalali: string | null;
  delivery_end_jalali: string | null;
  price: number;
  min_price: number | null;
  max_price: number | null;
  last_price: number | null;
  volume: number;
  energy_kwh: number;
  value: number;
  trades: number;
  source: DataSourceKind;
  updated_at: string;
}

export interface SeriesDay {
  day: string;
  jalali: string;
  price: number;
  volume: number;
  value: number;
  trades: number;
  provisional: boolean;
}

export interface FreePowerHistory {
  start: string;
  end: string;
  contract_type: Series;
  rows: ContractDay[];
  daily: Partial<Record<Series, SeriesDay[]>>;
}

export interface BoardSummary {
  traded_today: boolean;
  price: number | null;
  price_day: string | null;
  price_jalali: string | null;
  previous_price: number | null;
  previous_jalali: string | null;
  volume: number;
  value: number;
  trades: number;
  contracts: number;
  provisional: boolean;
}

export interface Board {
  day: string | null;
  jalali: string | null;
  previous_day: string | null;
  rows: ContractDay[];
  summary: Partial<Record<Series, BoardSummary>>;
}

// ---- overview / anomalies -----------------------------------------------------

export type AnalyticsStatus = "ok" | "insufficient_data";

export interface LastDay {
  day: string;
  jalali: string;
  price: number;
  provisional: boolean;
  prev_day: string | null;
  prev_price: number | null;
  change_pct: number | null;
}

export interface PriceExtreme {
  day: string;
  jalali: string;
  price: number;
}

export interface WindowStats {
  vwap: number;
  mean: number;
  median: number;
  low: PriceExtreme;
  high: PriceExtreme;
  dispersion_pct: number;
  daily_volatility_pct: number | null;
  trend_pct: number | null;
  momentum_20d_pct: number | null;
  last_percentile: number;
  total_value: number;
  total_volume: number;
  total_energy_kwh: number;
  total_trades: number;
}

export interface OverviewDay {
  day: string;
  jalali: string;
  price: number;
  min_price: number | null;
  max_price: number | null;
  volume: number;
  energy_kwh: number;
  value: number;
  trades: number;
  contracts: number;
  provisional: boolean;
}

export interface MonthSummary {
  label: string;
  year: number;
  month: number;
  vwap: number;
  low: number;
  high: number;
  first_price: number;
  last_price: number;
  trading_days: number;
  value: number;
  volume: number;
  trades: number;
}

export interface Overview {
  status: AnalyticsStatus;
  series: Series;
  window_days: number;
  trading_days: number;
  min_required: number;
  first_day: string | null;
  window_start: string | null;
  last: LastDay | null;
  stats: WindowStats | null;
  by_type: { contract_type: ContractType; last: LastDay | null; window_vwap: number | null; window_trading_days: number }[];
  days: OverviewDay[];
  months: MonthSummary[];
}

export type AnomalySeverity = "low" | "medium" | "high";

export interface Anomaly {
  day: string;
  jalali: string;
  kind: "price_jump" | "volume_spike";
  severity: AnomalySeverity;
  score: number;
  value: number;
  typical_low: number;
  typical_high: number;
  price: number;
  prev_day: string | null;
  prev_price: number | null;
  energy_kwh: number;
  trades: number;
  provisional: boolean;
}

export interface AnomaliesResponse {
  status: AnalyticsStatus;
  series: Series;
  window_days: number;
  checked_days: number;
  min_required: number;
  baseline_days: number;
  threshold: number;
  anomalies: Anomaly[];
}

// ---- data status --------------------------------------------------------------

export interface Coverage {
  first_day: string;
  last_day: string;
  last_final_day: string | null;
  trading_days: number;
  contracts: number;
  final_rows: number;
  provisional_rows: number;
}

export interface AgreementItem {
  symbol: string;
  contract_name: string;
  day: string;
  jalali: string;
  tsetmc_price: number;
  iee_price: number;
  diff_pct: number;
  tsetmc_trades: number;
  iee_trades: number;
  status: "matched" | "incomplete" | "mismatched";
}

export interface DataStatus {
  server_time: string;
  today: string;
  sources: SourceHealth[];
  weather: { last_fetched_at: string | null; last_observed_day: string | null; forecast_until: string | null };
  coverage: Partial<Record<ContractType, Coverage>>;
  latest_day: string | null;
  latest_final_day: string | null;
  provisional_days: string[];
  agreement: { days: number; checked: number; matched: number; incomplete: number; mismatched: number; items: AgreementItem[] };
  cycles_24h: { source_id: string; success: number; error: number }[];
  problems: { source_id: string; at: string; http_status: number | null; message: string | null }[];
}

// ---- forecast / patterns / recommendations --------------------------------------

export interface SeriesInfo {
  series: Series;
  unit: string;
  first_day: string | null;
  last_day: string | null;
  trading_days: number;
}

export interface ModelScore {
  model: string;
  n: number;
  mae: number;
  mape: number;
  directional_accuracy: number | null;
  by_horizon: Record<string, { n: number; mae: number; mape: number; directional_accuracy: number | null }>;
}

export interface Validation {
  origins: number;
  start: string | null;
  end: string | null;
  /** Default model: lowest validated MAPE (over all horizons). */
  selected_model: string | null;
  scores: ModelScore[];
}

export type Contributions = Partial<Record<"drift" | "season" | "temperature" | "nowruz", number>>;

export interface MonthForecastPoint {
  label: string;
  year: number;
  month: number;
  horizon_months: number;
  price: number;
  low: number;
  high: number;
  t_mean: number;
  t_source: "forecast+normal" | "normal";
  t_normal: number;
  contributions_pct: Contributions;
}

export interface MonthHistoryPoint {
  label: string;
  year: number;
  month: number;
  price: number;
  trading_days: number;
  t_mean: number | null;
}

export interface MonthlyOutlook {
  status: AnalyticsStatus;
  reason: string | null;
  origin_label: string | null;
  origin_price: number | null;
  origin_trading_days: number;
  origin_partial: boolean;
  history: MonthHistoryPoint[];
  points: MonthForecastPoint[];
  /** Every validated model's outlook, keyed by model id. */
  models: Record<string, MonthForecastPoint[]>;
  coefficients: Record<string, number>;
  validation: Validation | null;
  months_used: number;
}

export interface DailyForecastPoint {
  day: string;
  jalali: string;
  horizon_days: number;
  price: number;
  low: number;
  high: number;
  t7: number | null;
  contributions_pct: Contributions;
}

export interface ForecastResponse {
  status: AnalyticsStatus;
  generated_at: string;
  series: SeriesInfo;
  last_day: string | null;
  last_price: number | null;
  interval_pct: number;
  history: { day: string; jalali: string; price: number }[];
  temperature: { day: string; t_mean: number; is_forecast: boolean }[];
  monthly: MonthlyOutlook;
  daily: {
    status: AnalyticsStatus;
    reason: string | null;
    points: DailyForecastPoint[];
    models: Record<string, DailyForecastPoint[]>;
    validation: Validation | null;
  };
}

export interface PatternsResponse {
  status: AnalyticsStatus;
  reason: string | null;
  generated_at: string;
  series: SeriesInfo;
  seasonal: { month: number; mean_deviation_pct: number; std_pct: number; years: number; trading_days: number; consistency: number }[];
  seasonal_years: number[];
  transitions: { from_month: number; to_month: number; mean_change_pct: number; median_change_pct: number; share_up: number; years: number }[];
  weekday: { weekday: number; mean_change_pct: number; share_up: number; n: number }[];
  weekday_since: string | null;
  temperature_bins: { low: number; high: number; mean_deviation_pct: number; n: number }[];
  temperature_correlation: number | null;
  temperature_points: number;
  current_day: string | null;
  current_features: Record<string, number>;
  analogues: {
    day: string;
    jalali: string;
    similarity: number;
    price: number;
    features: Record<string, number>;
    outcomes_pct: Record<string, number>;
  }[];
  analogue_summary: Record<string, number | null>;
}

export type Signal = "upward_pressure" | "downward_pressure" | "mixed";

export interface Evidence {
  key: "outlook_next_month" | "outlook_3_months" | "seasonal_transition" | "analogues_20d" | "short_term";
  kind: "observed" | "model";
  direction: -1 | 0 | 1;
  strength: number;
  value: number | null;
  threshold: number | null;
  detail: Record<string, number | string | null>;
}

export interface RecommendationResponse {
  status: AnalyticsStatus;
  reason: string | null;
  generated_at: string;
  series: SeriesInfo;
  as_of: string | null;
  horizon: string;
  signal: Signal | null;
  score: number | null;
  agreement_pct: number | null;
  volatility_percentile: number | null;
  caution: ("high_volatility" | "temperature_from_normals" | "current_month_partial" | "nowruz_reset_ahead" | "short_history")[];
  evidence: Evidence[];
}
