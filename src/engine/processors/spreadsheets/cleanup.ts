import type { SpreadsheetOptions } from '@shared/tools/spreadsheets';
import type { Cell, Row, Sheet } from './cells';

// The three cleanups, applied to each sheet in this order: spaces are trimmed
// first, so a row of spaces is blank and "a " repeats "a".

export interface CleanupCounts {
  /** Text cells that had spaces at either end. */
  trimmed: number;
  blankRows: number;
  duplicates: number;
}

export const noCleanup = (): CleanupCounts => ({ trimmed: 0, blankRows: 0, duplicates: 0 });

/** Beyond this many slots, a row is walked by the cells it has rather than slot by slot. */
const SPARSE_ROW = 256;

/** Calls `visit` for each cell a row has, in column order. Stops when it returns false. */
export function eachCell(row: Row, visit: (cell: Cell, column: number) => boolean | void): void {
  if (row.length <= SPARSE_ROW) {
    for (let c = 0; c < row.length; c += 1) {
      const cell = row[c];
      if (cell !== null && cell !== undefined && visit(cell, c) === false) return;
    }
    return;
  }
  for (const key in row) {
    const c = Number(key);
    const cell = row[c];
    if (cell !== null && cell !== undefined && visit(cell, c) === false) return;
  }
}

export function isBlankRow(row: Row | undefined): boolean {
  if (!row) return true;
  let blank = true;
  eachCell(row, () => {
    blank = false;
    return false;
  });
  return blank;
}

/** One token per kind of value, so text "1" and the number 1 stay different. */
function token(cell: Cell): string {
  switch (typeof cell) {
    case 'string':
      return `s${cell}`;
    case 'number':
      return `n${cell}`;
    case 'boolean':
      return cell ? 'b1' : 'b0';
    default:
      if (cell === null) return '';
      return cell.kind === 'date' ? `d${cell.serial}${cell.duration ? 'h' : ''}` : `e${cell.code}`;
  }
}

/** The same for two rows exactly when every cell matches; empty cells at the end do not count. */
function rowKey(row: Row): string {
  const parts: Array<number | string> = [];
  eachCell(row, (cell, column) => {
    parts.push(column, token(cell));
  });
  return JSON.stringify(parts);
}

/**
 * Applies the cleanups the options ask for to a sheet, in place, and says
 * what each one did. Blank rows are only ever removed by "drop blank rows":
 * removing duplicates leaves them where they are.
 */
export function cleanSheet(
  sheet: Sheet,
  options: Pick<SpreadsheetOptions, 'trimSpaces' | 'dropBlankRows' | 'removeDuplicates'>,
): CleanupCounts {
  const counts = noCleanup();
  if (options.trimSpaces) {
    for (const row of sheet.rows) {
      if (!row) continue;
      eachCell(row, (cell, column) => {
        if (typeof cell !== 'string') return;
        // trim() takes every kind of space, the no-break space among them.
        const trimmed = cell.trim();
        if (trimmed === cell) return;
        row[column] = trimmed === '' ? null : trimmed;
        counts.trimmed += 1;
      });
    }
  }
  if (!options.dropBlankRows && !options.removeDuplicates) return counts;

  const kept: Array<Row | undefined> = [];
  const seen = new Set<string>();
  for (let r = 0; r < sheet.rows.length; r += 1) {
    const row = sheet.rows[r];
    if (isBlankRow(row)) {
      if (options.dropBlankRows) counts.blankRows += 1;
      else kept.push(row);
      continue;
    }
    if (options.removeDuplicates) {
      const key = rowKey(row!);
      if (seen.has(key)) {
        counts.duplicates += 1;
        continue;
      }
      seen.add(key);
    }
    kept.push(row);
  }
  sheet.rows = kept;
  return counts;
}

export function addCounts(a: CleanupCounts, b: CleanupCounts): CleanupCounts {
  return {
    trimmed: a.trimmed + b.trimmed,
    blankRows: a.blankRows + b.blankRows,
    duplicates: a.duplicates + b.duplicates,
  };
}
