export interface TargetSearchOptions {
  targetBytes: number;
  /** Quality ceiling: the search never goes above what the user asked for. */
  maxQuality: number;
  /** Quality floor. Equal to `maxQuality` for encoders with no quality setting. */
  minQuality: number;
  /** Encode at a quality and a dimension scale (1 = planned size). */
  encode(quality: number, scale: number): Promise<Buffer>;
  /** Dimensions shrink by at least this factor each time the floor quality is too big. */
  scaleStep?: number;
  /** Smallest scale worth trying. */
  minScale?: number;
}

export interface TargetSearchResult {
  buffer: Buffer;
  quality: number;
  scale: number;
  /** False when even the smallest attempt exceeded the target. */
  reached: boolean;
  encodes: number;
}

/**
 * Finds the best-looking encode that fits in `targetBytes`.
 *
 * At each scale: if the ceiling quality fits, take it. Otherwise, if the floor
 * quality fits, binary-search for the highest quality that still fits.
 * Otherwise shrink the dimensions and try again — quality is spent before
 * pixels. The next scale is estimated from how far over the target the floor
 * encode was (bytes grow roughly with pixel count), so a far-off target takes
 * two or three rounds rather than a dozen. If nothing fits even at
 * `minScale`, the smallest attempt is returned with `reached: false`.
 */
export async function searchTargetSize(options: TargetSearchOptions): Promise<TargetSearchResult> {
  const { targetBytes, encode } = options;
  const maxQuality = Math.round(options.maxQuality);
  const minQuality = Math.min(Math.round(options.minQuality), maxQuality);
  const scaleStep = options.scaleStep ?? 0.85;
  const minScale = Math.min(1, options.minScale ?? 0.05);

  type Attempt = Omit<TargetSearchResult, 'reached' | 'encodes'>;
  let encodes = 0;
  const seen: { smallest: Attempt | null } = { smallest: null };

  const attempt = async (quality: number, scale: number): Promise<Buffer> => {
    const buffer = await encode(quality, scale);
    encodes += 1;
    if (!seen.smallest || buffer.length < seen.smallest.buffer.length) {
      seen.smallest = { buffer, quality, scale };
    }
    return buffer;
  };

  let scale = 1;
  for (;;) {
    const atCeiling = await attempt(maxQuality, scale);
    if (atCeiling.length <= targetBytes) {
      return { buffer: atCeiling, quality: maxQuality, scale, reached: true, encodes };
    }

    let smallestHere = atCeiling.length;
    if (minQuality < maxQuality) {
      const atFloor = await attempt(minQuality, scale);
      if (atFloor.length <= targetBytes) {
        let best = { buffer: atFloor, quality: minQuality };
        let low = minQuality + 1;
        let high = maxQuality - 1;
        while (low <= high) {
          const mid = Math.floor((low + high) / 2);
          const buffer = await attempt(mid, scale);
          if (buffer.length <= targetBytes) {
            best = { buffer, quality: mid };
            low = mid + 1;
          } else {
            high = mid - 1;
          }
        }
        return { ...best, scale, reached: true, encodes };
      }
      smallestHere = atFloor.length;
    }

    if (scale <= minScale) break;
    const estimate = Math.sqrt(targetBytes / smallestHere);
    scale = Math.max(minScale, scale * Math.min(scaleStep, estimate));
  }

  // The loop always encodes at least once, so there is a smallest attempt.
  return { ...seen.smallest!, reached: false, encodes };
}
