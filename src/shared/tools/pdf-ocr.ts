import { z } from 'zod';
import { BUNDLED_LANGUAGE, LANGUAGE_CODE_PATTERN } from '../ocr-languages';
import type { ToolManifest } from './types';

/** Images the tool reads, besides PDFs: what sharp and the app's own decoders open cheaply. */
export const OCR_IMAGE_EXTS = [
  '.jpg',
  '.jpeg',
  '.jpe',
  '.jfif',
  '.png',
  '.tif',
  '.tiff',
  '.webp',
  '.gif',
  '.avif',
  '.heic',
  '.heif',
  '.hif',
  '.bmp',
  '.dib',
] as const;

/** At most this many languages are read at once: each one slows reading down. */
export const MAX_OCR_LANGUAGES = 4;

export const PdfOcrOptionsSchema = z.strictObject({
  /** Tesseract codes, the main language first ("eng", then "deu"). */
  languages: z
    .array(z.string().regex(LANGUAGE_CODE_PATTERN))
    .min(1)
    .max(MAX_OCR_LANGUAGES)
    .refine((codes) => new Set(codes).size === codes.length, 'A language is listed twice.'),
});

export type PdfOcrOptions = z.infer<typeof PdfOcrOptionsSchema>;

// ── Limits ─────────────────────────────────────────────────────────────────
// The files are untrusted, and reading text is slow and memory-hungry. These
// keep one file from taking hours, or more memory than a computer has.

/** A larger file is not read: the whole PDF is held in memory while its text is added. */
export const MAX_OCR_INPUT_BYTES = 300 * 1024 * 1024;
/** At most this many pages of one file are read; a larger file is refused. */
export const MAX_OCR_PAGES = 2_000;
/** Pages are drawn at this many pixels per inch for reading: what Tesseract reads best. */
export const OCR_DPI = 300;
/** A page or image is read at most this large; a larger one is read smaller. A4 at 300 DPI is 8.7 million. */
export const MAX_OCR_PIXELS = 40_000_000;
/** An image larger than this is not read at all: decoding it would take too much memory. */
export const MAX_OCR_IMAGE_PIXELS = 250_000_000;
/** A page with at least this many characters of text (spaces aside) already has text, and is left alone. */
export const MIN_TEXT_CHARS = 20;

/** True when a page's text, as a reader finds it, means the page already has text. */
export function hasText(text: string): boolean {
  let count = 0;
  for (const char of text) {
    if (!/\s/u.test(char) && ++count >= MIN_TEXT_CHARS) return true;
  }
  return false;
}

/**
 * The size to draw a page of `widthPt` × `heightPt` points at for reading:
 * OCR_DPI, scaled by the page's user unit, made smaller to stay under
 * MAX_OCR_PIXELS. `dpi` is the resolution the page is then actually read at.
 */
export function ocrRenderSize(
  widthPt: number,
  heightPt: number,
  userUnit = 1,
): { width: number; height: number; dpi: number } {
  const unit = Number.isFinite(userUnit) && userUnit > 0 ? userUnit : 1;
  const inches = (points: number): number =>
    ((Number.isFinite(points) && points > 0 ? points : 1) * unit) / 72;
  let dpi = OCR_DPI;
  const pixels = inches(widthPt) * inches(heightPt) * dpi * dpi;
  if (pixels > MAX_OCR_PIXELS) dpi *= Math.sqrt(MAX_OCR_PIXELS / pixels);
  return {
    width: Math.max(1, Math.floor(inches(widthPt) * dpi)),
    height: Math.max(1, Math.floor(inches(heightPt) * dpi)),
    dpi,
  };
}

// ── Manifest ───────────────────────────────────────────────────────────────

export const pdfOcrManifest: ToolManifest<PdfOcrOptions> = {
  id: 'pdf-ocr',
  title: 'Make searchable',
  mode: 'per-file',
  accepts: ['.pdf', ...OCR_IMAGE_EXTS],
  optionsSchema: PdfOcrOptionsSchema,
  defaults: { languages: [BUNDLED_LANGUAGE] },
  presets: [],
  outputExt: () => '.pdf',
  usesData: ['tessdata'],
  // Each file is read in a Tesseract of its own, which takes one core and
  // about 130 MB. Three at once read about 2.6 times as fast as one; a
  // fourth adds little, and leaves the computer less to work with meanwhile.
  maxConcurrent: 3,
};
