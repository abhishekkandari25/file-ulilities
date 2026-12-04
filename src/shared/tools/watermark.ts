import { z } from 'zod';
import { IMAGE_INPUT_EXTS, inputFormatForExt, KEEP_AS, OUTPUT_EXT } from './images';
import type { ToolManifest } from './types';
import { WATERMARK_CHARSET } from './watermark-charset';

/**
 * - `diagonal`: one line along the page's diagonal, through the middle
 * - `across`: one straight line through the middle
 * - `repeated`: the text again and again over the whole page, diagonally
 * - `top` / `bottom`: one small straight line along that edge
 */
export const WATERMARK_POSITIONS = ['diagonal', 'across', 'repeated', 'top', 'bottom'] as const;
export type WatermarkPosition = (typeof WATERMARK_POSITIONS)[number];

export const WATERMARK_SIZES = ['small', 'medium', 'large'] as const;
export type WatermarkSize = (typeof WATERMARK_SIZES)[number];

export const WATERMARK_COLORS = ['gray', 'black', 'red', 'blue', 'white'] as const;
export type WatermarkColor = (typeof WATERMARK_COLORS)[number];

export const WATERMARK_OPACITIES = ['faint', 'light', 'medium', 'strong'] as const;
export type WatermarkOpacity = (typeof WATERMARK_OPACITIES)[number];

/** sRGB, 0–255. */
export const WATERMARK_RGB: Record<WatermarkColor, readonly [number, number, number]> = {
  gray: [128, 128, 128],
  black: [0, 0, 0],
  red: [211, 47, 47],
  blue: [21, 101, 192],
  white: [255, 255, 255],
};

/** How much of the colour covers what is underneath: 0 none, 1 all. */
export const WATERMARK_ALPHA: Record<WatermarkOpacity, number> = {
  faint: 0.15,
  light: 0.3,
  medium: 0.5,
  strong: 0.8,
};

/** In characters, as a person counts them. */
export const MAX_WATERMARK_TEXT = 100;

export const WatermarkOptionsSchema = z.strictObject({
  /**
   * As typed. The limits on it are checked by `watermarkTextProblem`, so that
   * text over them is pointed out and can be corrected instead of being lost
   * as invalid settings.
   */
  text: z.string().max(10_000),
  position: z.enum(WATERMARK_POSITIONS),
  size: z.enum(WATERMARK_SIZES),
  color: z.enum(WATERMARK_COLORS),
  opacity: z.enum(WATERMARK_OPACITIES),
});

export type WatermarkOptions = z.infer<typeof WatermarkOptionsSchema>;

/** The text as it is drawn: composed accents, one line, no spaces at either end. */
export function normalizeWatermarkText(text: string): string {
  return text
    .normalize('NFC')
    .replace(/[\t\r\n\u2028\u2029]+/g, ' ')
    .trim();
}

function drawable(codePoint: number): boolean {
  let low = 0;
  let high = WATERMARK_CHARSET.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const [from, to] = WATERMARK_CHARSET[middle]!;
    if (codePoint < from) high = middle - 1;
    else if (codePoint > to) low = middle + 1;
    else return true;
  }
  return false;
}

/** The characters of `text` the watermark's font has no letter for, each once. */
export function undrawableCharacters(text: string): string[] {
  const missing = new Set<string>();
  for (const char of normalizeWatermarkText(text)) {
    if (!drawable(char.codePointAt(0)!)) missing.add(char);
  }
  return [...missing];
}

/** Why this text cannot be the watermark, or null when it can. */
export function watermarkTextProblem(text: string): string | null {
  const normalized = normalizeWatermarkText(text);
  if (normalized === '') return 'Type the text of the watermark.';
  if ([...normalized].length > MAX_WATERMARK_TEXT) {
    return `That is too long for a watermark. Use at most ${MAX_WATERMARK_TEXT} characters.`;
  }
  const missing = undrawableCharacters(normalized);
  if (missing.length > 0) {
    const shown = missing.slice(0, 5).join(' ');
    const more = missing.length > 5 ? ' and others' : '';
    return `The watermark cannot show ${shown}${more}. It can use letters of European languages (Latin, Greek and Cyrillic), digits and common symbols.`;
  }
  return null;
}

export const WATERMARK_INPUT_EXTS: readonly string[] = ['.pdf', ...IMAGE_INPUT_EXTS];

export const WATERMARK_DEFAULTS: WatermarkOptions = {
  text: '',
  position: 'diagonal',
  size: 'medium',
  color: 'gray',
  opacity: 'light',
};

export const watermarkManifest: ToolManifest<WatermarkOptions> = {
  id: 'watermark',
  title: 'Watermark',
  mode: 'per-file',
  accepts: WATERMARK_INPUT_EXTS,
  optionsSchema: WatermarkOptionsSchema,
  defaults: WATERMARK_DEFAULTS,
  presets: [],
  outputExt(inputExt) {
    const input = inputFormatForExt(inputExt);
    if (!input) return inputExt;
    // A picture keeps its format, except where that format cannot be
    // written (HEIC, SVG), as in Images.
    return KEEP_AS[input] === input ? inputExt : OUTPUT_EXT[KEEP_AS[input]];
  },
  validate: (options) => watermarkTextProblem(options.text),
};
