import { crc32 } from 'node:zlib';
import {
  configure,
  ERR_INVALID_UNCOMPRESSED_SIZE,
  Uint8ArrayReader,
  ZipReader,
  type Entry,
} from '@zip.js/zip.js';
import * as XLSX from 'xlsx';
import * as cpexcel from 'xlsx/dist/cpexcel';
import { SPREADSHEET_LIMITS } from '@shared/tools/spreadsheets';
import { throwIfAborted } from '../../lib/errors';
import { ERROR_TEXT, type Cell, type DateValue, type Row, type Sheet } from './cells';
import { checkCompoundFile, isCompoundFile } from './cfb-check';
import {
  DAMAGED_WORKBOOK,
  LOCKED,
  LOCKED_XLS,
  NO_LOOPS,
  SIZE_LIE,
  TOO_LARGE,
  type Refusal,
} from './refusals';

// Reading .xlsx, .xlsm and .xls files with SheetJS, and turning what it reads
// into plain cells. The library itself unpacks a workbook without any limit,
// so a workbook is unpacked here first, with limits, and handed to it with
// nothing left to unpack.

configure({ useWebWorkers: false });
// Older .xls files store text in a Windows code page. The tables travel with
// the app. The library uses only the module's `utils`, which both its ES and
// its CommonJS builds export.
XLSX.set_cptable(cpexcel);

export type WorkbookRead =
  | { kind: 'workbook'; sheets: Sheet[] }
  /** An .xls file that is really text with separators, as some programs write. */
  | { kind: 'text' }
  | Refusal;

const READ_OPTIONS: XLSX.ParsingOptions = {
  type: 'buffer',
  dense: true,
  cellNF: true,
  cellText: false,
  cellFormula: false,
  cellHTML: false,
  cellDates: false,
  cellStyles: false,
  sheetStubs: false,
  bookVBA: false,
  bookDeps: false,
  bookFiles: false,
  bookProps: false,
  WTF: false,
};

/** Days between the 1904 and the 1900 date systems. */
const DAYS_1904 = 1462;

class SizeLie extends Error {}
class TooManyCells extends Error {}

const startsWith = (bytes: Uint8Array, ...signature: number[]): boolean =>
  signature.every((byte, i) => bytes[i] === byte);

export const isZip = (bytes: Uint8Array): boolean =>
  startsWith(bytes, 0x50, 0x4b, 0x03, 0x04) || startsWith(bytes, 0x50, 0x4b, 0x05, 0x06);

/** The first record of a binary .xls written before Excel 97 (BIFF2 to BIFF5). */
const isBiff = (bytes: Uint8Array): boolean =>
  bytes[0] === 0x09 && [0x00, 0x02, 0x04, 0x08].includes(bytes[1] ?? -1);

/** The first character that is not a space, in an ASCII-compatible text. */
function firstCharacter(bytes: Uint8Array): string {
  let i = startsWith(bytes, 0xef, 0xbb, 0xbf) ? 3 : 0;
  while (i < bytes.length && [0x20, 0x09, 0x0a, 0x0d].includes(bytes[i]!)) i += 1;
  return i < bytes.length ? String.fromCharCode(bytes[i]!) : '';
}

/**
 * The sheets of a workbook file, from its bytes. Charts, dialogs and macro
 * sheets are left out; formulas give the values they last showed.
 */
export async function readWorkbook(
  bytes: Uint8Array,
  ext: string,
  signal: AbortSignal,
): Promise<WorkbookRead> {
  if (isZip(bytes)) {
    const repacked = await repack(bytes, signal);
    if (!(repacked instanceof Uint8Array)) return repacked;
    throwIfAborted(signal);
    return parse(repacked);
  }
  if (isCompoundFile(bytes)) {
    // An encrypted .xlsx is a compound file too; the library says so.
    if (bytes.length > SPREADSHEET_LIMITS.xlsBytes) return TOO_LARGE.xls;
    const check = checkCompoundFile(bytes);
    if (check !== 'ok') return check === 'loop' ? NO_LOOPS : DAMAGED_WORKBOOK;
    return parse(bytes);
  }
  if (ext !== '.xls') return DAMAGED_WORKBOOK;
  if (bytes.length > SPREADSHEET_LIMITS.xlsBytes) return TOO_LARGE.xls;
  // Web pages and Excel 2003 XML saved as .xls: the library reads both.
  if (isBiff(bytes) || firstCharacter(bytes) === '<') return parse(bytes);
  return { kind: 'text' };
}

