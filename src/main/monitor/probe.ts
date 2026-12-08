import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import type { MonitorMemoryKind } from '@shared/monitor';
import {
  linuxCounters,
  parsePsOutput,
  windowsCounters,
  type ProcessCounters,
  type WindowsProcessInfo,
} from './parsers';

/**
 * Reads CPU time and memory of processes Electron does not report on: the
 * command-line programs (ffmpeg, 7-Zip, qpdf) the workers start. Only ever
 * given process ids the main process tracks itself.
 */
export interface ProcessProbe {
  /** What the memory figures count on this system. */
  readonly memoryKind: MonitorMemoryKind;
  /**
   * Also reads Electron's own processes, for their memory: on Linux Electron
   * reports only resident memory, shared libraries counted in every process.
   */
  readonly readsAppProcesses: boolean;
  /** Counters of the processes still running. Gone ones are simply missing. */
  read(pids: readonly number[]): Promise<Map<number, ProcessCounters>>;
}

/** Linux: two small files under /proc per process, no program started. */
export function linuxProbe(
  read: (path: string) => Promise<string> = (path) => readFile(path, 'utf8'),
): ProcessProbe {
  return {
    memoryKind: 'private',
    readsAppProcesses: true,
    async read(pids) {
      const found = new Map<number, ProcessCounters>();
      await Promise.all(
        pids.map(async (pid) => {
          try {
            const [stat, status] = await Promise.all([
              read(`/proc/${pid}/stat`),
              read(`/proc/${pid}/status`),
            ]);
            const counters = linuxCounters(pid, stat, status);
            if (counters) found.set(pid, counters);
          } catch {
            // Gone between being listed and being read.
          }
        }),
      );
      return found;
    },
  };
}

type Run = (file: string, args: readonly string[]) => Promise<string>;

const runQuietly: Run = (file, args) =>
  new Promise((resolve) => {
    execFile(
      file,
      [...args],
      { windowsHide: true, timeout: 5_000, maxBuffer: 1 << 20 },
      // ps exits with 1 when one of the processes has gone; what it printed still counts.
      (_error, stdout) => resolve(String(stdout ?? '')),
    );
  });

/**
 * macOS: one `ps` for all of them per reading, started without a shell, and
 * only while helper programs are running and the monitor is watched.
 */
export function macProbe(run: Run = runQuietly): ProcessProbe {
  return {
    memoryKind: 'resident',
    readsAppProcesses: false,
    async read(pids) {
      if (pids.length === 0) return new Map();
      // One -o per column: macOS's ps takes everything after the first `=` as
      // that column's header, so `-o pid=,rss=,time=` would print the pid alone.
      return parsePsOutput(
        await run('/bin/ps', ['-o', 'pid=', '-o', 'rss=', '-o', 'time=', '-p', pids.join(',')]),
      );
    },
  };
}

type WindowsReader = (pid: number) => WindowsProcessInfo | null;

/** Querying a process's times and memory needs nothing more. */
const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;

let windowsReader: Promise<WindowsReader | null> | undefined;

/**
 * kernel32 through koffi, a foreign-function library with prebuilt binaries
 * (nothing is compiled on install). Loaded the first time a helper program is
 * measured, and then kept: a reading costs a few microseconds.
 */
function loadWindowsReader(): Promise<WindowsReader | null> {
  windowsReader ??= (async () => {
    try {
      const koffi = await import('koffi');
      const kernel32 = koffi.load('kernel32.dll');
      // PROCESS_MEMORY_COUNTERS_EX. Anonymous: a named type is registered for
      // the whole process, and could clash with another copy of this code.
      const memoryCounters = koffi.struct({
        cb: 'uint32_t',
        PageFaultCount: 'uint32_t',
        PeakWorkingSetSize: 'size_t',
        WorkingSetSize: 'size_t',
        QuotaPeakPagedPoolUsage: 'size_t',
        QuotaPagedPoolUsage: 'size_t',
        QuotaPeakNonPagedPoolUsage: 'size_t',
        QuotaNonPagedPoolUsage: 'size_t',
        PagefileUsage: 'size_t',
        PeakPagefileUsage: 'size_t',
        PrivateUsage: 'size_t',
      });
      const size = koffi.sizeof(memoryCounters);
      // BOOL is a 4-byte int, DWORD a uint32, and a FILETIME fits a uint64.
      const fileTime = koffi.out(koffi.pointer('uint64_t'));
      const openProcess = kernel32.func('__stdcall', 'OpenProcess', 'void *', [
        'uint32_t',
        'int',
        'uint32_t',
      ]);
      const closeHandle = kernel32.func('__stdcall', 'CloseHandle', 'int', ['void *']);
      const getProcessTimes = kernel32.func('__stdcall', 'GetProcessTimes', 'int', [
        'void *',
        fileTime,
        fileTime,
        fileTime,
        fileTime,
      ]);
      const getMemoryInfo = kernel32.func('__stdcall', 'K32GetProcessMemoryInfo', 'int', [
        'void *',
        koffi.out(koffi.pointer(memoryCounters)),
        'uint32_t',
      ]);
      return (pid: number): WindowsProcessInfo | null => {
        const handle: unknown = openProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if (!handle) return null;
        try {
          const creation: Array<number | bigint> = [0];
          const exit: Array<number | bigint> = [0];
          const kernel: Array<number | bigint> = [0];
          const user: Array<number | bigint> = [0];
          if (!getProcessTimes(handle, creation, exit, kernel, user)) return null;
          // Ended, though something still holds it open.
          if (Number(exit[0]) !== 0) return null;
          const memory: { PrivateUsage?: number | bigint } = {};
          if (!getMemoryInfo(handle, memory, size)) return null;
          return {
            creationTime: creation[0]!,
            kernelTime: kernel[0]!,
            userTime: user[0]!,
            privateUsage: memory.PrivateUsage ?? 0,
          };
        } finally {
          closeHandle(handle);
        }
      };
    } catch {
      // Without it, helper programs go unmeasured; everything else still works.
      return null;
    }
  })();
  return windowsReader;
}

/** Windows: GetProcessTimes and K32GetProcessMemoryInfo, called in-process. */
export function windowsProbe(
  load: () => Promise<WindowsReader | null> = loadWindowsReader,
): ProcessProbe {
  return {
    memoryKind: 'private',
    readsAppProcesses: false,
    async read(pids) {
      const found = new Map<number, ProcessCounters>();
      if (pids.length === 0) return found;
      const reader = await load();
      if (!reader) return found;
      for (const pid of pids) {
        const info = reader(pid);
        if (info) found.set(pid, windowsCounters(pid, info));
      }
      return found;
    },
  };
}

export function probeFor(platform: NodeJS.Platform): ProcessProbe {
  if (platform === 'win32') return windowsProbe();
  if (platform === 'darwin') return macProbe();
  return linuxProbe();
}
