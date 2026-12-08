import { z } from 'zod';
import type { Preset, ToolManifest } from './types';

/** Formats the engine can read. */
export type ImageInputFormat =
  'jpeg' | 'png' | 'webp' | 'avif' | 'heic' | 'gif' | 'tiff' | 'bmp' | 'svg' | 'ico';

/** Formats the engine can write. HEIC and SVG are read-only. */
export type ImageEncodeFormat = 'jpeg' | 'png' | 'webp' | 'avif' | 'gif' | 'tiff' | 'bmp' | 'ico';

const INPUT_FORMAT_BY_EXT: Record<string, ImageInputFormat> = {
  '.jpg': 'jpeg',
  '.jpeg': 'jpeg',
  '.jpe': 'jpeg',
  '.jfif': 'jpeg',
  '.png': 'png',
  '.webp': 'webp',
  '.avif': 'avif',
  '.heic': 'heic',
  '.heif': 'heic',
  '.hif': 'heic',
  '.gif': 'gif',
  '.tif': 'tiff',
  '.tiff': 'tiff',
  '.bmp': 'bmp',
  '.dib': 'bmp',
  '.svg': 'svg',
  '.svgz': 'svg',
  '.ico': 'ico',
};

export const IMAGE_INPUT_EXTS: readonly string[] = Object.keys(INPUT_FORMAT_BY_EXT);

export function inputFormatForExt(ext: string): ImageInputFormat | undefined {
  return INPUT_FORMAT_BY_EXT[ext.toLowerCase()];
}

/** Extension used when the app chooses the output name's extension itself. */
export const OUTPUT_EXT: Record<ImageEncodeFormat, string> = {
  jpeg: '.jpg',
  png: '.png',
  webp: '.webp',
  avif: '.avif',
  gif: '.gif',
  tiff: '.tif',
  bmp: '.bmp',
  ico: '.ico',
};

/**
 * What "same as original" writes for each input format. Formats that cannot
 * be written fall back to the closest thing: photos to JPEG, vectors to PNG.
 */
export const KEEP_AS: Record<ImageInputFormat, ImageEncodeFormat> = {
  jpeg: 'jpeg',
  png: 'png',
  webp: 'webp',
  avif: 'avif',
  gif: 'gif',
  tiff: 'tiff',
  bmp: 'bmp',
  ico: 'ico',
  heic: 'jpeg',
  svg: 'png',
};

/**
 * Quality used when compression is switched off, i.e. the user only wants a
 * different format: high enough that the conversion itself is not visible.
 * PNG is written losslessly; the remaining formats have no quality setting.
 */
export const HIGH_QUALITY: Partial<Record<ImageEncodeFormat, number>> = {
  jpeg: 92,
  webp: 90,
  avif: 80,
};

export const ImageOptionsSchema = z.strictObject({
  /** Convert: the output format, or `keep` to leave each file's format alone. */
  format: z.enum(['keep', 'jpeg', 'png', 'webp', 'avif', 'gif', 'tiff', 'bmp', 'ico']),
  /**
   * Compress: when false the four settings below are ignored and files are
   * written at high quality. Converting and compressing are independent.
   * Defaults to on so that options saved before this switch existed still load.
   */
  compress: z.boolean().default(true),
  /** 1–100. Also the quality ceiling when a target size is set. */
  quality: z.number().int().min(1).max(100),
  /** Lossless encoding for PNG / WebP / AVIF. Ignored when a target size is set. */
  lossless: z.boolean(),
  /** Maximum output size in bytes, or null for no target. */
  targetBytes: z
    .number()
    .int()
    .min(1024)
    .max(1024 ** 3)
    .nullable(),
  /**
   * Only applies to a pure re-compression (same format, same dimensions).
   * A conversion, resize or crop is always written, whatever its size.
   */
  skipIfNotSmaller: z.boolean(),
  resize: z.discriminatedUnion('mode', [
    z.strictObject({ mode: z.literal('none') }),
    z.strictObject({
      mode: z.literal('fit'),
      maxWidth: z.number().int().min(1).max(100_000).nullable(),
      maxHeight: z.number().int().min(1).max(100_000).nullable(),
    }),
    z.strictObject({ mode: z.literal('percent'), percent: z.number().min(1).max(100) }),
  ]),
  /** Bulk crop is an aspect ratio plus an anchor, never a per-file rectangle. */
  crop: z.discriminatedUnion('mode', [
    z.strictObject({ mode: z.literal('none') }),
    z.strictObject({
      mode: z.literal('aspect'),
      ratioW: z.number().positive().max(1000),
      ratioH: z.number().positive().max(1000),
      anchor: z.enum(['center', 'attention']),
    }),
  ]),
  /** Metadata (EXIF, GPS, ICC…) is stripped unless this is true. */
  keepMetadata: z.boolean(),
  // The five settings below default so that options saved before they existed still load.
  /**
   * A turn, clockwise, applied to the picture as it is seen: after a photo's
   * own orientation has been put right. `right` is 90°, `left` 270°.
   */
  rotate: z.enum(['none', 'right', 'left', 'upside-down']).default('none'),
  /** Mirrors left and right, after the turn. */
  flipHorizontal: z.boolean().default(false),
  /** Mirrors top and bottom, after the turn. */
  flipVertical: z.boolean().default(false),
  /** -100 (darker) to 100 (lighter); 0 leaves the picture alone. */
  brightness: z.number().int().min(-100).max(100).default(0),
  /** -100 (flatter) to 100 (punchier); 0 leaves the picture alone. */
  contrast: z.number().int().min(-100).max(100).default(0),
});

