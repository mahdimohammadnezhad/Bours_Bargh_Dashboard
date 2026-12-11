"use client";

import { useMemo, useRef, useState } from "react";
import { niceTicks } from "./ticks";

export interface TimePoint {
  day: string; // ISO date
  jalali: string; // "1405/08/20"
  value: number;
  /** Live figure not yet confirmed by the final source - drawn hollow. */
  provisional?: boolean;
}

export interface TimeSeries {
  key: string;
  label: string;
  color: string;
  points: TimePoint[];
}

const WIDTH = 800;
const PAD_LEFT = 60;
const PAD_RIGHT = 16;
const PAD_TOP = 12;
const PAD_BOTTOM = 26;
const MIN_TICK_GAP = 56;
const DOTS_UP_TO = 120;

/**
 * Several daily series on one shared trading-day axis (the union of their
 * days, evenly spaced - no gaps for weekends). A series that did not trade
 * on a day simply has no point there. X labels mark the first trading day
 * of each Jalali month.
 */
export function TimeLineChart({
  series,
  height = 260,
  formatValue,
  formatAxis = formatValue,
  monthTick,
  ariaLabel,
  provisionalLabel,
}: {
  series: TimeSeries[];
  height?: number;
  formatValue: (v: number) => string;
  formatAxis?: (v: number) => string;
  /** Label for a month's first day, from its Jalali date. */
  monthTick: (jalali: string) => string;
  ariaLabel: string;
  provisionalLabel?: string;
}) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [hover, setHover] = useState<number | null>(null);

  const geometry = useMemo(() => {
    const byDay = new Map<string, string>();
    for (const s of series) for (const p of s.points) byDay.set(p.day, p.jalali);
    const days = [...byDay.keys()].sort();
    const index = new Map(days.map((d, i) => [d, i]));
    const values = series.flatMap((s) => s.points.map((p) => p.value));
    const ticks = values.length ? niceTicks(Math.min(...values), Math.max(...values)) : [0, 1];
    const minV = ticks[0];
    const maxV = ticks[ticks.length - 1];
    const n = days.length;
    const x = (i: number) => PAD_LEFT + (n <= 1 ? (WIDTH - PAD_LEFT - PAD_RIGHT) / 2 : (i / (n - 1)) * (WIDTH - PAD_LEFT - PAD_RIGHT));
    const y = (v: number) => height - PAD_BOTTOM - ((v - minV) / (maxV - minV || 1)) * (height - PAD_TOP - PAD_BOTTOM);
    const monthStarts: { i: number; jalali: string }[] = [];
    let previous = "";
    days.forEach((d, i) => {
      const jalali = byDay.get(d) ?? "";
      if (jalali.slice(0, 7) !== previous) {
        if (previous && (!monthStarts.length || x(i) - x(monthStarts[monthStarts.length - 1].i) >= MIN_TICK_GAP)) {
          monthStarts.push({ i, jalali });
        }
        previous = jalali.slice(0, 7);
      }
    });
    return { days, byDay, index, ticks, x, y, monthStarts };
  }, [series, height]);

  const { days, byDay, index, ticks, x, y, monthStarts } = geometry;
  if (days.length === 0) return null;
  const showDots = days.length <= DOTS_UP_TO;
  const anyProvisional = series.some((s) => s.points.some((p) => p.provisional));
  const hoveredDay = hover !== null ? days[hover] : null;

  const onMove: React.PointerEventHandler<SVGSVGElement> = (event) => {
    const svg = svgRef.current;
    if (!svg) return;
    const rect = svg.getBoundingClientRect();
    const relX = ((event.clientX - rect.left) / rect.width) * WIDTH;
    const i = Math.round(((relX - PAD_LEFT) / (WIDTH - PAD_LEFT - PAD_RIGHT)) * (days.length - 1));
    setHover(Math.max(0, Math.min(days.length - 1, i)));
  };

  return (
    <div className="flex flex-col gap-2" dir="ltr">
      <div className="flex flex-wrap items-center gap-4 text-xs text-text-secondary" dir="auto">
        {series.map((s) => (
          <span key={s.key} className="flex items-center gap-1.5">
            <svg width="18" height="8" aria-hidden>
              <line x1="1" x2="17" y1="4" y2="4" stroke={s.color} strokeWidth="2" strokeLinecap="round" />
            </svg>
            {s.label}
          </span>
        ))}
        {anyProvisional && provisionalLabel && (
          <span className="flex items-center gap-1.5">
            <svg width="10" height="10" aria-hidden>
              <circle cx="5" cy="5" r="3.5" fill="var(--surface-1)" stroke="var(--text-secondary)" strokeWidth="1.5" />
            </svg>
            {provisionalLabel}
          </span>
        )}
      </div>
      <div className="relative">
        <svg
          ref={svgRef}
          viewBox={`0 0 ${WIDTH} ${height}`}
          className="w-full touch-none"
          style={{ height }}
          role="img"
          aria-label={ariaLabel}
          onPointerMove={onMove}
          onPointerLeave={() => setHover(null)}
        >
          {ticks.map((v, i) => (
            <g key={i}>
              <line x1={PAD_LEFT} x2={WIDTH - PAD_RIGHT} y1={y(v)} y2={y(v)} stroke="var(--grid-hairline)" strokeWidth={1} />
              <text x={PAD_LEFT - 8} y={y(v)} textAnchor="end" dominantBaseline="middle" className="fill-text-muted text-[10px] tabular-nums">
                {formatAxis(v)}
              </text>
            </g>
          ))}
          {monthStarts.map((m) => (
            <g key={m.i}>
              <line x1={x(m.i)} x2={x(m.i)} y1={PAD_TOP} y2={height - PAD_BOTTOM} stroke="var(--grid-hairline)" strokeWidth={1} strokeDasharray="2 4" />
              <text x={x(m.i)} y={height - 8} textAnchor="middle" className="fill-text-muted text-[10px]">
                {monthTick(m.jalali)}
              </text>
            </g>
          ))}

          {series.map((s) => {
            const pts = s.points.filter((p) => index.has(p.day)).sort((a, b) => (a.day < b.day ? -1 : 1));
            const path = pts.map((p, k) => `${k === 0 ? "M" : "L"}${x(index.get(p.day)!)},${y(p.value)}`).join(" ");
            return (
              <g key={s.key}>
                <path d={path} fill="none" stroke={s.color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
                {pts.map((p) =>
                  showDots || p.provisional ? (
                    <circle
                      key={p.day}
                      cx={x(index.get(p.day)!)}
                      cy={y(p.value)}
                      r={p.provisional ? 3.5 : 2.2}
                      fill={p.provisional ? "var(--surface-1)" : s.color}
                      stroke={s.color}
                      strokeWidth={p.provisional ? 1.5 : 0}
                    />
                  ) : null,
                )}
              </g>
            );
          })}

          {hover !== null && (
            <line x1={x(hover)} x2={x(hover)} y1={PAD_TOP} y2={height - PAD_BOTTOM} stroke="var(--baseline)" strokeWidth={1} pointerEvents="none" />
          )}
        </svg>

        {hoveredDay && hover !== null && (
          <div
            className="pointer-events-none absolute top-1 min-w-[150px] rounded-md border border-border-hairline bg-surface-2 px-2.5 py-1.5 text-xs shadow-sm"
            style={{ left: `min(${(x(hover) / WIDTH) * 100}%, calc(100% - 190px))` }}
            dir="auto"
          >
            <div className="mb-1 tabular-nums text-text-muted">{byDay.get(hoveredDay)}</div>
            {series.map((s) => {
              const p = s.points.find((q) => q.day === hoveredDay);
              return (
                <div key={s.key} className="flex items-center gap-1.5">
                  <span className="inline-block h-2 w-2 rounded-full" style={{ background: s.color }} aria-hidden />
                  <span className="text-text-secondary">{s.label}:</span>
                  <span className="font-semibold tabular-nums text-text-primary">{p ? formatValue(p.value) : "—"}</span>
                  {p?.provisional && provisionalLabel && <span className="text-[10px] text-text-muted">({provisionalLabel})</span>}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
