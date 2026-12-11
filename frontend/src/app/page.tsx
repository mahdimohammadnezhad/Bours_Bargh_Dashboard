"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { ContractsTable } from "@/components/ContractsTable";
import { EmptyState } from "@/components/EmptyState";
import { ForecastSummaryCard } from "@/components/ForecastSummaryCard";
import { StatTile } from "@/components/StatTile";
import { signedPct } from "@/components/analytics/common";
import { TimeLineChart } from "@/components/charts/TimeLineChart";
import { api } from "@/lib/api";
import { formatCompact, formatCompactPrecise, formatInt, formatRelativeTime, isoDay } from "@/lib/format";
import { useI18n, type TranslationKey } from "@/lib/i18n";
import { monthTick, toTimeSeries } from "@/lib/series";
import type { Board, BoardSummary, FreePowerHistory, MarketStatus, Series } from "@/lib/types";
import { useMarketSocket, type LiveQuote } from "@/lib/useMarketSocket";

const SOURCE_ID = "tsetmc";
const LEVELS = [1, 2, 3, 4];
const CHART_DAYS = 200;

const price = (v: number | null | undefined) => (v === null || v === undefined ? "—" : formatInt(Math.round(v)));

function energySymbolOf(quote: LiveQuote): string | null {
  const raw = quote.raw as { powerInstrumentDate?: { energySymbol?: string } } | null | undefined;
  return raw?.powerInstrumentDate?.energySymbol ?? null;
}

