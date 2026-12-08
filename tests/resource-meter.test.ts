import { describe, expect, it } from 'vitest';
import {
  ago,
  formatShare,
  nearest,
  partLabel,
  plot,
  shareCeiling,
} from '../src/renderer/src/app/resource-meter';
import { Args } from '../src/main/ipc/schemas';

describe('resource readout wording', () => {
  it('writes shares short and steady', () => {
    expect(formatShare(null)).toBe('—');
    expect(formatShare(Number.NaN)).toBe('—');
    expect(formatShare(0)).toBe('0%');
    expect(formatShare(0.04)).toBe('0%');
    expect(formatShare(0.4)).toBe('0.4%');
    expect(formatShare(9.94)).toBe('9.9%');
    expect(formatShare(9.96)).toBe('10%');
    expect(formatShare(12.5)).toBe('13%');
    expect(formatShare(100.2)).toBe('100%');
  });

  it('says how many processes a row adds up', () => {
    expect(partLabel({ label: 'Idle worker', count: 1 })).toBe('Idle worker');
    expect(partLabel({ label: 'Idle worker', count: 3 })).toBe('Idle worker (3)');
  });

  it('says how long ago a reading was', () => {
    expect(ago(0)).toBe('now');
    expect(ago(400)).toBe('now');
    expect(ago(12_300)).toBe('12 s ago');
  });

  it('puts the processor chart top just above the peak', () => {
    expect(shareCeiling(0)).toBe(5);
    expect(shareCeiling(5)).toBe(5);
    expect(shareCeiling(7)).toBe(10);
    expect(shareCeiling(40)).toBe(50);
    expect(shareCeiling(51)).toBe(100);
  });
});

describe('plot', () => {
  const box = { width: 100, height: 20, now: 60_000, spanMs: 60_000, top: 10, inset: 0 };

  it('runs time left to right and values bottom to top', () => {
    const { line, area, dots } = plot(
      [
        { at: 0, value: 0 },
        { at: 30_000, value: 5 },
        { at: 60_000, value: 10 },
      ],
      box,
    );
    expect(line).toBe('M0 20 L50 10 L100 0');
    expect(area).toBe('M0 20 L0 20 L50 10 L100 0 L100 20 Z');
    expect(dots.map((dot) => dot.value)).toEqual([0, 5, 10]);
  });

  it('breaks the line where a reading is missing and leaves out old ones', () => {
    const { line, area, dots } = plot(
      [
        { at: -5_000, value: 3 },
        { at: 6_000, value: 2 },
        { at: 12_000, value: 2 },
        { at: 18_000, value: null },
        { at: 24_000, value: 4 },
      ],
      box,
    );
    expect(line).toBe('M10 16 L20 16 M40 12');
    // A lone reading has no area under it.
    expect(area).toBe('M10 20 L10 16 L20 16 L20 20 Z');
    expect(dots).toHaveLength(3);
  });

  it('keeps values inside the box', () => {
    const { line } = plot(
      [
        { at: 0, value: -1 },
        { at: 60_000, value: 50 },
      ],
      { ...box, top: 0 },
    );
    expect(line).toBe('M0 20 L100 0');
  });

  it('finds the reading nearest the pointer', () => {
    const dots = [{ x: 0 }, { x: 40 }, { x: 90 }];
    expect(nearest(dots, 55)).toEqual({ x: 40 });
    expect(nearest(dots, 70)).toEqual({ x: 90 });
    expect(nearest([], 10)).toBeNull();
  });
});

describe('monitor IPC', () => {
  it('takes a level and nothing else', () => {
    expect(Args.monitorWatch.safeParse(['summary']).success).toBe(true);
    expect(Args.monitorWatch.safeParse(['detail']).success).toBe(true);
    expect(Args.monitorWatch.safeParse(['off']).success).toBe(true);
    expect(Args.monitorWatch.safeParse([]).success).toBe(false);
    expect(Args.monitorWatch.safeParse(['fast']).success).toBe(false);
    expect(Args.monitorWatch.safeParse(['summary', 1234]).success).toBe(false);
    expect(Args.monitorWatch.safeParse([{ pid: 1234 }]).success).toBe(false);
  });
});
