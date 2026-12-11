"""Unusual days in a daily price series: price jumps and volume spikes.

Each trading day is compared with its own recent past (the BASELINE_DAYS
trading days before it), never with the future, so a day is judged by what
was "normal" at the time. Robust statistics (median and MAD) keep one
earlier spike from hiding the next one:

- price_jump: the day's log change vs the previous trading day, against the
  typical daily changes before it (|robust z| >= THRESHOLD).
- volume_spike: the day's log traded energy against the typical volume
  before it (robust z >= THRESHOLD; thin days are normal in a young market
  and are not flagged).

Levels are deliberately not tested: in a trending market every recent day
sits outside the older range, which says nothing unusual happened that day.
"""

from __future__ import annotations

import math
import statistics
from dataclasses import dataclass
from datetime import date

BASELINE_DAYS = 40
MIN_BASELINE_DAYS = 20
THRESHOLD = 3.5
_MAD_TO_SIGMA = 1.4826  # MAD of a normal distribution x this = its standard deviation


@dataclass(frozen=True)
class DailyAnomaly:
    day: date
    kind: str  # price_jump | volume_spike
    severity: str  # low | medium | high
    score: float  # robust z
    value: float  # change in % (price_jump) or traded kWh (volume_spike)
    typical_low: float
    typical_high: float


def _severity(score: float) -> str:
    ratio = abs(score) / THRESHOLD
    return "high" if ratio >= 2.0 else "medium" if ratio >= 1.3 else "low"


def _robust_z(value: float, baseline: list[float]) -> tuple[float, float, float] | None:
    """(z, median, sigma) of value against baseline; None when the baseline
    has no spread at all (then nothing can be called unusual)."""
    med = statistics.median(baseline)
    mad = statistics.median(abs(b - med) for b in baseline)
    sigma = mad * _MAD_TO_SIGMA
    if sigma <= 0:
        sigma = statistics.fmean(abs(b - med) for b in baseline) * 1.2533  # mean abs dev -> sigma
    if sigma <= 0:
        return None
    return (value - med) / sigma, med, sigma


def detect(days: list[tuple[date, float, float]], since: date | None = None) -> list[DailyAnomaly]:
    """days: (day, price, energy_kwh) in date order. Returns anomalies on or
    after `since`, newest first."""
    out: list[DailyAnomaly] = []
    returns = [None] + [math.log(b[1] / a[1]) for a, b in zip(days, days[1:])]
    volumes = [math.log(e) if e > 0 else None for _, _, e in days]
    for i, (day, _, energy) in enumerate(days):
        if since is not None and day < since:
            continue
        lo = max(0, i - BASELINE_DAYS)
        r = returns[i]
        r_base = [x for x in returns[lo:i] if x is not None]
        if r is not None and len(r_base) >= MIN_BASELINE_DAYS and (z := _robust_z(r, r_base)):
            score, med, sigma = z
            if abs(score) >= THRESHOLD:
                out.append(
                    DailyAnomaly(
                        day=day,
                        kind="price_jump",
                        severity=_severity(score),
                        score=score,
                        value=(math.exp(r) - 1) * 100,
                        typical_low=(math.exp(med - THRESHOLD * sigma) - 1) * 100,
                        typical_high=(math.exp(med + THRESHOLD * sigma) - 1) * 100,
                    )
                )
        v = volumes[i]
        v_base = [x for x in volumes[lo:i] if x is not None]
        if v is not None and len(v_base) >= MIN_BASELINE_DAYS and (z := _robust_z(v, v_base)):
            score, med, sigma = z
            if score >= THRESHOLD:
                out.append(
                    DailyAnomaly(
                        day=day,
                        kind="volume_spike",
                        severity=_severity(score),
                        score=score,
                        value=energy,
                        typical_low=math.exp(med - THRESHOLD * sigma),
                        typical_high=math.exp(med + THRESHOLD * sigma),
                    )
                )
    out.sort(key=lambda a: (a.day, a.kind), reverse=True)
    return out