function BestLimitsTable({ title, quotes, side }: { title: string; quotes: Map<string, LiveQuote>; side: "DEMAND" | "SUPPLY" }) {
  const { t } = useI18n();
  // Levels the book no longer has come through as empty rows (no price).
  const rows = LEVELS.map((level) => quotes.get(`${SOURCE_ID}:TSETMC_FREE_${side}_L${level}`)).filter(
    (q): q is LiveQuote => q !== undefined && q.last_price != null,
  );
  return (
    <section className="min-w-0 rounded-lg border border-border-hairline">
      <h3
        className={`px-4 py-2.5 text-sm font-semibold ${
          side === "DEMAND" ? "bg-[var(--status-good)]/10 text-[var(--status-good)]" : "bg-[var(--status-critical)]/10 text-[var(--status-critical)]"
        }`}
      >
        {title}
      </h3>
      {rows.length === 0 ? (
        <p className="px-4 py-6 text-center text-xs text-text-muted">{t("fp.book.empty")}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[380px] border-collapse text-sm">
            <thead>
              <tr className="border-b border-border-hairline bg-surface-1 text-xs text-text-muted">
                <th className="px-3 py-2 text-start font-medium">{t("col.contract")}</th>
                <th className="px-3 py-2 text-end font-medium">{t("col.price")}</th>
                <th className="px-3 py-2 text-end font-medium">{t("col.volume")}</th>
                <th className="px-3 py-2 text-end font-medium">{t("col.orders")}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const symbol = energySymbolOf(row);
                const label = (row.raw as { title?: string } | null)?.title ?? row.source_symbol;
                return (
                  <tr key={row.source_symbol} className="border-b border-border-hairline last:border-0">
                    <td className="px-3 py-2 font-medium text-text-primary">
                      {symbol ? (
                        <Link href={`/history?symbol=${encodeURIComponent(symbol)}`} className="hover:underline" title={t("fp.book.history")}>
                          {label}
                        </Link>
                      ) : (
                        label
                      )}
                    </td>
                    <td className="px-3 py-2 text-end tabular-nums text-text-primary">{price(row.last_price)}</td>
                    <td className="px-3 py-2 text-end tabular-nums text-text-secondary">{formatInt(row.volume)}</td>
                    <td className="px-3 py-2 text-end tabular-nums text-text-secondary">{formatInt(row.transaction_count)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function PriceTile({ series, summary }: { series: Series; summary: BoardSummary | undefined }) {
  const { t } = useI18n();
  if (!summary || summary.price === null) return <StatTile label={t(`fp.tile.${series}` as TranslationKey)} value="—" />;
  const change = summary.previous_price ? 100 * (summary.price / summary.previous_price - 1) : null;
  return (
    <StatTile
      label={t(`fp.tile.${series}` as TranslationKey)}
      value={price(summary.price)}
      delta={[
        summary.price_jalali,
        change !== null ? t("fp.tile.vsPrevious", { change: signedPct(change), day: summary.previous_jalali ?? "—" }) : null,
        summary.provisional ? t("source.tsetmc") : null,
      ]
        .filter(Boolean)
        .join(" · ")}
    />
  );
}

export default function FreePowerPage() {
  const { t } = useI18n();
  const { connectionState, quotes, lastMessageAt, tradesVersion } = useMarketSocket();
  const [board, setBoard] = useState<Board | null>(null);
  const [history, setHistory] = useState<FreePowerHistory | null>(null);
  const [status, setStatus] = useState<MarketStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  // Stored daily figures: on load, and again whenever a source writes new ones.
  useEffect(() => {
    let cancelled = false;
    const start = isoDay(new Date(Date.now() - CHART_DAYS * 86_400_000));
    Promise.all([api.board(), api.history(start)])
      .then(([b, h]) => {
        if (cancelled) return;
        setBoard(b);
        setHistory(h);
        setError(null);
      })
      .catch((err) => !cancelled && setError(String(err)));
    return () => {
      cancelled = true;
    };
  }, [tradesVersion]);

  useEffect(() => {
    let cancelled = false;
    const load = () => api.marketStatus().then((s) => !cancelled && setStatus(s)).catch(() => undefined);
    load();
    const id = setInterval(load, 15000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, []);

  const overviewRaw = useMemo(
    () =>
      (quotes.get(`${SOURCE_ID}:TSETMC_FREE_POWER_OVERVIEW`)?.raw as {
        marketStateTitle?: string;
        totalValue?: number;
        totalCount?: number;
        mazadValue?: number;
        mazadCount?: number;
        f60_MarketActivityQTotCap?: number;
        f60_MarketActivityZTotTran?: number;
        dggPlus60_MarketActivityQTotCap?: number;
      } | null) ?? null,
    [quotes],
  );
  // Same rows, order and wording as tsetmc.ir's "بازار برق آزاد در یک نگاه".
  const glance: { label: TranslationKey; value: string }[] = overviewRaw
    ? [
        { label: "fp.glance.marketStatus", value: overviewRaw.marketStateTitle ?? "—" },
        { label: "fp.glance.physicalValue", value: formatCompactPrecise(overviewRaw.totalValue ?? null) },
        { label: "fp.glance.totalCount", value: formatInt(overviewRaw.totalCount ?? null) },
        { label: "fp.glance.mazadValue", value: formatCompactPrecise(overviewRaw.mazadValue ?? null) },
        { label: "fp.glance.mazadCount", value: formatInt(overviewRaw.mazadCount ?? null) },
        { label: "fp.glance.forwardValue", value: formatCompactPrecise(overviewRaw.f60_MarketActivityQTotCap ?? null) },
        { label: "fp.glance.forwardCount", value: formatInt(overviewRaw.f60_MarketActivityZTotTran ?? null) },
        { label: "fp.glance.totalValue", value: formatCompactPrecise(overviewRaw.dggPlus60_MarketActivityQTotCap ?? null) },
      ]
    : [];

  const troubled = (status?.sources ?? []).filter((s) => s.status === "degraded" || s.status === "down");
  const day = board?.summary.all;
  const provisionalBoard = board?.rows.some((r) => r.source === "tsetmc") ?? false;
  const connectionColor =
    connectionState === "open" ? "var(--status-good)" : connectionState === "connecting" ? "var(--status-warning)" : "var(--status-critical)";

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold text-text-primary">{t("fp.title")}</h1>
          <p className="text-sm text-text-muted">{t("fp.subtitle")}</p>
        </div>
        <div className="flex flex-wrap items-center gap-3 text-xs text-text-secondary">
          <span className="font-medium" style={{ color: connectionColor }}>
            ● {t(connectionState === "open" ? "conn.live" : connectionState === "connecting" ? "conn.connecting" : "conn.disconnected")}
          </span>
          {overviewRaw?.marketStateTitle && <span>{t("fp.marketState", { state: overviewRaw.marketStateTitle })}</span>}
          <span className="text-text-muted">
            {t("lastUpdate")} {formatRelativeTime(lastMessageAt ? new Date(lastMessageAt).toISOString() : null, now, t)}
          </span>
        </div>
      </div>

      {troubled.length > 0 && (
        <Link
          href="/health"
          className="rounded-lg border border-[var(--status-warning)]/40 bg-[var(--status-warning)]/10 px-4 py-3 text-sm text-text-primary hover:underline"
        >
          ⚠ {t("fp.sourceTrouble", { sources: troubled.map((s) => t(`source.name.${s.source_id}` as TranslationKey)).join("، ") })}
        </Link>
      )}

      {error && !board && <EmptyState title={t("common.loadFailed")} detail={error} />}

      <section className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <PriceTile series="weekly" summary={board?.summary.weekly} />
        <PriceTile series="monthly" summary={board?.summary.monthly} />
        <PriceTile series="all" summary={day} />
        <StatTile
          label={t("fp.tile.activity", { day: board?.jalali ?? "—" })}
          value={day ? formatCompact(day.value) : "—"}
          unit={day ? t("unit.rial") : undefined}
          delta={day ? t("fp.tile.activityDetail", { trades: formatInt(day.trades), contracts: formatInt(day.contracts) }) : null}
        />
      </section>

      <ForecastSummaryCard />

      <section className="rounded-lg border border-border-hairline bg-surface-1 p-4">
        <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-sm font-semibold text-text-primary">{t("fp.chart.title")}</h2>
          <Link href="/history" className="text-xs font-medium text-[var(--series-1)] hover:underline">
            {t("fp.chart.more")}
          </Link>
        </div>
        {history && (history.daily.weekly?.length || history.daily.monthly?.length) ? (
          <TimeLineChart
            series={[toTimeSeries(t, "weekly", history.daily.weekly), toTimeSeries(t, "monthly", history.daily.monthly)]}
            formatValue={price}
            formatAxis={(v) => formatCompact(v)}
            monthTick={(j) => monthTick(t, j)}
            ariaLabel={t("fp.chart.title")}
            provisionalLabel={t("source.tsetmc")}
          />
        ) : (
          <EmptyState title={history ? t("common.noData") : t("common.loading")} />
        )}
        <p className="mt-2 text-xs text-text-muted">{t("fp.chart.note")}</p>
      </section>

      <section className="flex flex-col gap-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-sm font-semibold text-text-primary">{t("fp.board.title", { day: board?.jalali ?? "—" })}</h2>
          {provisionalBoard && <p className="text-xs text-[var(--status-warning)]">{t("fp.board.provisional")}</p>}
        </div>
        {board && board.rows.length > 0 ? (
          <ContractsTable rows={board.rows} />
        ) : (
          <EmptyState title={board ? t("common.noData") : t("common.loading")} />
        )}
      </section>

      <section>
        <h2 className="mb-3 text-sm font-semibold text-text-primary">{t("fp.glance.title")}</h2>
        {!overviewRaw ? (
          <EmptyState title={t("fp.glance.empty.title")} detail={t("fp.glance.empty.detail")} />
        ) : (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {glance.map((g) => (
              <StatTile key={g.label} label={t(g.label)} value={g.value} />
            ))}
          </div>
        )}
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="text-sm font-semibold text-text-primary">{t("fp.book.title")}</h2>
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <BestLimitsTable title={t("fp.book.demand")} quotes={quotes} side="DEMAND" />
          <BestLimitsTable title={t("fp.book.supply")} quotes={quotes} side="SUPPLY" />
        </div>
      </section>
    </div>
  );
}
