"use client";

import { Suspense, useState } from "react";
import { useSearchParams } from "next/navigation";
import { SegmentedChips } from "@/components/SegmentedChips";
import { AnomaliesTab } from "@/components/analytics/AnomaliesTab";
import { ForecastTab } from "@/components/analytics/ForecastTab";
import { OverviewTab } from "@/components/analytics/OverviewTab";
import { PatternsTab } from "@/components/analytics/PatternsTab";
import { RecommendationsTab } from "@/components/analytics/RecommendationsTab";
import { useI18n, type TranslationKey } from "@/lib/i18n";
import { seriesLabel } from "@/lib/series";
import { DEFAULT_SERIES, SERIES, type Series } from "@/lib/types";

const TAB_KEYS = ["overview", "anomalies", "forecast", "patterns", "recommendations"] as const;
type TabKey = (typeof TAB_KEYS)[number];

export default function AnalyticsPage() {
  return (
    <Suspense fallback={null}>
      <AnalyticsPageInner />
    </Suspense>
  );
}

function AnalyticsPageInner() {
  const { t } = useI18n();
  // ?tab= and ?series= let other pages deep-link.
  const searchParams = useSearchParams();
  const [active, setActive] = useState<TabKey>(() => {
    const requested = searchParams.get("tab");
    return TAB_KEYS.includes(requested as TabKey) ? (requested as TabKey) : "overview";
  });
  const [series, setSeries] = useState<Series>(() => {
    const requested = searchParams.get("series");
    return SERIES.includes(requested as Series) ? (requested as Series) : DEFAULT_SERIES;
  });

  return (
    <div className="flex flex-col gap-5">
      <div>
        <h1 className="text-lg font-semibold text-text-primary">{t("analytics.title")}</h1>
        <p className="text-sm text-text-muted">{t("analytics.subtitle")}</p>
      </div>

      <div className="flex flex-col gap-1.5 rounded-lg border border-border-hairline bg-surface-1 px-4 py-3">
        <SegmentedChips
          label={t("analytics.series")}
          options={SERIES.map((s) => ({ value: s, label: seriesLabel(t, s) }))}
          value={series}
          onChange={setSeries}
        />
        <p className="text-xs text-text-muted">{t(`series.${series}.note` as TranslationKey)}</p>
      </div>

      <div className="flex gap-1 overflow-x-auto border-b border-border-hairline">
        {TAB_KEYS.map((tab) => (
          <button
            key={tab}
            onClick={() => setActive(tab)}
            className={`whitespace-nowrap rounded-t-md px-3 py-2 text-sm font-medium ${
              active === tab ? "border-b-2 border-[var(--series-1)] text-text-primary" : "text-text-secondary hover:text-text-primary"
            }`}
          >
            {t(`analytics.tab.${tab}` as TranslationKey)}
          </button>
        ))}
      </div>

      {/* key={series}: each series is a fresh load, not a stale mix. */}
      {active === "overview" ? (
        <OverviewTab key={series} series={series} />
      ) : active === "anomalies" ? (
        <AnomaliesTab key={series} series={series} />
      ) : active === "forecast" ? (
        <ForecastTab key={series} series={series} />
      ) : active === "patterns" ? (
        <PatternsTab key={series} series={series} />
      ) : (
        <RecommendationsTab key={series} series={series} />
      )}
    </div>
  );
}
