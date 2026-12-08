import { crc32, deflateSync } from 'node:zlib';

const SIGNATURE_BYTES = 8;
// Colour-space chunks that would contradict (or duplicate) an embedded profile.
const REPLACED = new Set(['iCCP', 'sRGB', 'gAMA', 'cHRM']);

function chunk(type: string, data: Buffer): Buffer {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'latin1');
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

/**
 * Returns `png` with `icc` embedded as its colour profile.
 *
 * sharp can convert *to* a profile but cannot be told "these raw pixels are
 * already in profile X". Pixels decoded by another library (HEIC photos are
 * usually Display P3) therefore travel through a PNG that carries their
 * profile, so the normal colour-managed pipeline treats them correctly.
 */
export function embedIccInPng(png: Buffer, icc: Buffer): Buffer {
  const parts: Buffer[] = [png.subarray(0, SIGNATURE_BYTES)];
  let offset = SIGNATURE_BYTES;
  while (offset + 12 <= png.length) {
    const length = png.readUInt32BE(offset);
    const type = png.toString('latin1', offset + 4, offset + 8);
    const end = offset + 12 + length;
    if (!REPLACED.has(type)) parts.push(png.subarray(offset, end));
    if (type === 'IHDR') {
      // iCCP: profile name, null terminator, compression method 0, deflated profile.
      const body = Buffer.concat([Buffer.from('icc\0\0', 'latin1'), deflateSync(icc)]);
      parts.push(chunk('iCCP', body));
    }
    offset = end;
  }
  return Buffer.concat(parts);
}