/** The name of the stream an encrypted .xlsx keeps its encryption details in, as stored. */
const ENCRYPTION_INFO = Buffer.from('EncryptionInfo', 'utf16le');

function parse(bytes: Uint8Array): WorkbookRead {
  let workbook: XLSX.WorkBook;
  try {
    workbook = XLSX.read(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), {
      ...READ_OPTIONS,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!/password|encrypt/i.test(message)) return DAMAGED_WORKBOOK;
    // An encrypted .xlsx is a compound file holding an EncryptionInfo stream;
    // an encrypted .xls is still an .xls inside, with no such stream.
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).includes(ENCRYPTION_INFO)
      ? LOCKED
      : LOCKED_XLS;
  }
  try {
    return { kind: 'workbook', sheets: toSheets(workbook) };
  } catch (error) {
    if (error instanceof TooManyCells) return TOO_LARGE.cells;
    throw error;
  }
}

// ── Unpacking, with limits ────────────────────────────────────────────────

/** The parts the library needs: XML, and the relationships between parts. */
const NEEDED_PART = /\.(?:xml|rels)$/i;

const LOCAL_HEADER = 30;
const CENTRAL_HEADER = 46;
const END_RECORD = 22;
/** Names in UTF-8 (general purpose flag bit 11). */
const UTF8_NAMES = 0x0800;
/** 1 January 1980, the earliest date a ZIP holds. */
const DOS_DATE = 0x21;

type FileEntry = Exclude<Entry, { directory: true }>;

/**
 * Unpacks the parts of a workbook the library needs, refusing one that holds
 * too many parts, unpacks to too much, or unpacks to more than it says (a
 * "zip bomb"). Values in its sheets are counted before anything is parsed.
 * Macros, pictures and embedded files are not unpacked: a copy never has
 * them. What is kept goes into a new ZIP that stores its parts as they are,
 * so the library has nothing left to inflate.
 */
