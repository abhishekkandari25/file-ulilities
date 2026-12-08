import { describe, expect, it } from 'vitest';
import { searchTargetSize } from '../src/engine/processors/images/target-size';

/** A stand-in encoder: size grows with quality and with the square of the scale. */
function fakeEncoder(bytesAtFullQuality: number) {
  const calls: Array<{ quality: number; scale: number }> = [];
  const sizeOf = (quality: number, scale: number): number =>
    Math.round(bytesAtFullQuality * (quality / 100) * scale * scale);
  const encode = async (quality: number, scale: number): Promise<Buffer> => {
    calls.push({ quality, scale });
    return Buffer.alloc(sizeOf(quality, scale));
  };
  return { encode, calls, sizeOf };
}

describe('searchTargetSize', () => {
  it('keeps the requested quality when it already fits', async () => {
    const { encode, calls } = fakeEncoder(100_000);
    const result = await searchTargetSize({
      targetBytes: 90_000,
      maxQuality: 85,
      minQuality: 30,
      encode,
    });
    expect(result).toMatchObject({ reached: true, quality: 85, scale: 1 });
    expect(calls).toHaveLength(1);
  });

  it('finds the highest quality that fits before touching dimensions', async () => {
    const { encode, sizeOf } = fakeEncoder(200_000);
    const result = await searchTargetSize({
      targetBytes: 100_000,
      maxQuality: 90,
      minQuality: 30,
      encode,
    });
    expect(result.reached).toBe(true);
    expect(result.scale).toBe(1);
    expect(result.buffer.length).toBeLessThanOrEqual(100_000);
    // One step higher would have been too big.
    expect(sizeOf(result.quality + 1, 1)).toBeGreaterThan(100_000);
    expect(result.encodes).toBeLessThanOrEqual(9);
  });

  it('shrinks dimensions only when the lowest quality is still too big', async () => {
    const { encode } = fakeEncoder(1_000_000);
    const result = await searchTargetSize({
      targetBytes: 100_000,
      maxQuality: 90,
      minQuality: 30,
      encode,
    });
    expect(result.reached).toBe(true);
    expect(result.scale).toBeLessThan(1);
    expect(result.buffer.length).toBeLessThanOrEqual(100_000);
    // Jumps to the estimated scale instead of creeping down 15% at a time.
    expect(result.encodes).toBeLessThanOrEqual(14);
    // …and does not overshoot: the result uses most of the budget.
    expect(result.buffer.length).toBeGreaterThan(80_000);
  });

  it('returns the smallest attempt, flagged, when the target is out of reach', async () => {
    const { encode, calls } = fakeEncoder(1_000_000);
    const result = await searchTargetSize({
      targetBytes: 10,
      maxQuality: 90,
      minQuality: 30,
      minScale: 0.5,
      encode,
    });
    expect(result.reached).toBe(false);
    // The floor scale is tried before giving up, and never undercut.
    expect(result.scale).toBe(0.5);
    expect(calls.every((c) => c.scale >= 0.5)).toBe(true);
    const smallestSeen = Math.min(
      ...calls.map((c) => Math.round(1_000_000 * (c.quality / 100) * c.scale ** 2)),
    );
    expect(result.buffer.length).toBe(smallestSeen);
  });

  it('only scales when the encoder has no quality setting', async () => {
    const { encode, calls } = fakeEncoder(400_000);
    const result = await searchTargetSize({
      targetBytes: 100_000,
      maxQuality: 100,
      minQuality: 100,
      encode,
    });
    expect(result.reached).toBe(true);
    expect(result.scale).toBeLessThan(1);
    expect(calls.every((c) => c.quality === 100)).toBe(true);
  });

  it('stops as soon as the encoder throws (cancellation)', async () => {
    const encode = async (): Promise<Buffer> => {
      throw new Error('Aborted');
    };
    await expect(
      searchTargetSize({ targetBytes: 1, maxQuality: 90, minQuality: 30, encode }),
    ).rejects.toThrow('Aborted');
  });
});
