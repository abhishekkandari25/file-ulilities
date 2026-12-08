// Readers for what each system says about a process: pure functions over the
// text (or numbers) it gives, so that every format can be tested with real
// output from that system.

/** A helper program's counters at one moment. */
export interface ProcessCounters {
  /** pid plus its start time where the system gives one, so a reused pid reads as new. */
  key: string;
  /** CPU time used since it started, all threads together, in seconds. */
  cpuSeconds: number;
  /** See `MonitorMemoryKind`: private memory on Windows and Linux, resident on macOS. */
  memoryBytes: number;
}

/**
 * Linux counts CPU time in "clock ticks" of 1/USER_HZ seconds. USER_HZ is
 * fixed at 100 on every architecture Linux supports, whatever the kernel's own
 * tick rate (`getconf CLK_TCK` says 100).
 */
export const LINUX_TICKS_PER_SECOND = 100;

/**
 * `/proc/<pid>/stat`: utime and stime (fields 14 and 15) and the start time
 * (field 22). The program name (field 2) is in parentheses and may itself hold
 * spaces and parentheses, so fields are counted from the last ")".
 */
export function parseProcStat(text: string): { cpuTicks: number; startTicks: number } | null {
  const close = text.lastIndexOf(')');
  if (close < 0) return null;
  // Field 3 (state) onwards.
  const fields = text
    .slice(close + 1)
    .trim()
    .split(/\s+/);
  const field = (n: number): number => Number(fields[n - 3]);
  const utime = field(14);
  const stime = field(15);
  const start = field(22);
  if (![utime, stime, start].every(Number.isFinite)) return null;
  return { cpuTicks: utime + stime, startTicks: start };
}

/**
 * `/proc/<pid>/status`: the process's own memory, as Chromium counts its
 * "private memory footprint" on Linux: anonymous pages in memory (RssAnon)
 * plus what is swapped out (VmSwap). Pages of shared libraries and files
 * (RssFile, RssShmem) are left out. Falls back to VmRSS on kernels older than
 * 4.5, which have no RssAnon. null when there is no memory to speak of (a
 * kernel thread) or the text is not a status file.
 */
export function parseProcStatus(text: string): number | null {
  const kib = (name: string): number | null => {
    const match = new RegExp(`^${name}:\\s*(\\d+)\\s*kB`, 'm').exec(text);
    return match ? Number(match[1]) * 1024 : null;
  };
  const anon = kib('RssAnon');
  if (anon !== null) return anon + (kib('VmSwap') ?? 0);
  return kib('VmRSS');
}

/** Both Linux files of one process, together. */
export function linuxCounters(pid: number, stat: string, status: string): ProcessCounters | null {
  const times = parseProcStat(stat);
  const memory = parseProcStatus(status);
  if (!times || memory === null) return null;
  return {
    key: `${pid}:${times.startTicks}`,
    cpuSeconds: times.cpuTicks / LINUX_TICKS_PER_SECOND,
    memoryBytes: memory,
  };
}

/**
 * A `ps` CPU time. macOS writes minutes, seconds and hundredths ("12:34.56",
 * the minutes running past 59); Linux writes "[DD-]HH:MM:SS". null for
 * anything else.
 */
export function parseCpuTime(text: string): number | null {
  const match = /^(?:(\d+)-)?(\d+(?::\d+){0,2})(?:\.(\d+))?$/.exec(text.trim());
  if (!match) return null;
  const days = Number(match[1] ?? 0);
  const parts = match[2]!.split(':').map(Number);
  let seconds = 0;
  for (const part of parts) seconds = seconds * 60 + part;
  const fraction = match[3] ? Number(`0.${match[3]}`) : 0;
  return days * 86_400 + seconds + fraction;
}

/**
 * Output of `ps -o pid= -o rss= -o time= -p <pids>`: one line per process still
 * running, resident memory in KiB. Processes that have gone are simply not
 * listed (and ps may then exit with 1).
 */
export function parsePsOutput(text: string): Map<number, ProcessCounters> {
  const found = new Map<number, ProcessCounters>();
  for (const line of text.split(/\r?\n/)) {
    const columns = line.trim().split(/\s+/);
    if (columns.length !== 3) continue;
    const pid = Number(columns[0]);
    const rss = Number(columns[1]);
    const cpu = parseCpuTime(columns[2]!);
    if (!Number.isInteger(pid) || pid <= 0 || !Number.isFinite(rss) || cpu === null) continue;
    found.set(pid, { key: String(pid), cpuSeconds: cpu, memoryBytes: rss * 1024 });
  }
  return found;
}

/** What Windows reports for a process (GetProcessTimes, GetProcessMemoryInfo). */
export interface WindowsProcessInfo {
  /** Start time, a FILETIME: 100-nanosecond steps since 1601. */
  creationTime: bigint | number;
  /** Time in kernel and user mode, in 100-nanosecond steps. */
  kernelTime: bigint | number;
  userTime: bigint | number;
  /**
   * PROCESS_MEMORY_COUNTERS_EX.PrivateUsage: memory committed for this
   * process alone, what Task Manager's "Commit size" column shows and what
   * Electron reports as `privateBytes`.
   */
  privateUsage: bigint | number;
}

const FILETIME_STEPS_PER_SECOND = 10_000_000;

export function windowsCounters(pid: number, info: WindowsProcessInfo): ProcessCounters {
  return {
    key: `${pid}:${String(info.creationTime)}`,
    cpuSeconds: (Number(info.kernelTime) + Number(info.userTime)) / FILETIME_STEPS_PER_SECOND,
    memoryBytes: Number(info.privateUsage),
  };
}
