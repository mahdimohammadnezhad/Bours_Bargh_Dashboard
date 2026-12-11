"use client";

import { useEffect, useState } from "react";
import { EmptyState } from "@/components/EmptyState";
import { StatusPill } from "@/components/StatusPill";
import { SectionCard, isolate, signedPct } from "@/components/analytics/common";
import { api } from "@/lib/api";
import { formatInt, formatRelativeTime, jalaliDate } from "@/lib/format";
import { useI18n, type TranslationKey } from "@/lib/i18n";
import type { AgreementItem, DataStatus, SourceHealth, SourceStatus } from "@/lib/types";

const price = (v: number) => formatInt(Math.round(v));

const AGREEMENT_COLOR: Record<AgreementItem["status"], string> = {
  matched: "var(--status-good)",
  incomplete: "var(--status-warning)",
  mismatched: "var(--status-critical)",
};

function interval(t: ReturnType<typeof useI18n>["t"], seconds: number | null): string {
  if (!seconds) return "—";
  return seconds >= 60 ? t("ds.every.min", { n: Math.round(seconds / 60) }) : t("ds.every.sec", { n: Math.round(seconds) });
}

function SourceCard({ source, now }: { source: SourceHealth; now: number }) {
  const { t } = useI18n();
  return (
    <div className="flex flex-col gap-2 rounded-lg border border-border-hairline bg-surface-1 p-4">
      <div className="flex items-start justify-between gap-2">
        <div>
          <p className="text-sm font-semibold text-text-primary">{t(`source.name.${source.source_id}` as TranslationKey)}</p>
          <p className="text-xs text-text-muted">{t(`ds.role.${source.source_id}` as TranslationKey)}</p>
        </div>
        <StatusPill status={source.status} />
      </div>
      <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-xs">
        <dt className="text-text-muted">{t("ds.lastSuccess")}</dt>
        <dd className="text-text-primary">{formatRelativeTime(source.last_success_at, now, t)}</dd>
        <dt className="text-text-muted">{t("ds.cadence")}</dt>
        <dd className="text-text-primary">{interval(t, source.poll_interval_seconds)}</dd>
        {source.latency_ms !== null && (
          <>
            <dt className="text-text-muted">{t("ds.latency")}</dt>
            <dd className="tabular-nums text-text-primary">{isolate(`${(source.latency_ms / 1000).toFixed(1)}s`)}</dd>
          </>
        )}
      </dl>
      {source.consecutive_failures > 0 && source.last_error && (
        <p className="ltr-content rounded-md bg-[var(--status-critical)]/10 px-2 py-1 text-[11px] text-[var(--status-critical)]">
          {source.last_error}
        </p>
      )}
    </div>
  );
}

