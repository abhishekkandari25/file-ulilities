const UNITS = ['B', 'KB', 'MB', 'GB', 'TB'] as const;

/** 1536 → "1.5 KB". Binary units, as file managers on Windows show them. */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const digits = unit === 0 || value >= 100 ? 0 : value >= 10 ? 1 : 2;
  return `${value.toFixed(digits)} ${UNITS[unit]}`;
}

/** Size change from `before` to `after` as a signed percentage, e.g. "−42%" or "+3%". */
export function formatReduction(before: number, after: number): string {
  if (before <= 0) return '—';
  const change = Math.round(((after - before) / before) * 100);
  if (change === 0) return '0%';
  return change < 0 ? `−${Math.abs(change)}%` : `+${change}%`;
}