async function repack(bytes: Uint8Array, signal: AbortSignal): Promise<Uint8Array | Refusal> {
  const reader = new ZipReader(new Uint8ArrayReader(bytes));
  try {
    let entries: Entry[];
    try {
      entries = await reader.getEntries();
    } catch {
      return DAMAGED_WORKBOOK;
    }
    if (entries.length > SPREADSHEET_LIMITS.parts) return TOO_LARGE.parts;

    const parts: { entry: FileEntry; name: Uint8Array }[] = [];
    const names = new Set<string>();
    let total = 0;
    for (const entry of entries) {
      if (entry.directory || !NEEDED_PART.test(entry.filename)) continue;
      const key = entry.filename.toLowerCase();
      // Two parts with one name would leave it to chance which is read.
      if (names.has(key)) return DAMAGED_WORKBOOK;
      names.add(key);
      if (entry.encrypted || (entry.compressionMethod !== 0 && entry.compressionMethod !== 8)) {
        return DAMAGED_WORKBOOK;
      }
      total += entry.uncompressedSize;
      if (total > SPREADSHEET_LIMITS.unpackedBytes) return TOO_LARGE.unpacked;
      parts.push({ entry, name: new TextEncoder().encode(entry.filename) });
    }
    if (parts.length === 0) return DAMAGED_WORKBOOK;

    const central = parts.reduce((sum, part) => sum + CENTRAL_HEADER + part.name.length, 0);
    const local = parts.reduce((sum, part) => sum + LOCAL_HEADER + part.name.length, 0);
    const out = new Uint8Array(local + total + central + END_RECORD);
    const view = new DataView(out.buffer);
    const offsets: number[] = [];
    const checksums: number[] = [];
    let at = 0;
    let values = 0;
    for (const { entry, name } of parts) {
      throwIfAborted(signal);
      const size = entry.uncompressedSize;
      const data = at + LOCAL_HEADER + name.length;
      let written = 0;
      try {
        await entry.getData(
          new WritableStream<Uint8Array>({
            write(chunk) {
              if (written + chunk.length > size) throw new SizeLie();
              out.set(chunk, data + written);
              written += chunk.length;
            },
          }),
          { signal, checkCrc32: true },
        );
      } catch (error) {
        if (signal.aborted) throw error;
        if (error instanceof SizeLie) return SIZE_LIE;
        if (error instanceof Error && error.message === ERR_INVALID_UNCOMPRESSED_SIZE)
          return SIZE_LIE;
        return DAMAGED_WORKBOOK;
      }
      if (written !== size) return DAMAGED_WORKBOOK;
      const content = out.subarray(data, data + size);
      values += countValues(content);
      if (values > SPREADSHEET_LIMITS.cells) return TOO_LARGE.cells;

      const crc = crc32(content);
      offsets.push(at);
      checksums.push(crc);
      view.setUint32(at, 0x04034b50, true);
      view.setUint16(at + 4, 20, true);
      view.setUint16(at + 6, UTF8_NAMES, true);
      view.setUint16(at + 8, 0, true); // stored
      view.setUint16(at + 10, 0, true);
      view.setUint16(at + 12, DOS_DATE, true);
      view.setUint32(at + 14, crc, true);
      view.setUint32(at + 18, size, true);
      view.setUint32(at + 22, size, true);
      view.setUint16(at + 26, name.length, true);
      view.setUint16(at + 28, 0, true);
      out.set(name, at + LOCAL_HEADER);
      at = data + size;
    }

    const directory = at;
    parts.forEach(({ entry, name }, i) => {
      view.setUint32(at, 0x02014b50, true);
      view.setUint16(at + 4, 20, true);
      view.setUint16(at + 6, 20, true);
      view.setUint16(at + 8, UTF8_NAMES, true);
      view.setUint16(at + 10, 0, true);
      view.setUint16(at + 12, 0, true);
      view.setUint16(at + 14, DOS_DATE, true);
      view.setUint32(at + 16, checksums[i]!, true);
      view.setUint32(at + 20, entry.uncompressedSize, true);
      view.setUint32(at + 24, entry.uncompressedSize, true);
      view.setUint16(at + 28, name.length, true);
      view.setUint32(at + 42, offsets[i]!, true);
      out.set(name, at + CENTRAL_HEADER);
      at += CENTRAL_HEADER + name.length;
    });
    view.setUint32(at, 0x06054b50, true);
    view.setUint16(at + 8, parts.length, true);
    view.setUint16(at + 10, parts.length, true);
    view.setUint32(at + 12, at - directory, true);
    view.setUint32(at + 16, directory, true);
    return out;
  } finally {
    await reader.close().catch(() => undefined);
  }
}

const LT = 0x3c;
const COLON = 0x3a;
/** Bytes that end an element's name: space, tab, line breaks, "/" and ">". */
const NAME_END = new Set([0x20, 0x09, 0x0a, 0x0d, 0x2f, 0x3e]);

/**
 * How many cell values an XML part holds: its <v> and <is> elements, with or
 * without a namespace prefix. It errs on the side of counting too many (a
 * chart's cached values count too), never too few.
 */
export function countValues(xml: Uint8Array): number {
  const buffer = Buffer.from(xml.buffer, xml.byteOffset, xml.byteLength);
  let found = 0;
  for (let i = buffer.indexOf(LT); i >= 0; i = buffer.indexOf(LT, i + 1)) {
    let start = i + 1;
    let end = start;
    while (end < buffer.length && end - start < 64 && !NAME_END.has(buffer[end]!)) {
      if (buffer[end] === COLON) start = end + 1;
      end += 1;
    }
    const length = end - start;
    if (length === 1 && buffer[start] === 0x76)
      found += 1; // v
    else if (length === 2 && buffer[start] === 0x69 && buffer[start + 1] === 0x73) found += 1; // is
  }
  return found;
}

// ── From the library's cells to plain ones ────────────────────────────────

/** Sheets that hold no cells of their own. */
const NOT_GRIDS = new Set(['chart', 'dialog', 'macro']);
/** An elapsed-time format: [h]:mm, [mm]:ss… */
const DURATION_FORMAT = /\[(?:h+|m+|s+)\]/i;
/** Beyond this many slots, a row is walked by the cells it has rather than slot by slot. */
const SPARSE_ROW = 256;

