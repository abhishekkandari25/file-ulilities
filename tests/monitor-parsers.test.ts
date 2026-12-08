import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  linuxCounters,
  parseCpuTime,
  parseProcStat,
  parseProcStatus,
  parsePsOutput,
  windowsCounters,
} from '../src/main/monitor/parsers';
import { linuxProbe, macProbe, windowsProbe } from '../src/main/monitor/probe';

// Captured on Ubuntu 22.04 (WSL 2): a Python process holding 30 MB after 3.5 s
// of busy work (pid 19), a copy of `sleep` named "ff (x) y" (pid 33) and a busy
// bash subshell (pid 34).
const fixture = (name: string): string =>
  readFileSync(join(__dirname, 'fixtures', 'monitor', name), 'utf8');

describe('/proc/<pid>/stat', () => {
  it('reads CPU ticks and the start time', () => {
    expect(parseProcStat(fixture('linux-proc-stat-python.txt'))).toEqual({
      cpuTicks: 350 + 6,
      startTicks: 2515,
    });
  });

  it('counts fields from the last parenthesis, whatever the program is called', () => {
    expect(parseProcStat(fixture('linux-proc-stat-parens.txt'))).toEqual({
      cpuTicks: 0,
      startTicks: 2694,
    });
  });

  it('rejects anything else', () => {
    expect(parseProcStat('')).toBeNull();
    expect(parseProcStat('12 (x) S 1 2')).toBeNull();
  });
});

describe('/proc/<pid>/status', () => {
  it("counts the process's own pages, not shared libraries", () => {
    // RssAnon 33280 kB of VmRSS 38400 kB; VmSwap 0.
    expect(parseProcStatus(fixture('linux-proc-status-python.txt'))).toBe(33_280 * 1024);
    // All of its 1792 kB is RssFile: libraries and the program itself.
    expect(parseProcStatus(fixture('linux-proc-status-file-only.txt'))).toBe(0);
  });

  it('adds what is swapped out', () => {
    expect(parseProcStatus('VmRSS:\t 900 kB\nRssAnon:\t 500 kB\nVmSwap:\t 250 kB\n')).toBe(
      750 * 1024,
    );
  });

  it('falls back to VmRSS on kernels without RssAnon', () => {
    expect(parseProcStatus('Name:\tx\nVmRSS:\t    1816 kB\nVmSwap:\t 0 kB\n')).toBe(1816 * 1024);
  });

  it('has nothing for a kernel thread or another file', () => {
    expect(parseProcStatus('Name:\tkthreadd\nState:\tS (sleeping)\n')).toBeNull();
    expect(parseProcStatus('')).toBeNull();
  });

  it('puts both files together, keyed by pid and start time', () => {
    expect(
      linuxCounters(
        19,
        fixture('linux-proc-stat-python.txt'),
        fixture('linux-proc-status-python.txt'),
      ),
    ).toEqual({ key: '19:2515', cpuSeconds: 3.56, memoryBytes: 33_280 * 1024 });
    expect(linuxCounters(19, 'garbage', fixture('linux-proc-status-python.txt'))).toBeNull();
  });

  it('is what the Linux probe reads, ignoring processes that have gone', async () => {
    const files: Record<string, string> = {
      '/proc/19/stat': fixture('linux-proc-stat-python.txt'),
      '/proc/19/status': fixture('linux-proc-status-python.txt'),
    };
    const probe = linuxProbe(async (path) => {
      const text = files[path];
      if (text === undefined) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      return text;
    });
    const found = await probe.read([19, 4242]);
    expect([...found.keys()]).toEqual([19]);
    expect(found.get(19)?.cpuSeconds).toBeCloseTo(3.56);
  });
});