export default function DataStatusPage() {
  const { t } = useI18n();
  const [data, setData] = useState<DataStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    let cancelled = false;
    const load = () =>
      api
        .dataStatus()
        .then((d) => {
          if (cancelled) return;
          setData(d);
          setError(null);
          setNow(Date.now());
        })
        .catch((err) => !cancelled && setError(String(err)));
    load();
    const id = setInterval(load, 30000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, []);

  if (error && !data) return <EmptyState title={t("ds.unreachable")} detail={error} />;
  if (!data) return <EmptyState title={t("common.loading")} />;

  const troubled = data.sources.filter((s) => s.status === "degraded" || s.status === "down");
  const weatherStatus: SourceStatus = data.weather.last_fetched_at ? "healthy" : "unknown";
  const ag = data.agreement;
  const verdict =
    troubled.length > 0 ? "trouble" : ag.mismatched > 0 ? "mismatch" : data.provisional_days.length > 0 ? "pending" : "ok";
  const coverageTypes = (["weekly", "monthly"] as const).filter((k) => data.coverage[k]);

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-lg font-semibold text-text-primary">{t("ds.title")}</h1>
        <p className="text-sm text-text-muted">{t("ds.subtitle")}</p>
      </div>

      <section
        className={`rounded-lg border px-4 py-3 ${
          verdict === "ok"
            ? "border-[var(--status-good)]/40 bg-[var(--status-good)]/10"
            : verdict === "pending"
              ? "border-border-hairline bg-surface-1"
              : "border-[var(--status-warning)]/40 bg-[var(--status-warning)]/10"
        }`}
      >
        <p className="text-sm font-semibold text-text-primary">{t(`ds.verdict.${verdict}`)}</p>
        <p className="mt-1 text-xs text-text-secondary">
          {t("ds.verdict.detail", {
            latest: jalaliDate(data.latest_day),
            final: jalaliDate(data.latest_final_day),
            today: jalaliDate(data.today),
          })}
        </p>
      </section>

      <section className="grid grid-cols-1 gap-3 md:grid-cols-3">
        {data.sources.map((s) => (
          <SourceCard key={s.source_id} source={s} now={now} />
        ))}
        <div className="flex flex-col gap-2 rounded-lg border border-border-hairline bg-surface-1 p-4">
          <div className="flex items-start justify-between gap-2">
            <div>
              <p className="text-sm font-semibold text-text-primary">{t("source.name.weather")}</p>
              <p className="text-xs text-text-muted">{t("ds.role.weather")}</p>
            </div>
            <StatusPill status={weatherStatus} />
          </div>
          <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-xs">
            <dt className="text-text-muted">{t("ds.lastSuccess")}</dt>
            <dd className="text-text-primary">{formatRelativeTime(data.weather.last_fetched_at, now, t)}</dd>
            <dt className="text-text-muted">{t("ds.weather.observed")}</dt>
            <dd className="tabular-nums text-text-primary">{jalaliDate(data.weather.last_observed_day)}</dd>
            <dt className="text-text-muted">{t("ds.weather.forecast")}</dt>
            <dd className="tabular-nums text-text-primary">{jalaliDate(data.weather.forecast_until)}</dd>
          </dl>
        </div>
      </section>

      <SectionCard title={t("ds.coverage.title")} note={t("ds.coverage.note")}>
        {coverageTypes.length === 0 ? (
          <EmptyState title={t("common.noData")} />
        ) : (
          <div className="overflow-x-auto rounded-md border border-border-hairline">
            <table className="w-full min-w-[620px] border-collapse text-sm">
              <thead>
                <tr className="border-b border-border-hairline bg-surface-0 text-xs text-text-muted">
                  <th className="px-3 py-2 text-start font-medium">{t("ds.col.type")}</th>
                  <th className="px-3 py-2 text-end font-medium">{t("ds.col.span")}</th>
                  <th className="px-3 py-2 text-end font-medium">{t("col.tradingDays")}</th>
                  <th className="px-3 py-2 text-end font-medium">{t("ds.col.contracts")}</th>
                  <th className="px-3 py-2 text-end font-medium">{t("ds.col.lastFinal")}</th>
                  <th className="px-3 py-2 text-end font-medium">{t("ds.col.pending")}</th>
                </tr>
              </thead>
              <tbody>
                {coverageTypes.map((k) => {
                  const c = data.coverage[k]!;
                  return (
                    <tr key={k} className="border-b border-border-hairline last:border-0">
                      <td className="px-3 py-2 text-start font-medium text-text-primary">{t(`series.${k}` as TranslationKey)}</td>
                      <td className="px-3 py-2 text-end tabular-nums text-text-secondary">
                        {jalaliDate(c.first_day)} – {jalaliDate(c.last_day)}
                      </td>
                      <td className="px-3 py-2 text-end tabular-nums text-text-primary">{formatInt(c.trading_days)}</td>
                      <td className="px-3 py-2 text-end tabular-nums text-text-secondary">{formatInt(c.contracts)}</td>
                      <td className="px-3 py-2 text-end tabular-nums text-text-secondary">{jalaliDate(c.last_final_day)}</td>
                      <td className="px-3 py-2 text-end tabular-nums text-text-secondary">{formatInt(c.provisional_rows)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        <p className="mt-2 text-xs text-text-muted">
          {data.provisional_days.length > 0
            ? t("ds.pending.days", { days: data.provisional_days.map((d) => jalaliDate(d)).join("، ") })
            : t("ds.pending.none")}
        </p>
      </SectionCard>

      <SectionCard title={t("ds.agreement.title")} note={t("ds.agreement.note", { n: ag.days })}>
        {ag.checked === 0 ? (
          <p className="text-sm text-text-secondary">{t("ds.agreement.none")}</p>
        ) : (
          <>
            <div className="mb-3 flex flex-wrap gap-2 text-xs">
              {(["matched", "incomplete", "mismatched"] as const).map((k) => (
                <span key={k} className="rounded-md border border-border-hairline bg-surface-0 px-2.5 py-1 text-text-secondary">
                  <span style={{ color: AGREEMENT_COLOR[k] }}>●</span> {t(`ds.agreement.${k}`)}:{" "}
                  <span className="font-semibold tabular-nums text-text-primary">{ag[k]}</span>
                </span>
              ))}
            </div>
            <div className="overflow-x-auto rounded-md border border-border-hairline">
              <table className="w-full min-w-[620px] border-collapse text-sm">
                <thead>
                  <tr className="border-b border-border-hairline bg-surface-0 text-xs text-text-muted">
                    <th className="px-3 py-2 text-start font-medium">{t("col.date")}</th>
                    <th className="px-3 py-2 text-start font-medium">{t("col.contract")}</th>
                    <th className="px-3 py-2 text-end font-medium">TSETMC</th>
                    <th className="px-3 py-2 text-end font-medium">IEE</th>
                    <th className="px-3 py-2 text-end font-medium">{t("ds.col.diff")}</th>
                    <th className="px-3 py-2 text-start font-medium">{t("ds.col.result")}</th>
                  </tr>
                </thead>
                <tbody>
                  {ag.items.slice(0, 20).map((i) => (
                    <tr key={`${i.symbol}:${i.day}`} className="border-b border-border-hairline last:border-0">
                      <td className="px-3 py-2 tabular-nums text-text-secondary">{i.jalali}</td>
                      <td className="px-3 py-2 text-text-primary">{i.contract_name}</td>
                      <td className="px-3 py-2 text-end tabular-nums text-text-secondary">
                        {price(i.tsetmc_price)} <span className="text-text-muted">({i.tsetmc_trades})</span>
                      </td>
                      <td className="px-3 py-2 text-end tabular-nums text-text-secondary">
                        {price(i.iee_price)} <span className="text-text-muted">({i.iee_trades})</span>
                      </td>
                      <td className="px-3 py-2 text-end tabular-nums text-text-secondary">{signedPct(i.diff_pct, 2)}</td>
                      <td className="px-3 py-2 text-start text-xs" style={{ color: AGREEMENT_COLOR[i.status] }}>
                        {t(`ds.agreement.${i.status}`)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="mt-2 text-[11px] text-text-muted">{t("ds.agreement.legend")}</p>
          </>
        )}
      </SectionCard>

      <SectionCard title={t("ds.problems.title")} note={t("ds.problems.note")}>
        <div className="mb-3 flex flex-wrap gap-2 text-xs">
          {data.cycles_24h.map((c) => (
            <span key={c.source_id} className="rounded-md border border-border-hairline bg-surface-0 px-2.5 py-1 text-text-secondary">
              {t(`source.name.${c.source_id}` as TranslationKey)}: {t("ds.cycles", { ok: formatInt(c.success), err: formatInt(c.error) })}
            </span>
          ))}
        </div>
        {data.problems.length === 0 ? (
          <p className="text-sm text-text-secondary">{t("ds.problems.none")}</p>
        ) : (
          <ul className="flex flex-col gap-1.5">
            {data.problems.map((p, i) => (
              <li key={i} className="flex flex-wrap items-baseline gap-2 rounded-md border border-border-hairline bg-surface-0 px-3 py-2 text-xs">
                <span className="text-text-secondary">{t(`source.name.${p.source_id}` as TranslationKey)}</span>
                <span className="text-text-muted">{formatRelativeTime(p.at, now, t)}</span>
                {p.http_status && <span className="ltr-content text-text-muted">HTTP {p.http_status}</span>}
                <span className="ltr-content min-w-0 flex-1 truncate text-[var(--status-critical)]">{p.message ?? ""}</span>
              </li>
            ))}
          </ul>
        )}
      </SectionCard>
    </div>
  );
}
