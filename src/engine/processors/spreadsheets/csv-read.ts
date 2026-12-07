import type { Row } from './cells';

// Reading a CSV: which characters its bytes are, which character separates
// its fields, and its records, quoted as RFC 4180 has it (and as leniently as
// Excel reads it).

export type TextEncoding = 'utf-8' | 'utf-16le' | 'utf-16be' | 'windows-1252';

export interface DecodedText {
  text: string;
  encoding: TextEncoding;
}

/** Windows-1252's characters for bytes 0x80 to 0x9F; the five it leaves unused stay as they are. */
const CP1252_C1: Readonly<Record<number, number>> = {
  0x80: 0x20ac,
  0x82: 0x201a,
  0x83: 0x0192,
  0x84: 0x201e,
  0x85: 0x2026,
  0x86: 0x2020,
  0x87: 0x2021,
  0x88: 0x02c6,
  0x89: 0x2030,
  0x8a: 0x0160,
  0x8b: 0x2039,
  0x8c: 0x0152,
  0x8e: 0x017d,
  0x91: 0x2018,
  0x92: 0x2019,
  0x93: 0x201c,
  0x94: 0x201d,
  0x95: 0x2022,
  0x96: 0x2013,
  0x97: 0x2014,
  0x98: 0x02dc,
  0x99: 0x2122,
  0x9a: 0x0161,
  0x9b: 0x203a,
  0x9c: 0x0153,
  0x9e: 0x017e,
  0x9f: 0x0178,
};

const asBuffer = (bytes: Uint8Array): Buffer =>
  Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);

function windows1252(bytes: Uint8Array): string {
  return asBuffer(bytes)
    .toString('latin1')
    .replace(/[\u0080-\u009f]/g, (ch) => String.fromCharCode(CP1252_C1[ch.charCodeAt(0)] ?? 0));
}

function utf16(bytes: Uint8Array, bigEndian: boolean): string {
  const even = bytes.subarray(0, bytes.length - (bytes.length % 2));
  if (!bigEndian) return new TextDecoder('utf-16le').decode(even);
  const swapped = Buffer.from(even);
  swapped.swap16();
  return new TextDecoder('utf-16le').decode(swapped);
}

/**
 * The text of a CSV: UTF-16 when it starts with a byte-order mark saying so,
 * UTF-8 (with or without one) when its bytes are valid UTF-8, Windows-1252
 * otherwise, as older Excel on Windows writes. Null when it holds a NUL
 * character, which no text file does: it is something else named .csv.
 */
export function decodeText(bytes: Uint8Array): DecodedText | null {
  let decoded: DecodedText;
  if (bytes[0] === 0xff && bytes[1] === 0xfe) {
    decoded = { text: utf16(bytes.subarray(2), false), encoding: 'utf-16le' };
  } else if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    decoded = { text: utf16(bytes.subarray(2), true), encoding: 'utf-16be' };
  } else if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    decoded = { text: new TextDecoder('utf-8').decode(bytes.subarray(3)), encoding: 'utf-8' };
  } else {
    try {
      decoded = {
        text: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes),
        encoding: 'utf-8',
      };
    } catch {
      decoded = { text: windows1252(bytes), encoding: 'windows-1252' };
    }
  }
  return decoded.text.includes('\u0000') ? null : decoded;
}

/** More fields than this in one file are refused, to keep memory in bounds. */
export class TooManyCells extends Error {}

/**
 * The records of a CSV, each a list of fields; an empty field is null. Quoted
 * fields may hold the separator, line breaks and doubled quotes. Lenient where
 * Excel is: text after a closing quote is kept, and a quote never closed runs
 * to the end of the file. A line break at the very end ends the last record
 * rather than starting an empty one.
 */
