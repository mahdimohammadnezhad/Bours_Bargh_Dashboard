"use client";

import { SourceBadge } from "@/components/SourceBadge";
import { formatCompact, formatInt } from "@/lib/format";
import { useI18n, type TranslationKey } from "@/lib/i18n";
import type { ContractDay } from "@/lib/types";

const price = (v: number | null | undefined) => (v === null || v === undefined ? "—" : formatInt(Math.round(v)));

/** Free Power contracts' daily trading (free_power_daily rows). */
export function ContractsTable({ rows, showDate = false, maxRows }: { rows: ContractDay[]; showDate?: boolean; maxRows?: number }) {
  const { t } = useI18n();
  const shown = maxRows ? rows.slice(0, maxRows) : rows;
  return (
    <div className="overflow-x-auto rounded-lg border border-border-hairline">
      <table className="w-full min-w-[760px] border-collapse text-sm">
        <thead>
          <tr className="border-b border-border-hairline bg-surface-1 text-xs text-text-muted">
            {showDate && <th className="px-3 py-2 text-start font-medium">{t("col.date")}</th>}
            <th className="px-3 py-2 text-start font-medium">{t("col.contract")}</th>
            <th className="px-3 py-2 text-start font-medium">{t("col.delivery")}</th>
            <th className="px-3 py-2 text-end font-medium">{t("col.vwap")}</th>
            <th className="px-3 py-2 text-end font-medium">{t("col.minMax")}</th>
            <th className="px-3 py-2 text-end font-medium">{t("col.volume")}</th>
            <th className="px-3 py-2 text-end font-medium">{t("col.trades")}</th>
            <th className="px-3 py-2 text-end font-medium">{t("col.value")}</th>
            <th className="px-3 py-2 text-start font-medium">{t("col.source")}</th>
          </tr>
        </thead>
        <tbody>
          {shown.map((r) => (
            <tr key={`${r.symbol}:${r.trade_date}`} className="border-b border-border-hairline last:border-0">
              {showDate && <td className="px-3 py-2 tabular-nums text-text-secondary">{r.jalali}</td>}
              <td className="px-3 py-2 text-start">
                <span className="font-medium text-text-primary">{t(`contract.${r.contract_type}` as TranslationKey)}</span>{" "}
                <span className="tabular-nums text-text-muted">{r.delivery_start_jalali ?? r.symbol}</span>
              </td>
              <td className="px-3 py-2 text-start text-xs tabular-nums text-text-secondary">
                {r.delivery_start_jalali && r.delivery_end_jalali ? `${r.delivery_start_jalali} – ${r.delivery_end_jalali}` : "—"}
              </td>
              <td className="px-3 py-2 text-end font-semibold tabular-nums text-text-primary">{price(r.price)}</td>
              <td className="px-3 py-2 text-end text-xs tabular-nums text-text-secondary">
                {r.min_price !== null && r.max_price !== null ? `${price(r.min_price)} – ${price(r.max_price)}` : "—"}
              </td>
              <td className="px-3 py-2 text-end tabular-nums text-text-secondary">{formatInt(r.volume)}</td>
              <td className="px-3 py-2 text-end tabular-nums text-text-secondary">{formatInt(r.trades)}</td>
              <td className="px-3 py-2 text-end tabular-nums text-text-secondary">{formatCompact(r.value)}</td>
              <td className="px-3 py-2 text-start">
                <SourceBadge source={r.source} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {maxRows && rows.length > maxRows && (
        <p className="border-t border-border-hairline px-3 py-1.5 text-[11px] text-text-muted">
          {t("table.showingOf", { shown: maxRows, total: rows.length })}
        </p>
      )}
    </div>
  );
}
