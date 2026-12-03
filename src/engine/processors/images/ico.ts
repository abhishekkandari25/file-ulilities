import decodeIcoFile from 'decode-ico';
import type { DecodedPixels } from './source';

/** Sizes written into an icon, largest last. Windows and browsers pick what they need. */
export const ICO_SIZES = [16, 24, 32, 48, 64, 128, 256] as const;

/** The icon sizes worth generating from an image whose long edge is `longEdge` pixels. */
export function icoSizesFor(longEdge: number): number[] {
  const sizes = ICO_SIZES.filter((size) => size <= longEdge);
  return sizes.length > 0 ? sizes : [ICO_SIZES[0]];
}

export type IcoFrame = { kind: 'png'; file: Buffer } | ({ kind: 'pixels' } & DecodedPixels);

/** Picks the largest, deepest image out of an icon file. */
export function decodeIco(file: Buffer): IcoFrame {
  const frames = decodeIcoFile(file);
  let best = frames[0];
  for (const frame of frames) {
    if (!best || frame.width > best.width || (frame.width === best.width && frame.bpp > best.bpp)) {
      best = frame;
    }
  }
  if (!best) throw new Error('The icon file contains no images.');
  if (best.type === 'png') return { kind: 'png', file: Buffer.from(best.data) };
  return {
    kind: 'pixels',
    data: Buffer.from(best.data.buffer, best.data.byteOffset, best.data.byteLength),
    width: best.width,
    height: best.height,
    hasAlpha: true,
  };
}

/**
 * Packs square PNG images into one .ico. PNG-compressed entries are read by
 * Windows Vista and later and by every current browser.
 */
export function encodeIco(frames: ReadonlyArray<{ size: number; png: Buffer }>): Buffer {
  const HEADER = 6;
  const ENTRY = 16;
  const directory = Buffer.alloc(HEADER + ENTRY * frames.length);
  directory.writeUInt16LE(1, 2); // type: icon
  directory.writeUInt16LE(frames.length, 4);

  let offset = directory.length;
  frames.forEach((frame, index) => {
    const at = HEADER + ENTRY * index;
    // A stored size of 0 means 256.
    directory[at] = frame.size >= 256 ? 0 : frame.size;
    directory[at + 1] = frame.size >= 256 ? 0 : frame.size;
    directory.writeUInt16LE(1, at + 4); // colour planes
    directory.writeUInt16LE(32, at + 6); // bits per pixel
    directory.writeUInt32LE(frame.png.length, at + 8);
    directory.writeUInt32LE(offset, at + 12);
    offset += frame.png.length;
  });
  return Buffer.concat([directory, ...frames.map((frame) => frame.png)]);
}
