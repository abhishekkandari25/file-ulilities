import { BUNDLED_LANGUAGE } from '../ocr-languages';
import { OCR_IMAGE_EXTS, PdfOcrOptionsSchema, type PdfOcrOptions } from './pdf-ocr';
import type { ToolManifest } from './types';

/**
 * The languages pictures of text are read in. Text a PDF already has is taken
 * as it is, whatever its language.
 */
export const ExtractTextOptionsSchema = PdfOcrOptionsSchema;
export type ExtractTextOptions = PdfOcrOptions;

/** Between one page's text and the next: an empty line. */
export const PAGE_BREAK = '\n\n';

/**
 * A page's text as it is saved: line ends made alike, the spaces at the end
 * of lines and the empty lines around the page dropped.
 */
export function tidyPageText(text: string): string {
  return text
    .replace(/\r\n?|[\u2028\u2029\f]/g, '\n')
    .replace(/[ \t\u00a0]+$/gm, '')
    .replace(/^\n+|\n+$/g, '');
}

export const extractTextManifest: ToolManifest<ExtractTextOptions> = {
  id: 'extract-text',
  title: 'Extract text',
  mode: 'per-file',
  accepts: ['.pdf', ...OCR_IMAGE_EXTS],
  optionsSchema: ExtractTextOptionsSchema,
  defaults: { languages: [BUNDLED_LANGUAGE] },
  presets: [],
  outputExt: () => '.txt',
  usesData: ['tessdata'],
  // Pages that are pictures are read by Tesseract, as in Make searchable.
  maxConcurrent: 3,
};
