"use client";

import Link from "next/link";
import { Suspense, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { ContractsTable } from "@/components/ContractsTable";
import { EmptyState } from "@/components/EmptyState";
import { SegmentedChips } from "@/components/SegmentedChips";
import { StatTile } from "@/components/StatTile";
import { TimeLineChart, type TimeSeries } from "@/components/charts/TimeLineChart";
import { api } from "@/lib/api";
import { formatCompact, formatInt, isoDay, jalaliDate } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import { SERIES_COLOR, monthTick, seriesLabel, toTimeSeries } from "@/lib/series";
import { SERIES, type ContractDay, type FreePowerHistory, type Series } from "@/lib/types";

type Range = "30" | "90" | "365" | "all" | "custom";
const RANGES: Range[] = ["30", "90", "365", "all"];
// Before the first Free Power forward trade at IEE (1404/01/27 = 2025-04-16).
const EARLIEST = "2025-01-01";

const price = (v: number) => formatInt(Math.round(v));

function rangeStart(range: Range): string | undefined {
  if (range === "all") return EARLIEST;
  if (range === "custom") return undefined;
  return isoDay(new Date(Date.now() - Number(range) * 86_400_000));
}

function downloadCsv(filename: string, rows: ContractDay[]) {
  const header = [
    "jalali_date", "date", "symbol", "contract_type", "contract", "delivery_start", "delivery_end",
    "price_rial_per_kwh", "min_price", "max_price", "last_price", "volume", "energy_kwh", "value_rial", "trades", "source",
  ];
  const cell = (v: unknown) => (v === null || v === undefined ? "" : /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
  const lines = rows.map((r) =>
    [
      r.jalali, r.trade_date, r.symbol, r.contract_type, r.contract_name, r.delivery_start_jalali, r.delivery_end_jalali,
      r.price, r.min_price, r.max_price, r.last_price, r.volume, r.energy_kwh, r.value, r.trades, r.source,
    ]
      .map(cell)
      .join(","),
  );
  // BOM so Excel opens the Persian contract names as UTF-8.
  const blob = new Blob(["﻿" + [header.join(","), ...lines].join("\n")], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export default function HistoryPage() {
  return (
    <Suspense fallback={null}>
      <HistoryPageInner />
    </Suspense>
  );
}

function HistoryPageInner() {
  const { t } = useI18n();
  const searchParams = useSearchParams();
  // ?symbol= (from the order book) narrows the page to one contract.
  const [symbol, setSymbol] = useState<string | null>(() => searchParams.get("symbol"));
  const [contractType, setContractType] = useState<Series>("all");
  const [range, setRange] = useState<Range>(() => (searchParams.get("symbol") ? "all" : "90"));
  const [from, setFrom] = useState<string>(() => rangeStart(searchParams.get("symbol") ? "all" : "90") ?? EARLIEST);
  const [to, setTo] = useState<string>("");
  // The filters a response was loaded for: while they differ from the
  // current ones, the previous result stays on screen, dimmed.
  const requestKey = `${from}|${to}|${contractType}`;
  const [loaded, setLoaded] = useState<{ key: string; data: FreePowerHistory } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const data = loaded?.data ?? null;
  const loading = loaded?.key !== requestKey;

  useEffect(() => {
    let cancelled = false;
    api
      .history(from || undefined, to || undefined, contractType)
      .then((d) => {
        if (cancelled) return;
        setLoaded({ key: `${from}|${to}|${contractType}`, data: d });
        setError(null);
      })
      .catch((err) => !cancelled && setError(String(err)));
    return () => {
      cancelled = true;
    };
  }, [from, to, contractType]);

  const pickRange = (r: Range) => {
    setRange(r);
    setFrom(rangeStart(r) ?? from);
    setTo("");
  };

  const rows = useMemo(() => (data ? data.rows.filter((r) => !symbol || r.symbol === symbol) : []), [data, symbol]);
  const chartSeries: TimeSeries[] = useMemo(() => {
    if (!data) return [];
    if (symbol) {
      const own = [...rows].reverse();
      return [
        {
          key: symbol,
          label: own[0]?.contract_name ?? symbol,
          color: SERIES_COLOR[(own[0]?.contract_type as Series) ?? "all"] ?? SERIES_COLOR.all,
          points: own.map((r) => ({ day: r.trade_date, jalali: r.jalali, value: r.price, provisional: r.source === "tsetmc" })),
        },
      ];
    }
    const kinds: Series[] = contractType === "all" ? ["weekly", "monthly"] : [contractType];
    return kinds.map((k) => toTimeSeries(t, k, data.daily[k]));
  }, [data, rows, symbol, contractType, t]);

  const tradingDays = new Set(rows.map((r) => r.trade_date)).size;
  const totalValue = rows.reduce((sum, r) => sum + r.value, 0);
  const totalEnergy = rows.reduce((sum, r) => sum + r.energy_kwh, 0);
  const symbolName = rows[0]?.contract_name ?? symbol;

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-lg font-semibold text-text-primary">{t("history.title")}</h1>
        <p className="text-sm text-text-muted">{t("history.subtitle")}</p>
      </div>

      <section className="flex flex-col gap-3 rounded-lg border border-border-hairline bg-surface-1 p-4">
        {symbol ? (
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className="text-text-secondary">{t("history.oneContract")}</span>
            <span className="font-semibold text-text-primary">{symbolName}</span>
            <button
              type="button"
              onClick={() => setSymbol(null)}
              className="rounded-full border border-border-hairline px-2.5 py-0.5 text-xs text-text-secondary hover:text-text-primary"
            >
              {t("history.allContracts")} ✕
            </button>
          </div>
        ) : (
          <SegmentedChips
            label={t("history.type")}
            options={SERIES.map((s) => ({ value: s, label: seriesLabel(t, s) }))}
            value={contractType}
            onChange={setContractType}
          />
        )}
        <SegmentedChips
          label={t("history.range")}
          options={RANGES.map((r) => ({ value: r, label: t(`history.range.${r}`) }))}
          value={range}
          onChange={pickRange}
        />
        <div className="flex flex-wrap items-end gap-3">
          <label className="flex flex-col gap-1 text-xs text-text-muted">
            {t("history.from")}
            <input
              type="date"
              value={from}
              max={to || undefined}
              onChange={(e) => {
                setRange("custom");
                setFrom(e.target.value);
              }}
              className="ltr-content rounded-md border border-border-hairline bg-surface-0 px-2.5 py-1.5 text-sm text-text-primary"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs text-text-muted">
            {t("history.to")}
            <input
              type="date"
              value={to}
              min={from || undefined}
              onChange={(e) => {
                setRange("custom");
                setTo(e.target.value);
              }}
              className="ltr-content rounded-md border border-border-hairline bg-surface-0 px-2.5 py-1.5 text-sm text-text-primary"
            />
          </label>
          {data && (
            <p className="pb-2 text-xs text-text-secondary">
              {t("history.shownRange", { from: jalaliDate(data.start), to: jalaliDate(data.end) })}
            </p>
          )}
        </div>
      </section>

      {error ? (
        <EmptyState title={t("common.loadFailed")} detail={error} />
      ) : !data ? (
        <EmptyState title={t("common.loading")} />
      ) : rows.length === 0 ? (
        <EmptyState title={t("history.empty.title")} detail={t("history.empty.detail")} />
      ) : (
        <div className={`flex flex-col gap-6 ${loading ? "opacity-60" : ""}`}>
          <section className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <StatTile label={t("history.stat.days")} value={formatInt(tradingDays)} delta={t("history.stat.rows", { n: formatInt(rows.length) })} />
            <StatTile label={t("history.stat.vwap")} value={totalEnergy ? price(totalValue / totalEnergy) : "—"} unit={t("analytics.unit")} />
            <StatTile label={t("history.stat.range")} value={`${price(Math.min(...rows.map((r) => r.price)))} – ${price(Math.max(...rows.map((r) => r.price)))}`} />
            <StatTile label={t("history.stat.value")} value={formatCompact(totalValue)} unit={t("unit.rial")} />
          </section>

          <section className="rounded-lg border border-border-hairline bg-surface-1 p-4">
            <h2 className="mb-3 text-sm font-semibold text-text-primary">{t("history.chart.title")}</h2>
            <TimeLineChart
              series={chartSeries}
              formatValue={price}
              formatAxis={(v) => formatCompact(v)}
              monthTick={(j) => monthTick(t, j)}
              ariaLabel={t("history.chart.title")}
              provisionalLabel={t("source.tsetmc")}
            />
          </section>

          <section className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-text-primary">{t("history.table.title")}</h2>
              <button
                type="button"
                onClick={() => downloadCsv(`free_power_${symbol ?? contractType}_${data.start}_${data.end}.csv`, rows)}
                className="rounded-md border border-border-hairline bg-surface-0 px-2.5 py-1 text-xs font-medium text-text-primary transition-colors hover:bg-surface-2"
              >
                {t("history.export")}
              </button>
            </div>
            <ContractsTable rows={rows} showDate maxRows={500} />
            <p className="text-xs text-text-muted">
              {t("history.note")} <Link href="/health" className="text-[var(--series-1)] hover:underline">{t("nav.health")}</Link>
            </p>
          </section>
        </div>
      )}
    </div>
  );
}
