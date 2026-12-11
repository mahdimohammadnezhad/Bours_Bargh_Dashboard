import type { TranslationKey } from "./i18n";
import type { Series, SeriesDay } from "./types";
import type { TimeSeries } from "@/components/charts/TimeLineChart";

type Translate = (key: TranslationKey, vars?: Record<string, string | number>) => string;

/** One color per Free Power series, everywhere on the dashboard. */
export const SERIES_COLOR: Record<Series, string> = {
  all: "var(--series-3)",
  weekly: "var(--series-1)",
  monthly: "var(--series-2)",
};

export function seriesLabel(t: Translate, series: Series): string {
  return t(`series.${series}` as TranslationKey);
}

/** Axis label for a month's first trading day: "آبان ۰۵" / "Aban 05". */
export function monthTick(t: Translate, jalali: string): string {
  const [year, month] = jalali.split("/");
  return `${t(`month.${Number(month)}` as TranslationKey)} ${year.slice(2)}`;
}

export function toTimeSeries(t: Translate, series: Series, days: SeriesDay[] | undefined): TimeSeries {
  return {
    key: series,
    label: seriesLabel(t, series),
    color: SERIES_COLOR[series],
    points: (days ?? []).map((d) => ({ day: d.day, jalali: d.jalali, value: d.price, provisional: d.provisional })),
  };
}
