import { z } from 'zod';
import type { ToolManifest } from './types';

/** Workbooks the tool reads; `.xlsm` is an `.xlsx` with macros, of which only the values are read. */
export const WORKBOOK_EXTS = ['.xlsx', '.xlsm', '.xls'] as const;
export const SPREADSHEET_INPUT_EXTS: readonly string[] = [...WORKBOOK_EXTS, '.csv'];

export const SPREADSHEET_FORMATS = ['csv', 'xlsx'] as const;
export type SpreadsheetFormat = (typeof SPREADSHEET_FORMATS)[number];

export const SPREADSHEET_FORMAT_LABEL: Record<SpreadsheetFormat, string> = {
  csv: 'CSV',
  xlsx: 'Excel workbook (.xlsx)',
};

export const SpreadsheetOptionsSchema = z.strictObject({
  format: z.enum(SPREADSHEET_FORMATS),
  /** Spaces at either end of text cells, non-breaking ones included. */
  trimSpaces: z.boolean(),
  /** Rows with every cell empty (after trimming, when that is on). */
  dropBlankRows: z.boolean(),
  /** Rows equal in every cell to one above them (after trimming, when that is on). */
  removeDuplicates: z.boolean(),
  /**
   * CSV only: text that a spreadsheet program would run as a formula when it
   * opens the file (starting with = + - @) gets an apostrophe in front.
   */
  guardFormulas: z.boolean(),
});

export type SpreadsheetOptions = z.infer<typeof SpreadsheetOptionsSchema>;

const MB = 1024 * 1024;

/**
 * What the tool reads, so that a file made to exhaust memory is refused
 * before it can. Rows, columns and characters in a cell are Excel's own limits.
 */
export const SPREADSHEET_LIMITS = {
  /** The largest file read. */
  inputBytes: 100 * MB,
  /** The largest .xls read: unlike an .xlsx, nothing else bounds how many cells it holds. */
  xlsBytes: 50 * MB,
  /** The most an .xlsx may unpack to (the parts read, not its pictures). */
  unpackedBytes: 300 * MB,
  /** The most parts an .xlsx may hold; real workbooks hold a few dozen. */
  parts: 10_000,
  /** The most cells holding something, across all of a file's sheets. */
  cells: 5_000_000,
  /** The most cells a sheet is written with, empty ones included (rows × columns). */
  writtenCells: 50_000_000,
  rows: 1_048_576,
  columns: 16_384,
  cellChars: 32_767,
} as const;

export const anyCleanup = (options: SpreadsheetOptions): boolean =>
  options.trimSpaces || options.dropBlankRows || options.removeDuplicates;

/** The format a file of this extension is in, as far as "Save as" goes; null for .xls and .xlsm. */
function formatOf(inputExt: string): SpreadsheetFormat | null {
  switch (inputExt.toLowerCase()) {
    case '.csv':
      return 'csv';
    case '.xlsx':
      return 'xlsx';
    default:
      return null;
  }
}

/**
 * Why a file needs nothing doing, or null: it is in the format asked for
 * already and no cleanup is ticked. An .xlsm saved as .xlsx is a real change
 * (its macros go), and so is an .xls. A CSV kept as CSV with formulas guarded
 * may still need it: only reading it tells (see `NOTHING_TO_GUARD`).
 */
export function nothingToDo(inputExt: string, options: SpreadsheetOptions): string | null {
  if (anyCleanup(options) || formatOf(inputExt) !== options.format) return null;
  if (options.format === 'csv' && options.guardFormulas) return null;
  return options.format === 'csv'
    ? 'Already a CSV file, and no cleanup is ticked.'
    : 'Already an Excel workbook, and no cleanup is ticked.';
}

/** A CSV kept as CSV, read, with nothing in it that could run as a formula. */
export const NOTHING_TO_GUARD =
  'Already a CSV file with nothing that could run as a formula, and no cleanup is ticked.';

export const spreadsheetsManifest: ToolManifest<SpreadsheetOptions> = {
  id: 'spreadsheets',
  title: 'Spreadsheets',
  mode: 'per-file',
  accepts: SPREADSHEET_INPUT_EXTS,
  optionsSchema: SpreadsheetOptionsSchema,
  defaults: {
    format: 'csv',
    trimSpaces: false,
    dropBlankRows: false,
    removeDuplicates: false,
    guardFormulas: true,
  },
  presets: [],
  outputExt: (_inputExt, options) => `.${options.format}`,
  // A workbook's sheets become one CSV each: a folder, once there is more than one.
  outputKind: (options) => (options.format === 'csv' ? 'file-or-folder' : 'file'),
};
