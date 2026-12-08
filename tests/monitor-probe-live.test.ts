import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { describe, expect, it } from 'vitest';
import { probeFor } from '../src/main/monitor/probe';

// The probe of the system this runs on (kernel32 through koffi on Windows,
// /proc on Linux, ps on macOS) against a real process.
describe(`process probe on ${process.platform}`, () => {
  it('reads CPU time and memory of a running program, and nothing once it has ended', async () => {
    // Busy for about a second, then holding 48 MB of its own memory.
    const child = spawn(
      process.execPath,
      [
        '-e',
        'const t = Date.now(); while (Date.now() - t < 1000); globalThis.b = Buffer.alloc(48 * 1024 * 1024, 1); setTimeout(() => {}, 30000);',
      ],
      { stdio: 'ignore' },
    );
    // The pid of a process that has gone. A made-up one will not do: macOS's ps
    // refuses a pid above 99999 and then prints nothing at all.
    const ended = spawn(process.execPath, ['-e', ''], { stdio: 'ignore' });
    await once(ended, 'exit');
    try {
      await delay(1_800);
      const pid = child.pid!;
      const probe = probeFor(process.platform);
      const found = await probe.read([pid, ended.pid!]);
      expect([...found.keys()]).toEqual([pid]);
      const counters = found.get(pid)!;
      expect(counters.cpuSeconds).toBeGreaterThan(0.5);
      expect(counters.cpuSeconds).toBeLessThan(30);
      expect(counters.memoryBytes).toBeGreaterThan(40 * 1024 * 1024);
      expect(counters.memoryBytes).toBeLessThan(2 * 1024 * 1024 * 1024);
      expect(counters.key.startsWith(String(pid))).toBe(true);

      // Same process, same key: the CPU baseline carries over between readings.
      const again = await probe.read([pid]);
      expect(again.get(pid)?.key).toBe(counters.key);
      expect(again.get(pid)!.cpuSeconds).toBeGreaterThanOrEqual(counters.cpuSeconds);
    } finally {
      child.kill();
      if (child.exitCode === null && child.signalCode === null) await once(child, 'exit');
    }
    expect((await probeFor(process.platform).read([child.pid!])).size).toBe(0);
  });
});
