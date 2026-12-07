/**
 * The resource monitor: how much of the computer this app is using, sampled
 * in the main process only while the window is visible and someone watches.
 * Nothing here is stored or sent anywhere; it lives in memory for a minute.
 */

/**
 * How closely the window is watching:
 * - `off`: not at all, so nothing is sampled
 * - `summary`: the readout in the side bar, refreshed every two seconds
 * - `detail`: the open panel, refreshed every second
 */
export const MONITOR_LEVELS = ['off', 'summary', 'detail'] as const;
export type MonitorLevel = (typeof MONITOR_LEVELS)[number];

/** What a row of the breakdown stands for. */
export type MonitorPartKind = 'window' | 'core' | 'graphics' | 'services' | 'worker' | 'helper';

export interface MonitorPart {
  /** Stable from one reading to the next, for React keys. */
  id: string;
  kind: MonitorPartKind;
  /** Plain words: "This window", "Working on Video", "ffmpeg for Video Join". */
  label: string;
  /** How many processes this row adds up (two idle workers are one row). */
  count: number;
  /**
   * Share of the whole computer's processor (every core together), 0–100.
   * null when none of its processes has been seen twice yet.
   */
  cpuPercent: number | null;
  memoryBytes: number;
}

/** One reading of the totals, for the last-minute charts. */
export interface MonitorPoint {
  /** Milliseconds since the epoch. */
  at: number;
  cpuPercent: number | null;
  memoryBytes: number;
}

/**
 * What the memory figures count, which differs by system:
 * - `private`: memory that belongs to these processes alone (Windows' private
 *   bytes; on Linux, their own pages in memory plus swap). Shared libraries
 *   are not counted once per process.
 * - `resident`: everything the processes have in physical memory, shared
 *   pages included (macOS), so the total runs a little high.
 */
export type MonitorMemoryKind = 'private' | 'resident';

export interface MonitorSnapshot {
  at: number;
  /** Share of the whole computer's processor, 0–100; null on the first reading. */
  cpuPercent: number | null;
  memoryBytes: number;
  /** Sorted by processor use, then memory. */
  parts: MonitorPart[];
  /** The totals over about the last minute, oldest first, this reading last. */
  history: MonitorPoint[];
  /** Logical processors the percentages are shares of. */
  cores: number;
  memoryKind: MonitorMemoryKind;
}
