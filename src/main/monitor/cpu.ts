/**
 * Processor use from cumulative CPU time, the way Task Manager shows it: the
 * share of the whole computer, every core together, between two readings. A
 * process busy on one core of an eight-core machine shows 12.5%, so all of
 * them together can never pass 100%.
 */

export interface CpuBaseline {
  /** CPU time the process had used, in seconds (all its threads together). */
  cpuSeconds: number;
  /** When that was read, on a monotonic clock, in milliseconds. */
  atMs: number;
}

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

/**
 * Share of the computer a process used since `previous`. null when there is
 * nothing to compare with: the process's first reading, a clock that did not
 * move, or a counter that went backwards (its id was reused by a new process).
 */
export function cpuShare(
  previous: CpuBaseline | undefined,
  cpuSeconds: number,
  atMs: number,
  cores: number,
): number | null {
  if (!previous || cores < 1) return null;
  const wallSeconds = (atMs - previous.atMs) / 1000;
  const used = cpuSeconds - previous.cpuSeconds;
  if (!(wallSeconds > 0) || used < 0) return null;
  // Timers are coarse (Windows counts CPU time in 15.6 ms steps), so a
  // reading can come out a hair over its real share.
  return clamp((100 * used) / (wallSeconds * cores), 0, 100);
}

/** One process's CPU reading: cumulative time when the system gives it, else a ready share. */
export interface CpuReading {
  /** pid plus whatever tells a reused pid apart (its start time). */
  key: string;
  cpuSeconds: number | null;
  /** Already a share of the whole computer, used when `cpuSeconds` is unknown. */
  cpuPercent?: number;
}

/**
 * Remembers each process's last reading so that the next one can be turned
 * into a share. Processes that are gone are forgotten at the next update.
 */
export class CpuTracker {
  private baselines = new Map<string, CpuBaseline>();

  update(readings: readonly CpuReading[], atMs: number, cores: number): Map<string, number | null> {
    const shares = new Map<string, number | null>();
    const next = new Map<string, CpuBaseline>();
    for (const reading of readings) {
      if (reading.cpuSeconds === null) {
        const direct = reading.cpuPercent;
        shares.set(
          reading.key,
          direct === undefined || !Number.isFinite(direct) ? null : clamp(direct, 0, 100),
        );
        continue;
      }
      shares.set(
        reading.key,
        cpuShare(this.baselines.get(reading.key), reading.cpuSeconds, atMs, cores),
      );
      next.set(reading.key, { cpuSeconds: reading.cpuSeconds, atMs });
    }
    this.baselines = next;
    return shares;
  }

  /** Forgets every reading, so the next one starts afresh. */
  reset(): void {
    this.baselines.clear();
  }
}

/** The whole app's share: the known parts added up. null when none is known yet. */
export function totalCpu(shares: Iterable<number | null>): number | null {
  let sum = 0;
  let known = false;
  for (const share of shares) {
    if (share === null) continue;
    sum += share;
    known = true;
  }
  return known ? clamp(sum, 0, 100) : null;
}
