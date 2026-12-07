import { open } from 'node:fs/promises';
import * as XLSX from 'xlsx';
import { SPREADSHEET_LIMITS } from '@shared/tools/spreadsheets';
import { throwIfAborted } from '../../lib/errors';
import { cellText, dateFormat, ERROR_TEXT, typeCsvText, type Cell, type Sheet } from './cells';
import { eachCell } from './cleanup';
import { TOO_LARGE, type Refusal } from './refusals';

// Writing sheets back out: as CSV, one file per sheet, or as one workbook
// that holds values and nothing else.

/** The rows and columns a sheet uses, counted from A1. */
export interface Extent {
  rows: number;
  columns: number;
}

export function extentOf(sheet: Sheet): Extent {
  let rows = 0;
  let columns = 0;
  for (let r = 0; r < sheet.rows.length; r += 1) {
    const row = sheet.rows[r];
    if (!row) continue;
    let last = -1;
    eachCell(row, (_cell, column) => {
      last = column;
    });
    if (last < 0) continue;
    rows = r + 1;
    if (last + 1 > columns) columns = last + 1;
  }
  return { rows, columns };
}

export const hasContent = (extent: Extent): boolean => extent.rows > 0;

/** Whether writing the sheet out, empty cells included, stays within what the tool writes. */
export const withinArea = (extent: Extent): boolean =>
  extent.rows * extent.columns <= SPREADSHEET_LIMITS.writtenCells;

// ── CSV ───────────────────────────────────────────────────────────────────

