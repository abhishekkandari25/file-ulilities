// What a cell holds once read, from a CSV or a workbook, and how it is written
// back as text. Nothing here depends on the library that reads workbooks.

/** A date or a time, as Excel stores it: days since 1900 (the 1900 date system). */
export interface DateValue {
  readonly kind: 'date';
  readonly serial: number;
  /** An elapsed time ("[h]:mm"), which may run past 24 hours, rather than a moment. */
  readonly duration: boolean;
}

/** An error a formula left behind (#N/A, #DIV/0!…), with Excel's code for it. */
export interface ErrorValue {
  readonly kind: 'error';
  readonly code: number;
  readonly text: string;
}

/** One cell: null when empty. Text is never '' (that is empty). */
export type Cell = string | number | boolean | DateValue | ErrorValue | null;

/** One row from column A; missing cells (holes, or past the end) are empty. */
export type Row = Cell[];

export interface Sheet {
  name: string;
  /** 0 visible, 1 hidden, 2 hidden so that only a program can show it. */
  hidden: 0 | 1 | 2;
  /** From row 1; a missing row is empty. */
  rows: Array<Row | undefined>;
}

/** Excel's error codes and their text. */
export const ERROR_TEXT: Readonly<Record<number, string>> = {
  0x00: '#NULL!',
  0x07: '#DIV/0!',
  0x0f: '#VALUE!',
  0x17: '#REF!',
  0x1d: '#NAME?',
  0x24: '#NUM!',
  0x2a: '#N/A',
  0x2b: '#GETTING_DATA',
};

const SECONDS_PER_DAY = 86_400;
const pad = (n: number, width = 2): string => String(n).padStart(width, '0');

/** "14:05:09", or "36:00:00" for an elapsed time of a day and a half. */
function clock(totalSeconds: number): string {
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  return `${pad(hours)}:${pad(minutes)}:${pad(totalSeconds % 60)}`;
}

/** The calendar day of a whole serial number in the 1900 date system, with its leap-year bug. */
function day(days: number): string {
  // Excel counts a 29 February 1900 that never was; its serial is 60.
  if (days === 60) return '1900-02-29';
  const date = new Date(Date.UTC(1899, 11, days < 60 ? 31 : 30) + days * SECONDS_PER_DAY * 1000);
  return `${pad(date.getUTCFullYear(), 4)}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}

/**
 * A date as ISO 8601 text: "2024-03-05", "2024-03-05 14:30:00" when it has a
 * time, "14:30:00" for a time alone, "36:00:00" for an elapsed time. A space,
 * not a "T", sits between date and time, which Excel reads back as a date.
 * Rounded to the second; a serial no calendar holds stays a number.
 */
export function dateText(value: DateValue): string {
  const seconds = Math.round(value.serial * SECONDS_PER_DAY);
  if (!Number.isFinite(seconds) || seconds < 0) return numberText(value.serial);
  if (value.duration) return clock(seconds);
  const days = Math.floor(seconds / SECONDS_PER_DAY);
  const time = seconds - days * SECONDS_PER_DAY;
  if (days === 0) return clock(time);
  // Past 9999-12-31, Excel's last day, it is no date anyone can read.
  if (days > 2_958_465) return numberText(value.serial);
  return time === 0 ? day(days) : `${day(days)} ${clock(time)}`;
}

/** The format a date is given in a workbook this tool writes. */
export function dateFormat(value: DateValue): string {
  if (value.duration) return '[h]:mm:ss';
  const seconds = Math.round(value.serial * SECONDS_PER_DAY);
  const days = Math.floor(seconds / SECONDS_PER_DAY);
  if (days === 0) return 'hh:mm:ss';
  return seconds === days * SECONDS_PER_DAY ? 'yyyy-mm-dd' : 'yyyy-mm-dd hh:mm:ss';
}

/**
 * A number with every digit it holds: the shortest text that reads back as
 * exactly the same number, never rounded to how a sheet displayed it.
 */
export function numberText(value: number): string {
  return Object.is(value, -0) ? '0' : String(value);
}

/** A cell as the text a CSV holds. */
export function cellText(cell: Cell | undefined): string {
  if (cell === null || cell === undefined) return '';
  switch (typeof cell) {
    case 'string':
      return cell;
    case 'number':
      return numberText(cell);
    case 'boolean':
      return cell ? 'TRUE' : 'FALSE';
    default:
      return cell.kind === 'date' ? dateText(cell) : cell.text;
  }
}

// ── Typing text from a CSV ────────────────────────────────────────────────

/** Digits a double always carries exactly. */
const MAX_DIGITS = 15;
/** "12", "-3.5", "0.25": no sign but minus, no leading zero, no exponent, no grouping. */
const PLAIN_NUMBER = /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/;
/** Anything made only of digits, a sign and a point, as an ID or a phone number is. */
const NUMBER_LIKE = /^[-+]?\d*\.?\d+$/;

/** Significant digits of a plain number: "0.00120" has 2, "1000" has 4. */
function significantDigits(text: string): number {
  const unsigned = text.startsWith('-') ? text.slice(1) : text;
  const point = unsigned.indexOf('.');
  let digits =
    point < 0 ? unsigned : unsigned.slice(0, point) + unsigned.slice(point + 1).replace(/0+$/, '');
  digits = digits.replace(/^0+/, '');
  return digits.length;
}

export type Typed =
  | { kind: 'number'; value: number }
  /** `numberLike`: it looks like a number, but would lose something as one. */
  | { kind: 'text'; numberLike: boolean };

/**
 * What a CSV field becomes in a workbook. Only text that is plainly a number
 * becomes one. Text stays text when a number would lose something: leading
 * zeros (postcodes, IDs), digits past the 15th (card and phone numbers),
 * a sign, or a meaning that depends on the reader (1,234, 1e5, 50%, dates).
 * Text that starts with "=" is text too: nothing is ever made a formula.
 */
export function typeCsvText(text: string): Typed {
  if (PLAIN_NUMBER.test(text) && significantDigits(text) <= MAX_DIGITS) {
    const value = Number(text);
    // "-0" would read back as 0, and lose its sign.
    if (Number.isFinite(value) && !Object.is(value, -0)) return { kind: 'number', value };
  }
  return { kind: 'text', numberLike: NUMBER_LIKE.test(text) };
}