function toSheets(workbook: XLSX.WorkBook): Sheet[] {
  const date1904 = Boolean(workbook.Workbook?.WBProps?.date1904);
  const sheets: Sheet[] = [];
  let cells = 0;
  workbook.SheetNames.forEach((name, index) => {
    const worksheet = workbook.Sheets[name];
    if (!worksheet) return;
    if (NOT_GRIDS.has(String(worksheet['!type'] ?? ''))) return;
    const hidden = workbook.Workbook?.Sheets?.[index]?.Hidden ?? 0;
    const rows = toRows(worksheet, date1904, () => {
      cells += 1;
      if (cells > SPREADSHEET_LIMITS.cells) throw new TooManyCells();
    });
    sheets.push({ name, hidden: hidden === 1 || hidden === 2 ? hidden : 0, rows });
    // Let the library's copy of this sheet go before the next is converted.
    delete workbook.Sheets[name];
  });
  return sheets;
}

function toRows(
  worksheet: XLSX.WorkSheet,
  date1904: boolean,
  counted: () => void,
): Array<Row | undefined> {
  const rows: Array<Row | undefined> = [];
  const put = (r: number, c: number, source: XLSX.CellObject | undefined): void => {
    if (!source) return;
    const cell = toCell(source, date1904);
    if (cell === null) return;
    counted();
    (rows[r] ??= [])[c] = cell;
  };

  const dense = worksheet['!data'];
  if (dense) {
    for (let r = 0; r < dense.length; r += 1) {
      const row = dense[r];
      if (!row) continue;
      if (row.length <= SPARSE_ROW) {
        for (let c = 0; c < row.length; c += 1) put(r, c, row[c]);
      } else {
        for (const key in row) put(r, Number(key), row[Number(key)]);
      }
    }
    return rows;
  }
  for (const key of Object.keys(worksheet)) {
    if (key.startsWith('!')) continue;
    const { r, c } = XLSX.utils.decode_cell(key);
    put(r, c, worksheet[key] as XLSX.CellObject);
  }
  return rows;
}

function numberFormat(cell: XLSX.CellObject): string | null {
  const format: unknown = cell.z;
  if (typeof format === 'string') return format;
  if (typeof format === 'number') {
    const table = XLSX.SSF.get_table() as Record<number, string | undefined>;
    return table[format] ?? null;
  }
  return null;
}

/** A date the library gave as a Date, read in local time as it writes them. */
function serialOf(date: Date): number {
  const utc = Date.UTC(
    date.getFullYear(),
    date.getMonth(),
    date.getDate(),
    date.getHours(),
    date.getMinutes(),
    date.getSeconds(),
  );
  const serial = (utc - Date.UTC(1899, 11, 30)) / 86_400_000;
  // Excel's calendar has a 29 February 1900; days before it sit one lower.
  return serial < 61 ? serial - 1 : serial;
}

function toCell(cell: XLSX.CellObject, date1904: boolean): Cell {
  const value: unknown = cell.v;
  switch (cell.t) {
    case 's':
      if (typeof value === 'string') return value === '' ? null : value;
      return value === undefined || value === null ? null : String(value);
    case 'n': {
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        return typeof value === 'string' && value !== '' ? value : null;
      }
      const format = numberFormat(cell);
      if (format !== null && XLSX.SSF.is_date(format)) {
        const date: DateValue = {
          kind: 'date',
          serial: date1904 ? value + DAYS_1904 : value,
          duration: DURATION_FORMAT.test(format),
        };
        return date;
      }
      return value;
    }
    case 'b':
      return Boolean(value);
    case 'e': {
      const code = typeof value === 'number' ? value : -1;
      return { kind: 'error', code, text: ERROR_TEXT[code] ?? cell.w ?? '#VALUE!' };
    }
    case 'd':
      if (value instanceof Date && !Number.isNaN(value.getTime())) {
        return { kind: 'date', serial: serialOf(value), duration: false };
      }
      return typeof value === 'string' && value !== '' ? value : null;
    default:
      return null;
  }
}
