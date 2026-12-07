import { stat } from 'node:fs/promises';
import sharp, { type Metadata, type Sharp } from 'sharp';
import type { Outcome, SingleTask } from '@shared/engine-protocol';
import { formatBytes } from '@shared/format';
import {
  adjustsImage,
  HIGH_QUALITY,
  ImageOptionsSchema,
  resolveOutputFormat,
  type ImageEncodeFormat,
  type ImageOptions,
} from '@shared/tools/images';
import type { JobContext } from '../../context';
import { writeFileAtomic } from '../../lib/atomic';
import { throwIfAborted } from '../../lib/errors';
import {
  applyTones,
  applyTurn,
  isQuarterTurn,
  onWhite,
  toneCurve,
  turnedSize,
  turnFrames,
  TURN_DEGREES,
} from './adjust';
import { encodeBmp } from './bmp';
import { planGeometry, scaleGeometry, type Size } from './geometry';
import { encodeIco, icoSizesFor } from './ico';
import { openImage, openSource, type ImageSource } from './source';
import { searchTargetSize } from './target-size';

/** Below this the image is visibly degraded; shrink dimensions instead. */
const QUALITY_FLOOR = 30;
/** The target-size search never shrinks the long edge below this many pixels. */
const MIN_LONG_EDGE = 64;
/** SVG user units are rendered at this many pixels per inch by default. */
const SVG_BASE_DENSITY = 72;
/** Ceiling for a vector image rendered larger than its nominal size. */
const MAX_VECTOR_PIXELS = 100_000_000;

const FORMAT_LABEL: Record<string, string> = {
  jpeg: 'JPEG',
  png: 'PNG',
  heic: 'HEIC',
  svg: 'SVG',
};

/** Size after EXIF orientation is applied; one frame for animated images. */
export function orientedSize(meta: Metadata, animated: boolean): Size {
  if (animated) return { width: meta.width, height: meta.pageHeight ?? meta.height };
  return { width: meta.autoOrient.width, height: meta.autoOrient.height };
}

export interface Encoding {
  quality: number;
  lossless: boolean;
}

/**
 * How to encode: the user's compression settings, or, when compression is
 * off, settings high enough that changing format is all that happens.
 */
export function encodingFor(options: ImageOptions, format: ImageEncodeFormat): Encoding {
  if (!options.compress) {
    return { quality: HIGH_QUALITY[format] ?? 100, lossless: format === 'png' };
  }
  // A byte target cannot be met losslessly, so it wins over the lossless flag.
  return { quality: options.quality, lossless: options.lossless && options.targetBytes === null };
}

const hasQualitySetting = (format: ImageEncodeFormat): boolean =>
  format === 'jpeg' || format === 'png' || format === 'webp' || format === 'avif';

/** Formats without transparency get a white background instead of a black one. */
export const isOpaqueFormat = (format: ImageEncodeFormat): boolean =>
  format === 'jpeg' || format === 'bmp';