export type ImageOptions = z.infer<typeof ImageOptionsSchema>;

/** The settings that change how a picture looks rather than how it is stored. */
export type ImageAdjustments = Pick<
  ImageOptions,
  'rotate' | 'flipHorizontal' | 'flipVertical' | 'brightness' | 'contrast'
>;

export const NO_ADJUSTMENTS: ImageAdjustments = {
  rotate: 'none',
  flipHorizontal: false,
  flipVertical: false,
  brightness: 0,
  contrast: 0,
};

/** Whether the picture is turned, mirrored or made lighter, darker, flatter or punchier. */
export function adjustsImage(options: ImageAdjustments): boolean {
  return (
    options.rotate !== 'none' ||
    options.flipHorizontal ||
    options.flipVertical ||
    options.brightness !== 0 ||
    options.contrast !== 0
  );
}

/** The format a given input is written as under these options. */
export function resolveOutputFormat(
  input: ImageInputFormat,
  options: Pick<ImageOptions, 'format'>,
): ImageEncodeFormat {
  return options.format === 'keep' ? KEEP_AS[input] : options.format;
}

const base: ImageOptions = {
  format: 'keep',
  compress: true,
  quality: 80,
  lossless: false,
  targetBytes: null,
  skipIfNotSmaller: true,
  resize: { mode: 'none' },
  crop: { mode: 'none' },
  keepMetadata: false,
  ...NO_ADJUSTMENTS,
};

export const IMAGE_PRESETS: readonly Preset<ImageOptions>[] = [
  {
    id: 'compress',
    label: 'Compress',
    description: 'Same format and dimensions, smaller files.',
    options: base,
  },
  {
    id: 'convert',
    label: 'Convert',
    description: 'Change the format only, at high quality. Pick the format you need.',
    options: { ...base, format: 'webp', compress: false },
  },
  {
    id: 'web',
    label: 'Web',
    description: 'WebP, longest side 1920 px.',
    options: {
      ...base,
      format: 'webp',
      resize: { mode: 'fit', maxWidth: 1920, maxHeight: 1920 },
    },
  },
  {
    id: 'email',
    label: 'Email',
    description: 'JPEG, longest side 1280 px.',
    options: {
      ...base,
      format: 'jpeg',
      quality: 75,
      resize: { mode: 'fit', maxWidth: 1280, maxHeight: 1280 },
    },
  },
  {
    id: 'max-100kb',
    label: '≤ 100 KB',
    description: 'JPEG no larger than 100 KB, as required by many upload forms.',
    options: {
      ...base,
      format: 'jpeg',
      quality: 90,
      targetBytes: 100 * 1024,
      skipIfNotSmaller: false,
    },
  },
  {
    id: 'lossless',
    label: 'Lossless',
    description: 'No quality loss; re-packs PNG, WebP and AVIF as tightly as possible.',
    options: { ...base, quality: 100, lossless: true },
  },
];

export const imagesManifest: ToolManifest<ImageOptions> = {
  id: 'images',
  title: 'Images',
  mode: 'per-file',
  accepts: IMAGE_INPUT_EXTS,
  optionsSchema: ImageOptionsSchema,
  defaults: base,
  presets: IMAGE_PRESETS,
  outputExt(inputExt, options) {
    if (options.format !== 'keep') return OUTPUT_EXT[options.format];
    const input = inputFormatForExt(inputExt);
    if (!input) return inputExt;
    // A kept format keeps the file's own extension (.jpeg stays .jpeg).
    return KEEP_AS[input] === input ? inputExt : OUTPUT_EXT[KEEP_AS[input]];
  },
  validate(options) {
    const changesNothing =
      options.format === 'keep' &&
      !options.compress &&
      options.resize.mode === 'none' &&
      options.crop.mode === 'none' &&
      !adjustsImage(options) &&
      options.keepMetadata;
    return changesNothing
      ? 'Nothing to do yet: choose a format, turn on compression, or set a resize, crop, turn or adjustment.'
      : null;
  },
};
