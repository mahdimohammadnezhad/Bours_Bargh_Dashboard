"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { isolate, monthLabel, price, signedPct } from "@/components/analytics/common";
import { api } from "@/lib/api";
import { useI18n, type TranslationKey } from "@/lib/i18n";
import type { ForecastResponse, RecommendationResponse } from "@/lib/types";

/** Where Free Power is heading, at a glance: the next two weeks' 80% range
 * (or the next month, once a validated monthly outlook exists) and the
 * 1-3 month signal, over all forward base-load contracts. Renders nothing
 * until there is data. */
export function ForecastSummaryCard() {
  const { t } = useI18n();
  const [forecast, setForecast] = useState<ForecastResponse | null>(null);
  const [rec, setRec] = useState<RecommendationResponse | null>(null);

  useEffect(() => {
    let cancelled = false;
    api.forecast("all").then((f) => !cancelled && setForecast(f)).catch(() => undefined);
    api.recommendations("all").then((r) => !cancelled && setRec(r)).catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  if (!forecast || forecast.last_price === null) return null;
  const nextMonth = forecast.monthly.status === "ok" ? forecast.monthly.points[0] : undefined;
  const shortEnd = forecast.daily.status === "ok" ? forecast.daily.points[forecast.daily.points.length - 1] : undefined;

  return (
    <section className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 rounded-lg border border-border-hairline bg-surface-1 px-4 py-3">
      <p className="text-xs font-medium text-text-secondary">{t("fc.card.title")}</p>
      {nextMonth && forecast.monthly.origin_price !== null ? (
        <p className="text-sm text-text-primary">
          {t("fc.forecastFor", { month: monthLabel(t, nextMonth.label) })}: <span className="font-semibold">{price(nextMonth.price)}</span>{" "}
          {signedPct(100 * (nextMonth.price / forecast.monthly.origin_price - 1))}
        </p>
      ) : (
        shortEnd && (
          <p className="text-sm text-text-primary">
            {t("fc.card.range14", { low: price(shortEnd.low), high: price(shortEnd.high), day: shortEnd.jalali })}
          </p>
        )
      )}
      {rec?.status === "ok" && rec.signal && (
        <p className="text-sm text-text-secondary">
          {t("fc.card.signal")} <span className="font-semibold text-text-primary">{t(`rc.signal.${rec.signal}` as TranslationKey)}</span>
          {rec.agreement_pct !== null && <span className="text-text-muted"> · {isolate(`${Math.round(rec.agreement_pct)}%`)}</span>}
        </p>
      )}
      <Link href="/analytics?tab=forecast" className="text-xs font-medium text-[var(--series-1)] hover:underline">
        {t("fc.card.more")}
      </Link>
    </section>
  );
}