export async function encode(
  image: Sharp,
  format: ImageEncodeFormat,
  { quality, lossless }: Encoding,
): Promise<Buffer> {
  switch (format) {
    case 'jpeg':
      return image.jpeg({ quality, mozjpeg: true }).toBuffer();
    case 'png':
      // PNG has no quality setting of its own: below 100 the palette is
      // quantised (lossy, large savings); at 100 or lossless it is only
      // re-packed. Note sharp's `effort` option implies a palette, so the
      // lossless branch must not set it.
      return lossless || quality >= 100
        ? image.png({ compressionLevel: 9, adaptiveFiltering: true }).toBuffer()
        : image.png({ palette: true, quality, compressionLevel: 9, effort: 7 }).toBuffer();
    case 'webp':
      return image
        .webp(lossless ? { lossless: true, effort: 5 } : { quality, effort: 4 })
        .toBuffer();
    case 'avif':
      return image
        .avif(lossless ? { lossless: true, effort: 4 } : { quality, effort: 4 })
        .toBuffer();
    case 'gif':
      return image.gif().toBuffer();
    case 'tiff':
      return image.tiff({ compression: 'lzw' }).toBuffer();
    case 'bmp': {
      const { data, info } = await image.raw().toBuffer({ resolveWithObject: true });
      return encodeBmp(data, info.width, info.height, info.channels);
    }
    case 'ico': {
      // Render once, then derive every icon size from that.
      const rendered = await image.png().toBuffer({ resolveWithObject: true });
      const sizes = icoSizesFor(Math.max(rendered.info.width, rendered.info.height));
      const frames = await Promise.all(
        sizes.map(async (size) => ({
          size,
          png: await sharp(rendered.data)
            .resize(size, size, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
            .png({ compressionLevel: 9 })
            .toBuffer(),
        })),
      );
      return encodeIco(frames);
    }
  }
}

/**
 * A vector image can be drawn at any size. When the user asks for a box
 * larger than its nominal size, render it at a higher density so it comes out
 * sharp at that size instead of being held at its (often tiny) nominal size.
 */
async function withVectorDensity(source: ImageSource, options: ImageOptions): Promise<ImageSource> {
  if (!source.vector || options.resize.mode !== 'fit') return source;
  const nominal = await openImage(source).metadata();
  const { maxWidth, maxHeight } = options.resize;
  // The box is for the picture as it comes out, so a quarter turn swaps its sides.
  const seen = turnedSize(nominal, TURN_DEGREES[options.rotate]);
  const wanted = Math.min(
    maxWidth === null ? Infinity : maxWidth / seen.width,
    maxHeight === null ? Infinity : maxHeight / seen.height,
  );
  if (!Number.isFinite(wanted) || wanted <= 1) return source;
  const ceiling = Math.sqrt(MAX_VECTOR_PIXELS / (nominal.width * nominal.height));
  const factor = Math.min(wanted, ceiling);
  return { ...source, options: { ...source.options, density: SVG_BASE_DENSITY * factor } };
}

export async function processImage(task: SingleTask, ctx: JobContext): Promise<Outcome> {
  const options = ImageOptionsSchema.parse(task.options);
  const inputBytes = (await stat(task.inputPath)).size;

  const source = await withVectorDensity(await openSource(task.inputPath), options);
  throwIfAborted(ctx.signal);
  const format = resolveOutputFormat(source.format, options);
  const encoding = encodingFor(options, format);
  const targetBytes = options.compress ? options.targetBytes : null;

  // Only files sharp reads itself can be animated.
  const meta = await openImage(source).metadata();
  const animated = source.native && (meta.pages ?? 1) > 1;
  if (animated && format !== 'webp' && format !== 'gif') {
    return {
      status: 'skipped',
      code: 'animated-unsupported',
      detail: 'Animated image. Choose WebP or GIF output to keep the animation.',
    };
  }

  // sharp cannot turn an animation by a quarter in one go: its frames are
  // turned one by one first, and that copy is worked on from there.
  const turn = TURN_DEGREES[options.rotate];
  const preTurned = animated && isQuarterTurn(turn);
  const working: ImageSource = preTurned
    ? { ...source, input: await turnFrames(source, turn), options: {}, native: true }
    : source;
  const toned = toneCurve(options.brightness, options.contrast) !== null;
  ctx.progress(task.jobId, 0.1);

  // Crop and resize are planned on the picture as it comes out: turned.
  const size = turnedSize(orientedSize(meta, animated), turn);
  const geometry = planGeometry(size, options);
  const flatten = isOpaqueFormat(format) && meta.hasAlpha;

  // Every attempt starts from the source again. Slower than re-using one set
  // of processed pixels, but it keeps colour profiles, metadata and animation
  // handling identical between a single encode and a target-size search.
  const render = (quality: number, scale: number): Promise<Buffer> => {
    throwIfAborted(ctx.signal);
    // Orientation is baked into the pixels before metadata is dropped;
    // otherwise stripped photos come out sideways.
    let image = openImage(working, animated ? { animated } : {}).autoOrient();
    image = applyTurn(image, preTurned ? 0 : turn, options.flipHorizontal, options.flipVertical);
    const target = scaleGeometry(geometry, size, scale);
    if (target) {
      image = image.resize({
        width: target.width,
        height: target.height,
        fit: target.cover ? 'cover' : 'inside',
        position:
          target.cover && target.anchor === 'attention' ? sharp.strategy.attention : 'centre',
      });
    }
    image = applyTones(image, options.brightness, options.contrast);
    // A GIF is written with the colours of the one it came from, which are
    // not the colours of a lighter or darker picture: make new ones. `encode`
    // asks for a GIF again, which keeps this setting.
    if (toned && format === 'gif') image = image.gif({ reuse: false });
    if (flatten) image = onWhite(image, toned);
    if (options.keepMetadata) image = image.keepMetadata();
    return encode(image, format, { ...encoding, quality });
  };

  const notes: string[] = [];
  let warning = false;
  let buffer: Buffer;

  if (targetBytes === null) {
    buffer = await render(encoding.quality, 1);
  } else {
    const planned = geometry ?? size;
    let attempts = 0;
    const found = await searchTargetSize({
      targetBytes,
      maxQuality: encoding.quality,
      minQuality: hasQualitySetting(format) ? QUALITY_FLOOR : encoding.quality,
      minScale: Math.min(1, MIN_LONG_EDGE / Math.max(planned.width, planned.height)),
      encode: (quality, scale) => {
        attempts += 1;
        ctx.progress(task.jobId, Math.min(0.95, 0.1 + attempts * 0.07));
        return render(quality, scale);
      },
    });
    buffer = found.buffer;
    if (!found.reached) {
      warning = true;
      notes.push(`Target not reached. Smallest possible: ${formatBytes(buffer.length)}.`);
    } else if (found.scale < 1) {
      notes.push(`Scaled to ${Math.round(found.scale * 100)}% to meet the target.`);
    }
  }
  throwIfAborted(ctx.signal);

  // "Not smaller" only means anything for a pure re-compression. Someone who
  // asked for another format, size, shape or look wants that file whatever it weighs.
  const recompressionOnly = format === source.format && geometry === null && !adjustsImage(options);
  if (
    options.compress &&
    options.skipIfNotSmaller &&
    recompressionOnly &&
    buffer.length >= inputBytes
  ) {
    return {
      status: 'skipped',
      code: 'not-smaller',
      detail: 'Already as small as these settings make it.',
    };
  }

  if (options.format === 'keep' && format !== source.format) {
    const from = FORMAT_LABEL[source.format] ?? source.format.toUpperCase();
    const to = FORMAT_LABEL[format] ?? format.toUpperCase();
    notes.push(`Saved as ${to}: ${from} cannot be written.`);
  }

  await writeFileAtomic(task.outputPath, buffer);
  ctx.progress(task.jobId, 1);
  return {
    status: 'done',
    outputBytes: buffer.length,
    ...(warning ? { code: 'best-effort' as const, warning: true } : {}),
    ...(notes.length > 0 ? { detail: notes.join(' ') } : {}),
  };
}
