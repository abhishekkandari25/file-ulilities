import { z } from 'zod';
import { parsePageSelection, resolvePages, type ResolvedPages } from './pdf-pages';
import type { ToolManifest } from './types';

export const PDF_IMAGE_FORMATS = ['png', 'jpeg'] as const;
export type PdfImageFormat = (typeof PDF_IMAGE_FORMATS)[number];

export const PDF_IMAGE_DPIS = [72, 150, 300] as const;
export type PdfImageDpi = (typeof PDF_IMAGE_DPIS)[number];

export const PDF_IMAGE_EXT: Record<PdfImageFormat, string> = { png: '.png', jpeg: '.jpg' };

export const PdfToImagesOptionsSchema = z.strictObject({
  /** PNG keeps every pixel as drawn; JPEG is smaller and loses a little. */
  format: z.enum(PDF_IMAGE_FORMATS),
  /** JPEG only, 1–100. */
  quality: z.number().int().min(1).max(100),
  /** Pixels for every inch of the page. */
  dpi: z.union([z.literal(72), z.literal(150), z.literal(300)]),
  /** Which pages, typed as in PDF Pages ("1-3, 5, 8-last"); blank for every page. */
  pages: z.string().max(500),
});

export type PdfToImagesOptions = z.infer<typeof PdfToImagesOptionsSchema>;

// ── Limits ─────────────────────────────────────────────────────────────────
// The files are untrusted: a page can claim to be a mile wide, a file can
// claim a million pages. These keep one file from exhausting memory or disk.

/** A page larger than this at the chosen resolution is drawn smaller. A4 at 300 dpi is 8.7 million. */
export const MAX_PAGE_PIXELS = 100_000_000;
/** Longest side of an image, in pixels: the most a JPEG can hold. */
export const MAX_IMAGE_SIDE = 65_500;
/** At most this many pages of one file are turned into images in one go. */
export const MAX_PAGES = 10_000;
/**
 * A larger PDF is not opened. Its pages are read from disk as they are drawn,
 * but what PDFium keeps of a file (its index, the objects it has read) grows with it.
 */
export const MAX_INPUT_BYTES = 500 * 1024 * 1024;

/**
 * The pages to draw from a file of `total` pages, in the order asked for:
 * every page for a blank list. Null when the list cannot be read.
 */
export function pagesToDraw(pages: string, total: number): ResolvedPages | null {
  if (pages.trim() === '') {
    return { pages: Array.from({ length: total }, (_, index) => index + 1), missing: null };
  }
  const selection = parsePageSelection(pages);
  return selection.ok ? resolvePages(selection.items, total) : null;
}

/** "page-007": a page's image name in a folder for a file of `total` pages, padded to sort. */
export function pageImageName(page: number, total: number, format: PdfImageFormat): string {
  return `page-${String(page).padStart(String(total).length, '0')}${PDF_IMAGE_EXT[format]}`;
}

export interface ImageSize {
  width: number;
  height: number;
  /** The resolution the page is drawn at: lower than asked when it had to be made smaller. */
  dpi: number;
  /** True when the page was too large for the resolution asked for. */
  reduced: boolean;
}

/**
 * The size of the image of a page `widthPt` × `heightPt` points (1/72 inch)
 * at `dpi`, made smaller when it would exceed the limits above.
 */
export function imageSizeFor(widthPt: number, heightPt: number, dpi: number): ImageSize {
  const pixels = (points: number, at: number): number =>
    Math.max(1, Math.round((Number.isFinite(points) && points > 0 ? points : 1) * (at / 72)));
  let width = pixels(widthPt, dpi);
  let height = pixels(heightPt, dpi);
  const scale = Math.min(
    1,
    Math.sqrt(MAX_PAGE_PIXELS / (width * height)),
    MAX_IMAGE_SIDE / Math.max(width, height),
  );
  if (scale >= 1) return { width, height, dpi, reduced: false };
  width = Math.max(1, Math.floor(width * scale));
  height = Math.max(1, Math.floor(height * scale));
  return { width, height, dpi: Math.max(1, Math.floor(dpi * scale)), reduced: true };
}

// ── Manifest ───────────────────────────────────────────────────────────────

export const pdfToImagesManifest: ToolManifest<PdfToImagesOptions> = {
  id: 'pdf-to-images',
  title: 'PDF to Images',
  mode: 'per-file',
  accepts: ['.pdf'],
  optionsSchema: PdfToImagesOptionsSchema,
  defaults: { format: 'png', quality: 85, dpi: 150, pages: '' },
  presets: [],
  outputExt: (_inputExt, options) => PDF_IMAGE_EXT[options.format],
  // One page gives one image; several give a folder of them, named the same
  // way without the extension. Only the file can tell which.
  outputKind: () => 'file-or-folder',
  validate: (options) => {
    if (options.pages.trim() === '') return null;
    const selection = parsePageSelection(options.pages);
    return selection.ok ? null : selection.error;
  },
};
