import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import type { MonitorSnapshot } from '@shared/monitor';
import type { ProcessCounters } from '../src/main/monitor/parsers';
import type { ProcessProbe } from '../src/main/monitor/probe';
import {
  ResourceMonitor,
  type AppProcess,
  type ResourceMonitorOptions,
  type WorkerInfo,
} from '../src/main/monitor/resource-monitor';

const MB = 1024 * 1024;
const seconds = (): number => Date.now() / 1000;

/** A process that keeps `rate` of one core busy (0.5 = half a core). */
const appProcess = (pid: number, type: string, rate: number, memoryBytes: number): AppProcess => ({
  pid,
  type,
  creationTime: pid * 10,
  cpuSeconds: rate * seconds(),
  memoryBytes,
});

interface Rig {
  monitor: ResourceMonitor;
  snapshots: MonitorSnapshot[];
  apps: Array<() => AppProcess>;
  workers: WorkerInfo[];
  helperCounters: Map<number, () => ProcessCounters>;
  probe: ProcessProbe & { read: Mock<ProcessProbe['read']> };
}

function rig(overrides: Partial<ResourceMonitorOptions> = {}, readsAppProcesses = false): Rig {
  const snapshots: MonitorSnapshot[] = [];
  const apps: Array<() => AppProcess> = [
    () => appProcess(100, 'Browser', 0.04, 80 * MB),
    () => appProcess(200, 'Tab', 0.08, 120 * MB),
    () => appProcess(300, 'Utility', 0, 30 * MB),
  ];
  const workers: WorkerInfo[] = [];
  const helperCounters = new Map<number, () => ProcessCounters>();
  const read = vi.fn<ProcessProbe['read']>(async (pids) => {
    const found = new Map<number, ProcessCounters>();
    for (const pid of pids) {
      const counters = helperCounters.get(pid);
      if (counters) found.set(pid, counters());
    }
    return found;
  });
  const probe = { memoryKind: 'private' as const, readsAppProcesses, read };
  const monitor = new ResourceMonitor({
    appProcesses: () => apps.map((make) => make()),
    windowPid: () => 200,
    workers: () => workers,
    probe,
    cores: 4,
    emit: (snapshot) => snapshots.push(snapshot),
    now: () => Date.now(),
    monotonic: () => Date.now(),
    ...overrides,
  });
  return { monitor, snapshots, apps, workers, helperCounters, probe };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('ResourceMonitor', () => {
  it('samples only while asked for and visible', async () => {
    const { monitor, snapshots } = rig();
    monitor.setLevel('summary');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(snapshots).toHaveLength(0);
    expect(monitor.sampling).toBe(false);

    monitor.setLevel('off');
    monitor.setVisible(true);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(snapshots).toHaveLength(0);

    monitor.setLevel('summary');
    expect(monitor.sampling).toBe(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(snapshots).toHaveLength(1);
  });

  it('shows no processor figure until a second reading, which comes soon after the first', async () => {
    const { monitor, snapshots } = rig();
    monitor.setVisible(true);
    monitor.setLevel('summary');
    await vi.advanceTimersByTimeAsync(0);
    expect(snapshots[0]!.cpuPercent).toBeNull();
    expect(snapshots[0]!.parts.every((part) => part.cpuPercent === null)).toBe(true);
    expect(snapshots[0]!.memoryBytes).toBe(230 * MB);

    await vi.advanceTimersByTimeAsync(499);
    expect(snapshots).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(snapshots).toHaveLength(2);
    // (0.04 + 0.08 + 0) of one core, out of four: 3%.
    expect(snapshots[1]!.cpuPercent).toBeCloseTo(3);
    const window = snapshots[1]!.parts.find((part) => part.label === 'This window');
    expect(window?.cpuPercent).toBeCloseTo(2);
  });

  it('reads every 2 s for the readout and every second for the open panel', async () => {
    const { monitor, snapshots } = rig();
    monitor.setVisible(true);
    monitor.setLevel('summary');
    await vi.advanceTimersByTimeAsync(500);
    expect(snapshots).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(snapshots).toHaveLength(7);

    monitor.setLevel('detail');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(snapshots).toHaveLength(17);

    monitor.setLevel('summary');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(snapshots).toHaveLength(22);
  });

  it('stops while the window is hidden and forgets what it had', async () => {
    const { monitor, snapshots } = rig();
    monitor.setVisible(true);
    monitor.setLevel('detail');
    await vi.advanceTimersByTimeAsync(5_000);
    const before = snapshots.length;
    expect(snapshots.at(-1)!.history.length).toBeGreaterThan(3);

    monitor.setVisible(false);
    expect(monitor.sampling).toBe(false);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(snapshots).toHaveLength(before);

    monitor.setVisible(true);
    await vi.advanceTimersByTimeAsync(0);
    const fresh = snapshots.at(-1)!;
    expect(fresh.history).toHaveLength(1);
    expect(fresh.cpuPercent).toBeNull();
  });

  it('drops a reading that was under way when it was told to stop', async () => {
    const { monitor, snapshots, workers, helperCounters, probe } = rig();
    workers.push({ pid: 300, toolId: 'video', helpers: [{ pid: 900, program: 'ffmpeg.exe' }] });
    helperCounters.set(900, () => ({ key: '900:1', cpuSeconds: 1, memoryBytes: MB }));
    let release: () => void = () => {};
    probe.read.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () => resolve(new Map());
        }),
    );
    monitor.setVisible(true);
    monitor.setLevel('summary');
    await vi.advanceTimersByTimeAsync(0);
    monitor.setLevel('off');
    release();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(snapshots).toHaveLength(0);
  });

  it('keeps about the last minute, in memory only', async () => {
    const { monitor, snapshots } = rig();
    monitor.setVisible(true);
    monitor.setLevel('detail');
    await vi.advanceTimersByTimeAsync(90_000);
    const last = snapshots.at(-1)!;
    expect(last.history.length).toBeGreaterThan(55);
    expect(last.history.length).toBeLessThanOrEqual(61);
    expect(last.history.every((point) => point.at > last.at - 60_000)).toBe(true);
    expect(last.history.at(-1)).toEqual({
      at: last.at,
      cpuPercent: last.cpuPercent,
      memoryBytes: last.memoryBytes,
    });
  });

  it('names the programs a worker runs, asking the system about those pids only', async () => {
    const { monitor, snapshots, workers, helperCounters, probe } = rig();
    workers.push(
      { pid: 300, toolId: 'video-join', helpers: [{ pid: 900, program: 'ffmpeg.exe' }] },
      { pid: undefined, toolId: null, helpers: [] },
    );
    // ffmpeg busy on two cores: half of a four-core machine.
    helperCounters.set(900, () => ({
      key: '900:1',
      cpuSeconds: 2 * seconds(),
      memoryBytes: 150 * MB,
    }));
    monitor.setVisible(true);
    monitor.setLevel('detail');
    await vi.advanceTimersByTimeAsync(500);

    expect(probe.read).toHaveBeenCalledWith([900]);
    const snapshot = snapshots.at(-1)!;
    expect(snapshot.parts.map((part) => part.label)).toEqual([
      'ffmpeg for Video Join',
      'This window',
      'App core',
      'Working on Video Join',
    ]);
    expect(snapshot.parts[0]).toMatchObject({
      kind: 'helper',
      cpuPercent: 50,
      memoryBytes: 150 * MB,
    });
    expect(snapshot.cpuPercent).toBeCloseTo(53);
    expect(snapshot.memoryBytes).toBe(380 * MB);
  });

  it('drops a process that has gone, and starts a returning pid afresh', async () => {
    const { monitor, snapshots, workers, helperCounters, apps } = rig();
    workers.push({ pid: 300, toolId: 'video', helpers: [{ pid: 900, program: 'ffmpeg' }] });
    helperCounters.set(900, () => ({ key: '900:1', cpuSeconds: seconds(), memoryBytes: 10 * MB }));
    monitor.setVisible(true);
    monitor.setLevel('detail');
    await vi.advanceTimersByTimeAsync(500);
    expect(snapshots.at(-1)!.parts.some((part) => part.kind === 'helper')).toBe(true);

    // The program has ended but the pool has not heard yet; the GPU process went too.
    helperCounters.delete(900);
    apps.push(() => appProcess(400, 'GPU', 0.1, 40 * MB));
    await vi.advanceTimersByTimeAsync(1_000);
    apps.pop();
    await vi.advanceTimersByTimeAsync(1_000);
    const after = snapshots.at(-1)!;
    expect(after.parts.some((part) => part.kind === 'helper')).toBe(false);
    expect(after.parts.some((part) => part.kind === 'graphics')).toBe(false);
    expect(after.memoryBytes).toBe(230 * MB);
    expect(after.cpuPercent).toBeCloseTo(3);

    // A new process with the same pid but another start time: no share until its second reading.
    helperCounters.set(900, () => ({ key: '900:2', cpuSeconds: 5_000, memoryBytes: 10 * MB }));
    await vi.advanceTimersByTimeAsync(1_000);
    const back = snapshots.at(-1)!.parts.find((part) => part.kind === 'helper');
    expect(back?.cpuPercent).toBeNull();
  });

  it('takes memory from the probe where it reads the app itself (Linux)', async () => {
    const { monitor, snapshots, helperCounters, probe } = rig({}, true);
    helperCounters.set(100, () => ({ key: '100:5', cpuSeconds: 0, memoryBytes: 20 * MB }));
    monitor.setVisible(true);
    monitor.setLevel('summary');
    await vi.advanceTimersByTimeAsync(0);
    expect(probe.read).toHaveBeenCalledWith([100, 200, 300]);
    const core = snapshots[0]!.parts.find((part) => part.label === 'App core');
    expect(core?.memoryBytes).toBe(20 * MB);
    // The others were not found by the probe: Electron's own figure stands.
    expect(snapshots[0]!.memoryBytes).toBe((20 + 120 + 30) * MB);
  });

  it('skips a reading that failed and carries on', async () => {
    const { monitor, snapshots, probe, workers } = rig();
    workers.push({ pid: 300, toolId: 'audio', helpers: [{ pid: 900, program: 'ffmpeg' }] });
    probe.read.mockRejectedValueOnce(new Error('boom'));
    monitor.setVisible(true);
    monitor.setLevel('summary');
    await vi.advanceTimersByTimeAsync(0);
    expect(snapshots).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(snapshots).toHaveLength(1);
  });

  it('calls nothing at all while idle', async () => {
    const appProcesses = vi.fn(() => []);
    const { monitor } = rig({ appProcesses });
    await vi.advanceTimersByTimeAsync(10_000);
    monitor.setVisible(true);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(appProcesses).not.toHaveBeenCalled();
    monitor.setLevel('summary');
    await vi.advanceTimersByTimeAsync(0);
    monitor.dispose();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(appProcesses).toHaveBeenCalledTimes(1);
  });
});
