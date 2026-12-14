import { z } from 'zod';
import type { ToolManifest } from './types';
import { normalizeWatermarkText, undrawableCharacters, WATERMARK_RGB } from './watermark';

export const NUMBER_ALIGNS = ['left', 'center', 'right'] as const;
export type NumberAlign = (typeof NUMBER_ALIGNS)[number];

export const NUMBER_SIZES = ['small', 'medium', 'large'] as const;
export type NumberSize = (typeof NUMBER_SIZES)[number];

export const NUMBER_COLORS = ['black', 'gray', 'red', 'blue', 'white'] as const;
export type NumberColor = (typeof NUMBER_COLORS)[number];

/** sRGB, 0–255: the watermark's colours. */
export const NUMBER_RGB: Record<NumberColor, readonly [number, number, number]> = WATERMARK_RGB;

/**
 * - `dmy`: 14 December 2026
 * - `mdy`: December 14, 2026
 * - `iso`: 2026-12-14
 */
export const DATE_STYLES = ['dmy', 'mdy', 'iso'] as const;
export type DateStyle = (typeof DATE_STYLES)[number];

/** In characters, as a person counts them, with the words in braces as typed. */
export const MAX_NUMBER_TEXT = 100;
/** The largest number a first page can be given: room for any Bates range. */
export const MAX_START = 99_999_999;
/** `{page}` can be written with up to this many digits. */
export const MAX_DIGITS = 10;

/** What a line can have filled in, written in braces: "Page {page} of {total}". */
export const NUMBER_TOKENS = ['page', 'total', 'date', 'file'] as const;
export type NumberToken = (typeof NUMBER_TOKENS)[number];

export const PdfNumberOptionsSchema = z.strictObject({
  /**
   * The line along the top and the one along the bottom, as typed; either
   * may be empty. Their limits are checked by `numberTextProblem`, so that a
   * line over them is pointed out and can be corrected.
   */
  header: z.string().max(1000),
  headerAlign: z.enum(NUMBER_ALIGNS),
  footer: z.string().max(1000),
  footerAlign: z.enum(NUMBER_ALIGNS),
  /** The number of the first page. */
  start: z.number().int().min(0).max(MAX_START),
  /** `{page}` has at least this many digits, with zeros in front: 6 gives 000001. */
  digits: z.number().int().min(1).max(MAX_DIGITS),
  /** Nothing is drawn on the first page, which is still counted. */
  skipFirst: z.boolean(),
  size: z.enum(NUMBER_SIZES),
  color: z.enum(NUMBER_COLORS),
  dateStyle: z.enum(DATE_STYLES),
});

export type PdfNumberOptions = z.infer<typeof PdfNumberOptionsSchema>;

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const;

/** The day `date` falls on where the computer is, written in `style`. */
export function formatDate(date: Date, style: DateStyle): string {
  const year = date.getFullYear();
  const month = date.getMonth();
  const day = date.getDate();
  switch (style) {
    case 'iso':
      return `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    case 'mdy':
      return `${MONTHS[month]} ${day}, ${year}`;
    case 'dmy':
      return `${day} ${MONTHS[month]} ${year}`;
  }
}

/** A word in braces, whether or not it is one that can be filled in. */
const TOKEN = /\{([^{}]*)\}/g;

const isToken = (name: string): name is NumberToken =>
  (NUMBER_TOKENS as readonly string[]).includes(name);

/** The words in braces a line uses, each once, lower-case; unknown ones included. */
export function tokensOf(template: string): string[] {
  const found = new Set<string>();
  for (const match of template.matchAll(TOKEN)) found.add(match[1]!.trim().toLowerCase());
  return [...found];
}

export interface TokenValues {
  /** The page's number, counted from the first page's. */
  page: number;
  /** The last page's number. */
  total: number;
  /** Already written out (see `formatDate`). */
  date: string;
  /** The file's name without its extension. */
  file: string;
}

/**
 * The line as it is drawn on one page: every known word in braces filled in,
 * anything else left as typed.
 */
export function fillTokens(template: string, values: TokenValues, digits = 1): string {
  const filled = template.replace(TOKEN, (whole: string, raw: string) => {
    const name = raw.trim().toLowerCase();
    switch (name) {
      case 'page':
        return String(values.page).padStart(digits, '0');
      case 'total':
        return String(values.total);
      case 'date':
        return values.date;
      case 'file':
        return values.file;
      default:
        return whole;
    }
  });
  return normalizeWatermarkText(filled);
}

/** The number the last of `pages` pages gets. */
export const lastNumber = (start: number, pages: number): number => start + Math.max(1, pages) - 1;

function lineProblem(line: string, what: 'header' | 'footer'): string | null {
  const text = normalizeWatermarkText(line);
  if (text === '') return null;
  if ([...text].length > MAX_NUMBER_TEXT) {
    return `The ${what} is too long. Use at most ${MAX_NUMBER_TEXT} characters.`;
  }
  const unknown = tokensOf(text).filter((name) => !isToken(name));
  if (unknown.length > 0) {
    return `{${unknown[0]}} in the ${what} is not something that can be filled in. Use {page}, {total}, {date} or {file}.`;
  }
  const missing = undrawableCharacters(text.replace(TOKEN, ''));
  if (missing.length > 0) {
    const shown = missing.slice(0, 5).join(' ');
    const more = missing.length > 5 ? ' and others' : '';
    return `The ${what} cannot show ${shown}${more}. It can use letters of European languages (Latin, Greek and Cyrillic), digits and common symbols.`;
  }
  return null;
}

/** Why these lines cannot be drawn, or null when they can. */
export function numberTextProblem(options: PdfNumberOptions): string | null {
  if (
    normalizeWatermarkText(options.header) === '' &&
    normalizeWatermarkText(options.footer) === ''
  ) {
    return 'Type what the header or the footer should say.';
  }
  return lineProblem(options.header, 'header') ?? lineProblem(options.footer, 'footer');
}

export const PDF_NUMBER_DEFAULTS: PdfNumberOptions = {
  header: '',
  headerAlign: 'center',
  footer: 'Page {page} of {total}',
  footerAlign: 'center',
  start: 1,
  digits: 1,
  skipFirst: false,
  size: 'medium',
  color: 'black',
  dateStyle: 'dmy',
};

export const pdfNumberManifest: ToolManifest<PdfNumberOptions> = {
  id: 'pdf-number',
  title: 'Page numbers',
  mode: 'per-file',
  accepts: ['.pdf'],
  optionsSchema: PdfNumberOptionsSchema,
  defaults: PDF_NUMBER_DEFAULTS,
  presets: [],
  outputExt: () => '.pdf',
  validate: numberTextProblem,
};
