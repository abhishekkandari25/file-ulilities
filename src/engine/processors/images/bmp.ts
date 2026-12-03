import { decode } from 'bmp-ts';
import type { DecodedPixels } from './source';

const FILE_HEADER = 14;
const INFO_HEADER = 40;

/** Reads a BMP of any common variant (1–32 bit, palettes, RLE, bit fields) as RGBA. */
export function decodeBmp(file: Buffer): DecodedPixels {
  const bmp = decode(file, { toRGBA: true, maxResolutionInMP: 268 });
  const { data, width, height } = bmp;

  // Only 32-bit BMPs can carry alpha, and most leave that byte at zero. Treat
  // the channel as real only when it actually varies.
  let hasAlpha = false;
  if (bmp.bitPP === 32) {
    let min = 255;
    let max = 0;
    for (let i = 3; i < data.length; i += 4) {
      const alpha = data[i]!;
      if (alpha < min) min = alpha;
      if (alpha > max) max = alpha;
    }
    hasAlpha = max > 0 && min < 255;
  }
  return { data, width, height, hasAlpha };
}

/**
 * Writes raw pixels as an uncompressed 24-bit BMP, the variant every program
 * reads. `channels` may be 1 (grey), 3 (RGB) or 4 (RGBA; alpha is dropped, so
 * flatten first if it matters).
 */
export function encodeBmp(pixels: Buffer, width: number, height: number, channels: number): Buffer {
  const rowBytes = Math.ceil((width * 3) / 4) * 4;
  const imageBytes = rowBytes * height;
  const out = Buffer.alloc(FILE_HEADER + INFO_HEADER + imageBytes);

  out.write('BM', 0, 'latin1');
  out.writeUInt32LE(out.length, 2);
  out.writeUInt32LE(FILE_HEADER + INFO_HEADER, 10);
  out.writeUInt32LE(INFO_HEADER, 14);
  out.writeInt32LE(width, 18);
  out.writeInt32LE(height, 22); // positive height: rows are stored bottom-up
  out.writeUInt16LE(1, 26);
  out.writeUInt16LE(24, 28);
  out.writeUInt32LE(imageBytes, 34);
  out.writeInt32LE(2835, 38); // 72 dpi, in pixels per metre
  out.writeInt32LE(2835, 42);

  const grey = channels < 3;
  for (let y = 0; y < height; y += 1) {
    let src = y * width * channels;
    let dst = FILE_HEADER + INFO_HEADER + (height - 1 - y) * rowBytes;
    for (let x = 0; x < width; x += 1) {
      const r = pixels[src]!;
      out[dst] = grey ? r : pixels[src + 2]!;
      out[dst + 1] = grey ? r : pixels[src + 1]!;
      out[dst + 2] = r;
      src += channels;
      dst += 3;
    }
  }
  return out;
}
