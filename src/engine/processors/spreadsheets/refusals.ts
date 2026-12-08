import type { Outcome } from '@shared/engine-protocol';
import { SPREADSHEET_LIMITS } from '@shared/tools/spreadsheets';

/** Why a file was left alone, or could not be read. Nothing is written for any of them. */
export type Refusal = Exclude<Outcome, { status: 'done' }>;

export const count = (n: number): string => n.toLocaleString('en-US');
const megabytes = (bytes: number): string => `${count(Math.round(bytes / (1024 * 1024)))} MB`;

export const isRefusal = (value: unknown): value is Refusal =>
  typeof value === 'object' &&
  value !== null &&
  'status' in value &&
  (value.status === 'skipped' || value.status === 'failed');

export const DAMAGED_WORKBOOK: Refusal = {
  status: 'failed',
  code: 'read-error',
  detail: 'This file is damaged, or is not really an Excel workbook.',
};

export const NOT_TEXT: Refusal = {
  status: 'failed',
  code: 'read-error',
  detail: 'This file is not text, so it is not really a CSV.',
};

export const LOCKED: Refusal = {
  status: 'skipped',
  code: 'password-protected',
  detail: 'Has a password. Unlock it first.',
};

/**
 * An encrypted .xls. Excel also encrypts an .xls whose sheets are protected,
 * with a published password it opens on its own; this tool reads neither.
 */
export const LOCKED_XLS: Refusal = {
  status: 'skipped',
  code: 'password-protected',
  detail:
    'Encrypted. Unlock it first, or, if Excel opens it without a password, save it there as .xlsx.',
};

export const SIZE_LIE: Refusal = {
  status: 'failed',
  code: 'unsafe',
  detail:
    'Its parts unpack to more than the file says, which is how a “zip bomb” fills memory. Nothing was written.',
};

export const NO_LOOPS: Refusal = {
  status: 'failed',
  code: 'unsafe',
  detail: 'Its parts point back at each other in a loop, which no real workbook does.',
};

const tooLarge = (detail: string): Refusal => ({ status: 'skipped', code: 'too-large', detail });

const SAVE_AS_CSV = 'Save as CSV instead.';

export const TOO_LARGE = {
  input: tooLarge(
    `Larger than ${megabytes(SPREADSHEET_LIMITS.inputBytes)}, more than this tool reads.`,
  ),
  xls: tooLarge(
    `Larger than ${megabytes(SPREADSHEET_LIMITS.xlsBytes)}, more than this tool reads in the older .xls format.`,
  ),
  unpacked: tooLarge(
    `Unpacks to more than ${megabytes(SPREADSHEET_LIMITS.unpackedBytes)}, more than this tool reads.`,
  ),
  parts: tooLarge(
    `Has more than ${count(SPREADSHEET_LIMITS.parts)} parts inside, more than this tool reads.`,
  ),
  cells: tooLarge(
    `Holds more than ${count(SPREADSHEET_LIMITS.cells)} cells, more than this tool reads.`,
  ),
  area: (sheet: string) =>
    tooLarge(
      `“${sheet}” spans more than ${count(SPREADSHEET_LIMITS.writtenCells)} cells from A1, most of them empty, more than this tool writes.`,
    ),
  rows: (sheet: string) =>
    tooLarge(
      `“${sheet}” has more than ${count(SPREADSHEET_LIMITS.rows)} rows, more than an Excel sheet holds. ${SAVE_AS_CSV}`,
    ),
  columns: (sheet: string) =>
    tooLarge(
      `“${sheet}” has more than ${count(SPREADSHEET_LIMITS.columns)} columns, more than an Excel sheet holds. ${SAVE_AS_CSV}`,
    ),
  cellChars: (sheet: string) =>
    tooLarge(
      `A cell in “${sheet}” holds more than ${count(SPREADSHEET_LIMITS.cellChars)} characters, more than Excel holds. ${SAVE_AS_CSV}`,
    ),
};
