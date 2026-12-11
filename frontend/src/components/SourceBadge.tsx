"use client";

import { useI18n } from "@/lib/i18n";
import type { DataSourceKind } from "@/lib/types";

/** Where a day's figures come from: IEE's final report, or TSETMC live (awaiting IEE). */
export function SourceBadge({ source }: { source: DataSourceKind }) {
  const { t } = useI18n();
  const live = source === "tsetmc";
  return (
    <span
      className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] ${
        live ? "border-[var(--status-warning)]/50 text-[var(--status-warning)]" : "border-border-hairline text-text-muted"
      }`}
      title={t(live ? "source.tsetmc.hint" : "source.iee.hint")}
    >
      {live ? "●" : "✓"} {t(live ? "source.tsetmc" : "source.iee")}
    </span>
  );
}