const BOM = '﻿';
const CRLF = '\r\n';
const NEEDS_QUOTES = /[",\r\n]/;
/** Text gathered before it is written out. */
const CHUNK_CHARS = 1 << 20;

/** A field as RFC 4180 has it: quoted when it holds a comma, a quote or a line break. */
function csvField(text: string): string {
  return NEEDS_QUOTES.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/**
 * What a spreadsheet program takes for the start of a formula when it opens
 * a CSV: = + - @, a tab or a carriage return (OWASP's list), and their
 * full-width forms, which some versions of Excel accept too.
 */
const FORMULA_START = /^[=+\-@\t\r＝＋－＠]/;
/** A number written plainly (-5, +1.5, -2e3): read as that number, never run. */
const SIGNED_NUMBER = /^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?$/;
/** Only dashes, as a placeholder or a rule ("-", "---"): nothing in it can run. */
const ONLY_DASHES = /^-+$/;

/** Whether text, written to a CSV as it is, could run as a formula where it is opened. */
export function looksLikeFormula(text: string): boolean {
  return FORMULA_START.test(text) && !SIGNED_NUMBER.test(text) && !ONLY_DASHES.test(text);
}

/** How many text cells of a sheet `looksLikeFormula`. */
export function formulaLikeCells(sheet: Sheet): number {
  let found = 0;
  for (const row of sheet.rows) {
    if (!row) continue;
    eachCell(row, (cell) => {
      if (typeof cell === 'string' && looksLikeFormula(cell)) found += 1;
    });
  }
  return found;
}

export interface WrittenCsv {
  bytes: number;
  /** Text cells given an apostrophe in front, so they show rather than run. */
  guarded: number;
}

/**
 * Writes a sheet as CSV: UTF-8 with a byte-order mark (so Excel reads it as
 * UTF-8), commas, CRLF line ends, every row as wide as the widest, from A1.
 * A first field that reads "sep=…" is quoted, so Excel does not take it for
 * a hint about the separator. With `guard`, text that `looksLikeFormula`
 * gets an apostrophe in front: a spreadsheet program shows it as text
 * instead of running it (a formula in a CSV can fetch from the internet or
 * start a program).
 */
export async function writeCsv(
  path: string,
  sheet: Sheet,
  extent: Extent,
  guard: boolean,
  signal: AbortSignal,
  onProgress?: (fraction: number) => void,
): Promise<WrittenCsv> {
  const handle = await open(path, 'wx');
  let bytes = 0;
  let guarded = 0;
  try {
    let text = BOM;
    const flush = async (): Promise<void> => {
      const buffer = Buffer.from(text, 'utf8');
      text = '';
      let done = 0;
      while (done < buffer.length) {
        const { bytesWritten } = await handle.write(buffer, done, buffer.length - done, null);
        done += bytesWritten;
      }
      bytes += buffer.length;
    };
    const fields: string[] = new Array<string>(extent.columns);
    const emptyLine = ','.repeat(Math.max(0, extent.columns - 1)) + CRLF;
    for (let r = 0; r < extent.rows; r += 1) {
      const row = sheet.rows[r];
      if (!row) {
        text += emptyLine;
      } else {
        for (let c = 0; c < extent.columns; c += 1) {
          const cell = row[c];
          if (guard && typeof cell === 'string' && looksLikeFormula(cell)) {
            guarded += 1;
            fields[c] = csvField(`'${cell}`);
          } else {
            fields[c] = csvField(cellText(cell));
          }
        }
        if (r === 0 && /^sep=/i.test(fields[0] ?? '') && !fields[0]!.startsWith('"')) {
          fields[0] = `"${fields[0]!}"`;
        }
        text += fields.join(',') + CRLF;
      }
      if (text.length >= CHUNK_CHARS) {
        throwIfAborted(signal);
        await flush();
        onProgress?.((r + 1) / extent.rows);
      }
    }
    await flush();
  } finally {
    await handle.close();
  }
  return { bytes, guarded };
}

// ── File and sheet names ──────────────────────────────────────────────────

/** Characters Windows does not allow in a file name, and control characters. */
// eslint-disable-next-line no-control-regex -- control characters are exactly what is removed
const NOT_IN_FILE_NAMES = /[<>:"/\\|?*\u0000-\u001f]/g;
const RESERVED_FILE_NAMES = /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i;

/**
 * File names, one per sheet, for a folder of CSV files: the sheet's name,
 * with what Windows does not allow in a file name replaced by "_", and
 * numbered when two would be the same ("Data (2).csv").
 */
export function csvFileNames(sheetNames: readonly string[]): string[] {
  const taken = new Set<string>();
  return sheetNames.map((sheetName) => {
    let stem = sheetName
      .replace(NOT_IN_FILE_NAMES, '_')
      .trim()
      .replace(/[. ]+$/, '');
    if (stem === '') stem = 'Sheet';
    if (RESERVED_FILE_NAMES.test(stem)) stem = `_${stem}`;
    let name = `${stem}.csv`;
    for (let n = 2; taken.has(name.toLowerCase()); n += 1) name = `${stem} (${n}).csv`;
    taken.add(name.toLowerCase());
    return name;
  });
}

const SHEET_NAME_MAX = 31;
const NOT_IN_SHEET_NAMES = /[[\]:*?/\\]/g;

/**
 * Names Excel accepts for sheets: at most 31 characters, none of []:*?/\,
 * not starting or ending with an apostrophe, never "History", and no two
 * alike whatever their case.
 */
export function sheetNames(wanted: readonly string[]): string[] {
  const taken = new Set<string>();
  return wanted.map((raw, index) => {
    let base = raw
      .replace(NOT_IN_SHEET_NAMES, '_')
      .replace(/^'+|'+$/g, '')
      .trim();
    if (base === '') base = `Sheet${index + 1}`;
    if (base.toLowerCase() === 'history') base = 'History_';
    base = [...base].slice(0, SHEET_NAME_MAX).join('');
    let name = base;
    for (let n = 2; taken.has(name.toLowerCase()); n += 1) {
      const suffix = ` (${n})`;
      name = [...base].slice(0, SHEET_NAME_MAX - suffix.length).join('') + suffix;
    }
    taken.add(name.toLowerCase());
    return name;
  });
}

// ── Excel workbook ────────────────────────────────────────────────────────

/** The latest date Excel shows: 31 December 9999. */
const LAST_SERIAL = 2_958_466;
/** Every empty row in a written sheet shares this one, read-only. */
const EMPTY_ROW: XLSX.CellObject[] = [];

export interface BuiltWorkbook {
  bytes: Uint8Array;
  /** Text from a CSV that looked like a number and was kept as text. */
  keptAsText: number;
}

function toCellObject(
  cell: Cell,
  typeText: boolean,
  counted: { keptAsText: number },
): XLSX.CellObject {
  switch (typeof cell) {
    case 'string': {
      if (!typeText) return { t: 's', v: cell };
      const typed = typeCsvText(cell);
      if (typed.kind === 'number') return { t: 'n', v: typed.value };
      if (typed.numberLike) counted.keptAsText += 1;
      return { t: 's', v: cell };
    }
    case 'number':
      return { t: 'n', v: cell };
    case 'boolean':
      return { t: 'b', v: cell };
    default:
      if (cell === null) return { t: 'z' };
      if (cell.kind === 'date') {
        return cell.serial >= 0 && cell.serial < LAST_SERIAL
          ? { t: 'n', v: cell.serial, z: dateFormat(cell) }
          : { t: 'n', v: cell.serial };
      }
      return ERROR_TEXT[cell.code] !== undefined
        ? { t: 'e', v: cell.code }
        : { t: 's', v: cell.text };
  }
}

/**
 * A workbook of values: text, numbers, true/false, dates (with a plain date
 * format, so they show as dates) and formula errors. No formulas, formatting,
 * charts or macros. With `typeText` (the cells came from a CSV), text that
 * is plainly a number becomes one, and nothing else changes: text starting
 * with "=" stays text. Refused when a sheet is larger than Excel holds.
 */
export function buildWorkbook(
  sheets: readonly Sheet[],
  typeText: boolean,
  signal: AbortSignal,
): BuiltWorkbook | Refusal {
  const counted = { keptAsText: 0 };
  const names = sheetNames(sheets.map((sheet) => sheet.name));
  const workbook = XLSX.utils.book_new();
  const views: { Hidden: 0 | 1 | 2 }[] = [];
  for (const [index, sheet] of sheets.entries()) {
    throwIfAborted(signal);
    const extent = extentOf(sheet);
    if (extent.rows > SPREADSHEET_LIMITS.rows) return TOO_LARGE.rows(sheet.name);
    if (extent.columns > SPREADSHEET_LIMITS.columns) return TOO_LARGE.columns(sheet.name);
    if (!withinArea(extent)) return TOO_LARGE.area(sheet.name);
    // The library reads every row in the sheet's range, A1 included, so none may be missing.
    const data: XLSX.CellObject[][] = extent.rows > 0 ? new Array(extent.rows) : [EMPTY_ROW];
    let tooLong = false;
    for (let r = 0; r < extent.rows; r += 1) {
      const row = sheet.rows[r];
      if (!row) {
        data[r] = EMPTY_ROW;
        continue;
      }
      const out: XLSX.CellObject[] = [];
      eachCell(row, (cell, column) => {
        if (typeof cell === 'string' && cell.length > SPREADSHEET_LIMITS.cellChars) {
          tooLong = true;
          return false;
        }
        out[column] = toCellObject(cell, typeText, counted);
      });
      if (tooLong) return TOO_LARGE.cellChars(sheet.name);
      data[r] = out;
    }
    const worksheet: XLSX.WorkSheet = {
      '!data': data,
      '!ref':
        extent.rows > 0
          ? XLSX.utils.encode_range({
              s: { r: 0, c: 0 },
              e: { r: extent.rows - 1, c: extent.columns - 1 },
            })
          : 'A1',
    };
    XLSX.utils.book_append_sheet(workbook, worksheet, names[index]);
    views.push({ Hidden: sheet.hidden });
  }
  // A workbook needs a sheet that shows.
  if (views.length > 0 && views.every((view) => view.Hidden !== 0)) views[0]!.Hidden = 0;
  workbook.Workbook = { Sheets: views };
  throwIfAborted(signal);
  const written: unknown = XLSX.write(workbook, {
    type: 'buffer',
    bookType: 'xlsx',
    compression: true,
    bookSST: true,
  });
  return { bytes: written as Uint8Array, keptAsText: counted.keptAsText };
}