export function parseCsv(text: string, delimiter: string, maxCells: number): Row[] {
  const rows: Row[] = [];
  const n = text.length;
  if (n === 0) return rows;
  const sep = delimiter.charCodeAt(0);
  /** Index of the next separator or line break at or after `from`, or the end. */
  const fieldEnd = (from: number): number => {
    let end = from;
    while (end < n) {
      const c = text.charCodeAt(end);
      if (c === sep || c === 10 || c === 13) break;
      end += 1;
    }
    return end;
  };

  let cells = 0;
  let row: Row = [];
  let i = 0;
  for (;;) {
    let value: string;
    if (text.charCodeAt(i) === 34) {
      let start = i + 1;
      let out = '';
      i = start;
      for (;;) {
        const quote = text.indexOf('"', i);
        if (quote < 0) {
          out += text.slice(start);
          i = n;
          break;
        }
        if (text.charCodeAt(quote + 1) === 34) {
          out += text.slice(start, quote + 1);
          i = quote + 2;
          start = i;
          continue;
        }
        out += text.slice(start, quote);
        i = quote + 1;
        break;
      }
      const end = fieldEnd(i);
      if (end > i) out += text.slice(i, end);
      i = end;
      value = out;
    } else {
      const end = fieldEnd(i);
      value = text.slice(i, end);
      i = end;
    }
    row.push(value === '' ? null : value);
    cells += 1;
    if (cells > maxCells) throw new TooManyCells();

    if (i >= n) {
      rows.push(row);
      return rows;
    }
    if (text.charCodeAt(i) === sep) {
      i += 1;
      continue;
    }
    i += text.charCodeAt(i) === 13 && text.charCodeAt(i + 1) === 10 ? 2 : 1;
    rows.push(row);
    row = [];
    if (i >= n) return rows;
  }
}

export const CANDIDATE_DELIMITERS = [',', ';', '\t'] as const;

/** How much of a file is looked at to tell its separator. */
const SAMPLE_CHARS = 64 * 1024;

export interface Delimited {
  delimiter: string;
  /** The text without Excel's "sep=" line, when it had one. */
  text: string;
}

/** The number of fields each record of `sample` has; blank lines are left out. */
function fieldCounts(sample: string, delimiter: string, whole: boolean): number[] {
  const records = parseCsv(sample, delimiter, Number.POSITIVE_INFINITY);
  // The sample may stop in the middle of the last record.
  if (!whole) records.pop();
  return records
    .filter((record) => record.length > 1 || record[0] !== null)
    .map((record) => record.length);
}

/**
 * The character that separates fields: comma, semicolon (as European Excel
 * writes) or tab, whichever splits the first lines into the same number of
 * fields most consistently. Excel's own hint, a first line "sep=;", wins.
 * Text with one field per line is read with commas.
 */
export function detectDelimiter(text: string): Delimited {
  const firstBreak = text.search(/\r\n|\n|\r/);
  const firstLine = firstBreak < 0 ? text : text.slice(0, firstBreak);
  const hint = /^sep=([^"\r\n])$/i.exec(firstLine);
  if (hint) {
    const rest = firstBreak < 0 ? '' : text.slice(firstBreak);
    return { delimiter: hint[1]!, text: rest.replace(/^(?:\r\n|\n|\r)/, '') };
  }

  const whole = text.length <= SAMPLE_CHARS;
  const sample = whole ? text : text.slice(0, SAMPLE_CHARS);
  let best = { delimiter: ',', consistency: 0, fields: 1 };
  for (const delimiter of CANDIDATE_DELIMITERS) {
    const counts = fieldCounts(sample, delimiter, whole);
    if (counts.length === 0) continue;
    const frequency = new Map<number, number>();
    for (const count of counts) frequency.set(count, (frequency.get(count) ?? 0) + 1);
    let mode = 1;
    let seen = 0;
    for (const [fields, times] of frequency) {
      if (times > seen || (times === seen && fields > mode)) {
        mode = fields;
        seen = times;
      }
    }
    if (mode < 2) continue;
    const consistency = seen / counts.length;
    if (
      consistency > best.consistency ||
      (consistency === best.consistency && mode > best.fields)
    ) {
      best = { delimiter, consistency, fields: mode };
    }
  }
  return { delimiter: best.delimiter, text };
}
