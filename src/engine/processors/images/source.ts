import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import sharp, { type Sharp, type SharpOptions } from 'sharp';
import { inputFormatForExt, type ImageInputFormat } from '@shared/tools/images';
import { decodeBmp } from './bmp';
import { decodeHeic } from './heic';
import { decodeIco } from './ico';
import { embedIccInPng } from './png-icc';

/** Pixels produced by a decoder other than sharp: 8-bit RGBA, row-major. */
export interface DecodedPixels {
  data: Buffer;
  width: number;
  height: number;
  /** False when the alpha channel is only padding. */
  hasAlpha: boolean;
  /** ICC profile the pixels are expressed in, if not sRGB. */
  icc?: Buffer;
}

/**
 * An input image in a form sharp can open, whatever decoded it. Everything
 * downstream (resize, crop, encode, PDF embedding) works from this and never
 * needs to know which formats sharp reads natively.
 */
export interface ImageSource {
  format: ImageInputFormat;
  /** The file itself, or pixels decoded here. */
  input: string | Buffer;
  /** Constructor options that must accompany `input`. */
  options: SharpOptions;
  /** True when `input` is the original file, readable by sharp as it stands. */
  native: boolean;
  /** Resolution-independent (SVG): may be rendered larger than its nominal size. */
  vector: boolean;
}

// libvips keeps recently used files open; on Windows that blocks renaming and
// deleting them (including the outputs this app has just written).
sharp.cache(false);

// Fail on damaged input rather than producing a half-decoded image.
const READ = { failOn: 'error' } as const;

/** Opens a source with sharp. `extra` adds per-use options such as `animated`. */
export function openImage(source: ImageSource, extra: SharpOptions = {}): Sharp {
  return sharp(source.input, { ...READ, ...source.options, ...extra });
}

/** Wraps decoded pixels so that sharp reads them with the right colour profile. */
export async function pixelsToInput(
  pixels: DecodedPixels,
): Promise<Pick<ImageSource, 'input' | 'options'>> {
  const { data, width, height } = pixels;
  const raw = { raw: { width, height, channels: 4 as const } };
  if (pixels.hasAlpha && !pixels.icc) return { input: data, options: raw };

  let image = sharp(data, raw);
  if (!pixels.hasAlpha) image = image.removeAlpha();
  if (pixels.icc) {
    // Fast, barely-compressed PNG: it only exists to carry the profile.
    const png = await image.png({ compressionLevel: 1 }).toBuffer();
    return { input: embedIccInPng(png, pixels.icc), options: {} };
  }
  const rgb = await image.raw().toBuffer({ resolveWithObject: true });
  return {
    input: rgb.data,
    options: {
      raw: { width: rgb.info.width, height: rgb.info.height, channels: rgb.info.channels },
    },
  };
}

async function heicSource(path: string): Promise<Pick<ImageSource, 'input' | 'options'>> {
  const pixels = await decodeHeic(await readFile(path));
  // sharp cannot decode HEVC, but it can still read the container's metadata,
  // which is where the colour profile lives (Display P3 on most phones).
  const meta = await sharp(path)
    .metadata()
    .catch(() => null);
  return pixelsToInput({ ...pixels, icc: meta?.icc });
}

/** Prepares a file for processing, decoding it here if sharp cannot. */
export async function openSource(path: string): Promise<ImageSource> {
  const format = inputFormatForExt(extname(path));
  const asIs = { input: path, options: {}, native: true, vector: false };

  switch (format) {
    case 'heic':
      try {
        return { format, ...(await heicSource(path)), native: false, vector: false };
      } catch (error) {
        // A .heif file may hold AV1 rather than HEVC; sharp reads that itself.
        const readable = await sharp(path, READ)
          .stats()
          .then(() => true)
          .catch(() => false);
        if (readable) return { format: 'avif', ...asIs };
        throw error;
      }
    case 'bmp':
      return {
        format,
        ...(await pixelsToInput(decodeBmp(await readFile(path)))),
        native: false,
        vector: false,
      };
    case 'ico': {
      const frame = decodeIco(await readFile(path));
      const opened =
        frame.kind === 'png' ? { input: frame.file, options: {} } : await pixelsToInput(frame);
      return { format, ...opened, native: false, vector: false };
    }
    case 'svg':
      return { format, ...asIs, vector: true };
    case undefined:
      // Unknown extension: let sharp identify it, and report it as what it most resembles.
      return { format: 'png', ...asIs };
    default:
      return { format, ...asIs };
  }
}
