import type { MonitorMemoryKind, MonitorPart } from '@shared/monitor';

// The resource readout's wording and chart geometry. Pure, so it can be tested
// without a window.

/** "—" until known, "0.4%" under 10%, "12%" above. */
export function formatShare(percent: number | null): string {
  if (percent === null || !Number.isFinite(percent)) return '—';
  if (percent < 0.05) return '0%';
  if (percent < 9.95) return `${percent.toFixed(1)}%`;
  return `${Math.round(Math.min(100, percent))}%`;
}

/** A row's name, with how many processes it adds up when more than one. */
export function partLabel(part: Pick<MonitorPart, 'label' | 'count'>): string {
  return part.count > 1 ? `${part.label} (${part.count})` : part.label;
}

export const MEMORY_MEANING: Record<MonitorMemoryKind, string> = {
  private:
    'Memory set aside for the app alone, in RAM or not. Libraries shared with the rest of the system are not counted. It can read higher than Task Manager’s Memory column, which counts only what is in RAM right now.',
  resident:
    'Memory the app has in use, counting libraries it shares with the rest of the system, so a little high.',
};

/** "now", "12 s ago". */
export function ago(ms: number): string {
  const seconds = Math.round(ms / 1000);
  return seconds < 1 ? 'now' : `${seconds} s ago`;
}

/** The top of a processor chart: a round share just above the peak, so small use stays visible. */
export function shareCeiling(peak: number): number {
  for (const step of [5, 10, 25, 50]) if (peak <= step) return step;
  return 100;
}

export interface ChartPoint {
  at: number;
  value: number | null;
}

export interface Plotted {
  /** SVG path of the line; a gap in the readings breaks it. */
  line: string;
  /** The same, closed down to the baseline, for the soft fill under it. */
  area: string;
  /** Where each known reading sits, for hovering. */
  dots: Array<{ x: number; y: number; at: number; value: number }>;
}

/**
 * Lays readings out on a `width` × `height` chart: time runs from `spanMs`
 * before `now` (left) to `now` (right), values from 0 (bottom) to `top`.
 * `inset` keeps a 2px line inside the box at the extremes.
 */
export function plot(
  points: readonly ChartPoint[],
  options: {
    width: number;
    height: number;
    now: number;
    spanMs: number;
    top: number;
    inset?: number;
  },
): Plotted {
  const { width, height, now, spanMs, top } = options;
  const inset = options.inset ?? 1;
  const scaleTop = top > 0 ? top : 1;
  const x = (at: number): number => Math.max(0, Math.min(width, width * (1 - (now - at) / spanMs)));
  const y = (value: number): number =>
    inset + (height - 2 * inset) * (1 - Math.max(0, Math.min(1, value / scaleTop)));
  const round = (n: number): number => Math.round(n * 10) / 10;

  const runs: Array<Array<{ x: number; y: number; at: number; value: number }>> = [];
  let run: Array<{ x: number; y: number; at: number; value: number }> = [];
  for (const point of points) {
    if (point.value === null || now - point.at > spanMs) {
      if (run.length) runs.push(run);
      run = [];
      continue;
    }
    run.push({ x: round(x(point.at)), y: round(y(point.value)), at: point.at, value: point.value });
  }
  if (run.length) runs.push(run);

  const base = round(height - inset);
  const line = runs
    .map((part) => part.map((dot, index) => `${index ? 'L' : 'M'}${dot.x} ${dot.y}`).join(' '))
    .join(' ');
  const area = runs
    .filter((part) => part.length > 1)
    .map(
      (part) =>
        `M${part[0]!.x} ${base} ` +
        part.map((dot) => `L${dot.x} ${dot.y}`).join(' ') +
        ` L${part[part.length - 1]!.x} ${base} Z`,
    )
    .join(' ');
  return { line, area, dots: runs.flat() };
}

/** The reading nearest to `x` (chart units), for the hover readout. */
export function nearest<T extends { x: number }>(dots: readonly T[], x: number): T | null {
  let best: T | null = null;
  for (const dot of dots) {
    if (!best || Math.abs(dot.x - x) < Math.abs(best.x - x)) best = dot;
  }
  return best;
}
