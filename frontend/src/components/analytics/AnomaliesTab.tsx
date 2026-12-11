"use client";

import { useEffect, useState } from "react";
import { EmptyState } from "@/components/EmptyState";
import { SegmentedChips } from "@/components/SegmentedChips";
import { api } from "@/lib/api";
import { formatCompact } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import { seriesLabel } from "@/lib/series";
import type { AnomaliesResponse, Anomaly, AnomalySeverity, Series } from "@/lib/types";
import { price, signedPct, weekdayName } from "./common";

const WINDOWS = [90, 180, 365] as const;

const SEVERITY_COLOR: Record<AnomalySeverity, string> = {
  low: "var(--status-neutral)",
  medium: "var(--status-warning)",
  high: "var(--status-critical)",
};

function AnomalyCard({ a, baselineDays }: { a: Anomaly; baselineDays: number }) {
  const { t } = useI18n();
  const isPrice = a.kind === "price_jump";
  return (
    <li className="flex flex-col gap-1 rounded-lg border border-border-hairline bg-surface-1 p-3">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className="font-semibold" style={{ color: SEVERITY_COLOR[a.severity] }}>
          ● {t(`an.severity.${a.severity}`)}
        </span>
        <span className="rounded-full border border-border-hairline px-2 py-0.5 text-text-secondary">{t(`an.kind.${a.kind}`)}</span>
        <span className="text-text-secondary">
          {weekdayName(t, a.day)} <span className="tabular-nums">{a.jalali}</span>
        </span>
        {a.provisional && <span className="text-[var(--status-warning)]">{t("source.tsetmc")}</span>}
      </div>
      {isPrice ? (
        <p className="text-sm text-text-primary">
          {t("an.price.text", { prev: price(a.prev_price), price: price(a.price), change: signedPct(a.value) })}
        </p>
      ) : (
        <p className="text-sm text-text-primary">{t("an.volume.text", { energy: formatCompact(a.energy_kwh), trades: a.trades, price: price(a.price) })}</p>
      )}
      <p className="text-xs text-text-muted">
        {isPrice
          ? t("an.price.typical", { n: baselineDays, low: signedPct(a.typical_low), high: signedPct(a.typical_high) })
          : t("an.volume.typical", { n: baselineDays, low: formatCompact(a.typical_low), high: formatCompact(a.typical_high) })}
      </p>
    </li>
  );
}

export function AnomaliesTab({ series }: { series: Series }) {
  const { t } = useI18n();
  const [windowDays, setWindowDays] = useState<number>(180);
  const [data, setData] = useState<AnomaliesResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    api
      .anomalies(series, windowDays)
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
  if (data.status !== "ok") {
    return <EmptyState title={t("analytics.insufficient.title")} detail={t("analytics.insufficient.detail", { n: data.checked_days, need: data.min_required })} />;
  }
  const prices = data.anomalies.filter((a) => a.kind === "price_jump").length;

  return (
    <div className="flex flex-col gap-4">
      <SegmentedChips
        label={t("ov.window")}
        options={WINDOWS.map((w) => ({ value: w, label: t("ov.window.days", { n: w }) }))}
        value={windowDays}
        onChange={setWindowDays}
      />
      <div className="rounded-lg border border-border-hairline bg-surface-1 px-4 py-3">
        <p className="text-sm font-medium text-text-primary">
          {t("an.summary", {
            series: seriesLabel(t, series),
            days: data.checked_days,
            prices,
            volumes: data.anomalies.length - prices,
          })}
        </p>
        <p className="mt-1 text-xs text-text-muted">{t("an.method", { n: data.baseline_days })}</p>
      </div>
      {data.anomalies.length === 0 ? (
        <EmptyState title={t("an.empty.title")} detail={t("an.empty.detail")} />
      ) : (
        <ul className="flex flex-col gap-2">
          {data.anomalies.map((a) => (
            <AnomalyCard key={`${a.day}:${a.kind}`} a={a} baselineDays={data.baseline_days} />
          ))}
        </ul>
      )}
    </div>
  );
}
