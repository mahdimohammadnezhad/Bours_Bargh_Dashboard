"use client";

import { useEffect, useState } from "react";
import { EmptyState } from "@/components/EmptyState";
import { SegmentedChips } from "@/components/SegmentedChips";
import { StatTile } from "@/components/StatTile";
import { TimeLineChart } from "@/components/charts/TimeLineChart";
import { api } from "@/lib/api";
import { formatCompact, formatInt } from "@/lib/format";
import { useI18n, type TranslationKey } from "@/lib/i18n";
import { SERIES_COLOR, monthTick, seriesLabel } from "@/lib/series";
import type { LastDay, Overview, Series } from "@/lib/types";
import { SectionCard, isolate, monthLabel, price, signedPct } from "./common";

const WINDOWS = [30, 90, 180, 365] as const;

function lastLine(t: ReturnType<typeof useI18n>["t"], last: LastDay): string {
  return [
    last.jalali,
    last.change_pct !== null && last.prev_day ? t("ov.vsPrev", { change: signedPct(last.change_pct) }) : null,
    last.provisional ? t("source.tsetmc") : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

export function OverviewTab({ series }: { series: Series }) {
  const { t } = useI18n();
  const [windowDays, setWindowDays] = useState<number>(90);
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    api
      .overview(series, windowDays)
      .then((d) => {
        if (cancelled) return;
        setData(d);
        setError(null);
      })
      .catch((err) => !cancelled && setError(String(err)));
    return () => {
      cancelled = true;
    };
  }, [series, windowDays]);

  if (error) return <EmptyState title={t("common.loadFailed")} detail={error} />;
  if (!data) return <EmptyState title={t("common.loading")} />;
  if (data.status !== "ok" || !data.stats || !data.last) {
    return <EmptyState title={t("analytics.insufficient.title")} detail={t("analytics.insufficient.detail", { n: data.trading_days, need: data.min_required })} />;
  }
  const s = data.stats;

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SegmentedChips
          label={t("ov.window")}
          options={WINDOWS.map((w) => ({ value: w, label: t("ov.window.days", { n: w }) }))}
          value={windowDays}
          onChange={setWindowDays}
        />
        <p className="text-xs text-text-muted">
          {t("ov.scope", { series: seriesLabel(t, series), n: data.days.length, from: data.days[0]?.jalali ?? "—", to: data.last.jalali })}
        </p>
      </div>

      <section className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile label={t("ov.last")} value={price(data.last.price)} unit={t("analytics.unit")} delta={lastLine(t, data.last)} />
        <StatTile label={t("ov.vwap")} value={price(s.vwap)} delta={t("ov.vwap.note")} />
        <StatTile label={t("ov.low")} value={price(s.low.price)} delta={s.low.jalali} />
        <StatTile label={t("ov.high")} value={price(s.high.price)} delta={s.high.jalali} />
        <StatTile label={t("ov.trend")} value={signedPct(s.trend_pct)} delta={t("ov.trend.note")} />
        <StatTile
          label={t("ov.volatility")}
          value={s.daily_volatility_pct === null ? "—" : isolate(`${s.daily_volatility_pct.toFixed(1)}%`)}
          delta={t("ov.volatility.note")}
        />
        <StatTile label={t("ov.value")} value={formatCompact(s.total_value)} unit={t("unit.rial")} delta={t("ov.trades", { n: formatInt(s.total_trades) })} />
        <StatTile
          label={t("ov.position")}
          value={isolate(`${Math.round(s.last_percentile)}%`)}
          delta={t("ov.position.note")}
        />
      </section>

      {data.by_type.length > 0 && (
        <SectionCard title={t("ov.types.title")} note={t("ov.types.note")}>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {data.by_type.map((b) => (
              <div key={b.contract_type} className="rounded-md border border-border-hairline bg-surface-0 px-3 py-2.5">
                <p className="flex items-center gap-2 text-xs font-semibold text-text-secondary">
                  <span className="inline-block h-2 w-2 rounded-full" style={{ background: SERIES_COLOR[b.contract_type as Series] }} aria-hidden />
                  {t(`series.${b.contract_type}` as TranslationKey)}
                </p>
                {b.last ? (
                  <>
                    <p className="mt-1 text-xl font-semibold tabular-nums text-text-primary">{price(b.last.price)}</p>
                    <p className="text-xs text-text-muted">{lastLine(t, b.last)}</p>
                    <p className="mt-1 text-xs text-text-secondary">
                      {t("ov.types.window", { vwap: price(b.window_vwap), n: b.window_trading_days })}
                    </p>
                  </>
                ) : (
                  <p className="mt-1 text-xs text-text-muted">{t("common.noData")}</p>
                )}
              </div>
            ))}
          </div>
        </SectionCard>
      )}

      <SectionCard title={t("ov.chart.title")}>
        <TimeLineChart
          series={[
            {
              key: series,
              label: seriesLabel(t, series),
              color: SERIES_COLOR[series],
              points: data.days.map((d) => ({ day: d.day, jalali: d.jalali, value: d.price, provisional: d.provisional })),
            },
          ]}
          formatValue={price}
          formatAxis={(v) => formatCompact(v)}
          monthTick={(j) => monthTick(t, j)}
          ariaLabel={t("ov.chart.title")}
          provisionalLabel={t("source.tsetmc")}
        />
      </SectionCard>

      <SectionCard title={t("ov.months.title")} note={t("ov.months.note")}>
        <div className="overflow-x-auto rounded-md border border-border-hairline">
          <table className="w-full min-w-[680px] border-collapse text-sm">
            <thead>
              <tr className="border-b border-border-hairline bg-surface-0 text-xs text-text-muted">
                <th className="px-3 py-2 text-start font-medium">{t("col.month")}</th>
                <th className="px-3 py-2 text-end font-medium">{t("col.vwap")}</th>
                <th className="px-3 py-2 text-end font-medium">{t("col.minMax")}</th>
                <th className="px-3 py-2 text-end font-medium">{t("ov.months.change")}</th>
                <th className="px-3 py-2 text-end font-medium">{t("col.tradingDays")}</th>
                <th className="px-3 py-2 text-end font-medium">{t("col.trades")}</th>
                <th className="px-3 py-2 text-end font-medium">{t("col.value")}</th>
              </tr>
            </thead>
            <tbody>
              {data.months.map((m) => (
                <tr key={m.label} className="border-b border-border-hairline last:border-0">
                  <td className="px-3 py-2 text-start font-medium text-text-primary">{monthLabel(t, m.label)}</td>
                  <td className="px-3 py-2 text-end font-semibold tabular-nums text-text-primary">{price(m.vwap)}</td>
                  <td className="px-3 py-2 text-end text-xs tabular-nums text-text-secondary">
                    {price(m.low)} – {price(m.high)}
                  </td>
                  <td className="px-3 py-2 text-end tabular-nums text-text-secondary">
                    {m.trading_days > 1 ? signedPct(100 * (m.last_price / m.first_price - 1)) : "—"}
                  </td>
                  <td className="px-3 py-2 text-end tabular-nums text-text-secondary">{m.trading_days}</td>
                  <td className="px-3 py-2 text-end tabular-nums text-text-secondary">{formatInt(m.trades)}</td>
                  <td className="px-3 py-2 text-end tabular-nums text-text-secondary">{formatCompact(m.value)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </SectionCard>
    </div>
  );
}
