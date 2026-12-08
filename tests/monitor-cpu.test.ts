import { describe, expect, it } from 'vitest';
import { cpuShare, CpuTracker, totalCpu } from '../src/main/monitor/cpu';

describe('cpuShare', () => {
  it('is a share of every processor together', () => {
    // One core fully busy for 2 s on an eight-core machine: 12.5%.
    expect(cpuShare({ cpuSeconds: 10, atMs: 1_000 }, 12, 3_000, 8)).toBeCloseTo(12.5);
    // Four of eight cores busy: half the computer.
    expect(cpuShare({ cpuSeconds: 0, atMs: 0 }, 4, 1_000, 8)).toBeCloseTo(50);
  });

  it('has nothing to say about a first reading', () => {
    expect(cpuShare(undefined, 5, 1_000, 8)).toBeNull();
  });

  it('has nothing to say when the clock did not move', () => {
    expect(cpuShare({ cpuSeconds: 1, atMs: 500 }, 1.2, 500, 4)).toBeNull();
    expect(cpuShare({ cpuSeconds: 1, atMs: 500 }, 1.2, 400, 4)).toBeNull();
  });

  it('takes a counter that went backwards for a new process', () => {
    expect(cpuShare({ cpuSeconds: 50, atMs: 0 }, 1, 1_000, 4)).toBeNull();
  });

  it('never passes 100% or goes below 0%', () => {
    // A coarse timer can report a little more time than really passed.
    expect(cpuShare({ cpuSeconds: 0, atMs: 0 }, 4.1, 1_000, 4)).toBe(100);
    expect(cpuShare({ cpuSeconds: 2, atMs: 0 }, 2, 1_000, 4)).toBe(0);
  });

  it('refuses a machine with no processors', () => {
    expect(cpuShare({ cpuSeconds: 0, atMs: 0 }, 1, 1_000, 0)).toBeNull();
  });
});

describe('CpuTracker', () => {
  it('shows nothing for a process until its second reading', () => {
    const tracker = new CpuTracker();
    const first = tracker.update([{ key: 'a', cpuSeconds: 1 }], 0, 2);
    expect(first.get('a')).toBeNull();
    const second = tracker.update([{ key: 'a', cpuSeconds: 1.5 }], 1_000, 2);
    expect(second.get('a')).toBeCloseTo(25);
  });

  it('starts a process that appears later from scratch, without disturbing the others', () => {
    const tracker = new CpuTracker();
    tracker.update([{ key: 'a', cpuSeconds: 0 }], 0, 1);
    const next = tracker.update(
      [
        { key: 'a', cpuSeconds: 0.5 },
        { key: 'b', cpuSeconds: 30 },
      ],
      1_000,
      1,
    );
    expect(next.get('a')).toBeCloseTo(50);
    expect(next.get('b')).toBeNull();
  });

  it('forgets a process that has gone, so its pid coming back reads as new', () => {
    const tracker = new CpuTracker();
    tracker.update([{ key: 'a', cpuSeconds: 2 }], 0, 1);
    // Gone for one reading.
    const without = tracker.update([], 1_000, 1);
    expect(without.size).toBe(0);
    // The same key again: no baseline any more, so no share yet.
    expect(tracker.update([{ key: 'a', cpuSeconds: 2.2 }], 2_000, 1).get('a')).toBeNull();
    expect(tracker.update([{ key: 'a', cpuSeconds: 2.4 }], 3_000, 1).get('a')).toBeCloseTo(20);
  });

  it('uses a ready share when the cumulative time is unknown', () => {
    const tracker = new CpuTracker();
    const shares = tracker.update(
      [
        { key: 'a', cpuSeconds: null, cpuPercent: 3.5 },
        { key: 'b', cpuSeconds: null, cpuPercent: 250 },
        { key: 'c', cpuSeconds: null },
        { key: 'd', cpuSeconds: null, cpuPercent: Number.NaN },
      ],
      0,
      4,
    );
    expect(shares.get('a')).toBe(3.5);
    expect(shares.get('b')).toBe(100);
    expect(shares.get('c')).toBeNull();
    expect(shares.get('d')).toBeNull();
  });

  it('starts afresh after a reset', () => {
    const tracker = new CpuTracker();
    tracker.update([{ key: 'a', cpuSeconds: 1 }], 0, 1);
    tracker.reset();
    expect(tracker.update([{ key: 'a', cpuSeconds: 1.5 }], 1_000, 1).get('a')).toBeNull();
  });
});

describe('totalCpu', () => {
  it('adds up the known shares', () => {
    expect(totalCpu([1.5, null, 2.5])).toBeCloseTo(4);
  });

  it('is unknown only when nothing is known', () => {
    expect(totalCpu([null, null])).toBeNull();
    expect(totalCpu([])).toBeNull();
    expect(totalCpu([0])).toBe(0);
  });

  it('never passes 100%', () => {
    expect(totalCpu([60, 50])).toBe(100);
  });
});