describe('ps', () => {
  it('reads CPU times in both formats', () => {
    // Linux procps: [DD-]HH:MM:SS.
    expect(parseCpuTime('00:00:03')).toBe(3);
    expect(parseCpuTime('01:02:03')).toBe(3723);
    expect(parseCpuTime('2-00:00:01')).toBe(172_801);
    // macOS: minutes (past 59 too), seconds and hundredths.
    expect(parseCpuTime('0:00.03')).toBeCloseTo(0.03);
    expect(parseCpuTime('12:34.56')).toBeCloseTo(754.56);
    expect(parseCpuTime('125:00.50')).toBeCloseTo(7500.5);
    expect(parseCpuTime('')).toBeNull();
    expect(parseCpuTime('-')).toBeNull();
    expect(parseCpuTime('1:2:3:4')).toBeNull();
  });

  it('reads Linux output, one line per process still running', () => {
    const found = parsePsOutput(fixture('linux-ps.txt'));
    expect([...found.keys()]).toEqual([33, 34, 19]);
    expect(found.get(19)).toEqual({ key: '19', cpuSeconds: 3, memoryBytes: 38_400 * 1024 });
    expect(found.get(34)?.cpuSeconds).toBe(2);
  });

  it('reads macOS output', () => {
    // Laid out as macOS's ps(1) prints `-o pid= -o rss= -o time=`: right-aligned
    // columns, time as minutes:seconds.hundredths. Not captured on a Mac.
    const found = parsePsOutput('  612  48216   0:01.27\n71004 1203456 104:05.90\n');
    expect(found.get(612)).toEqual({ key: '612', cpuSeconds: 1.27, memoryBytes: 48_216 * 1024 });
    expect(found.get(71004)?.cpuSeconds).toBeCloseTo(6245.9);
  });

  it('skips lines it cannot read', () => {
    const found = parsePsOutput(
      'your 131072x1 screen size is bogus. expect trouble\n\n  0 10 0:01.00\n 5 x 0:01.00\n 6 10\n 7 10 0:02.00\r\n',
    );
    expect([...found.keys()]).toEqual([7]);
  });

  it('is what the macOS probe runs, once for every process, without a shell', async () => {
    const calls: Array<[string, readonly string[]]> = [];
    const probe = macProbe(async (file, args) => {
      calls.push([file, args]);
      return '  612  48216   0:01.27\n';
    });
    expect(await probe.read([])).toEqual(new Map());
    expect(calls).toEqual([]);
    const found = await probe.read([612, 613]);
    expect(calls).toEqual([
      ['/bin/ps', ['-o', 'pid=', '-o', 'rss=', '-o', 'time=', '-p', '612,613']],
    ]);
    expect([...found.keys()]).toEqual([612]);
  });
});

describe('Windows', () => {
  // GetProcessTimes and K32GetProcessMemoryInfo for a node.exe that had spent
  // 1.5 s busy holding 40 MB, read through the same kernel32 calls.
  const captured = {
    creationTime: 134411076390027468n,
    kernelTime: 937_500n,
    userTime: 12_812_500n,
    privateUsage: 64_045_056n,
  };

  it('turns 100-nanosecond steps into seconds and keys a process by its start', () => {
    expect(windowsCounters(4321, captured)).toEqual({
      key: '4321:134411076390027468',
      cpuSeconds: 1.375,
      memoryBytes: 64_045_056,
    });
  });

  it('takes plain numbers as well', () => {
    expect(
      windowsCounters(8, { creationTime: 5, kernelTime: 5_000_000, userTime: 0, privateUsage: 10 }),
    ).toEqual({ key: '8:5', cpuSeconds: 0.5, memoryBytes: 10 });
  });

  it('is what the Windows probe returns, without the processes that have gone', async () => {
    const probe = windowsProbe(async () => (pid) => (pid === 1 ? captured : null));
    const found = await probe.read([1, 2]);
    expect([...found.keys()]).toEqual([1]);
    expect(found.get(1)?.cpuSeconds).toBe(1.375);
  });

  it('measures nothing when kernel32 cannot be reached', async () => {
    const probe = windowsProbe(async () => null);
    expect((await probe.read([1])).size).toBe(0);
  });
});
