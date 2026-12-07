import { mkdir, readFile, rename, rm, stat } from 'node:fs/promises';
import { basename, dirname, extname, join } from 'node:path';
import type { Outcome, SingleTask } from '@shared/engine-protocol';
import { folderPathFor, partialPathFor } from '@shared/output-rules';
import {
  anyCleanup,
  NOTHING_TO_GUARD,
  nothingToDo,
  SPREADSHEET_LIMITS,
  SpreadsheetOptionsSchema,
  type SpreadsheetOptions,
} from '@shared/tools/spreadsheets';
import type { JobContext } from '../../context';
import { writeFileAtomic } from '../../lib/atomic';
import { throwIfAborted } from '../../lib/errors';
import type { Sheet } from './cells';
import { addCounts, cleanSheet, noCleanup, type CleanupCounts } from './cleanup';
import { decodeText, detectDelimiter, parseCsv, TooManyCells } from './csv-read';
import { count, isRefusal, NOT_TEXT, TOO_LARGE, type Refusal } from './refusals';
import { readWorkbook } from './workbook-read';
import {
  buildWorkbook,
  csvFileNames,
  extentOf,
  formulaLikeCells,
  hasContent,
  withinArea,
  writeCsv,
  type Extent,
} from './write';

interface Source {
  sheets: Sheet[];
  /** Every cell is text from a CSV, to be typed if it becomes a workbook. */
  fromText: boolean;
  notes: string[];
}

const plural = (n: number, one: string, many: string): string =>
  `${count(n)} ${n === 1 ? one : many}`;

/** A CSV's single sheet, named after the file. */
function readText(bytes: Uint8Array, name: string): Source | Refusal {
  const decoded = decodeText(bytes);
  if (!decoded) return NOT_TEXT;
  const { delimiter, text } = detectDelimiter(decoded.text);
  let rows;
  try {
    rows = parseCsv(text, delimiter, SPREADSHEET_LIMITS.cells);
  } catch (error) {
    if (error instanceof TooManyCells) return TOO_LARGE.cells;
    throw error;
  }
  const notes = decoded.encoding === 'windows-1252' ? ['Not UTF-8, so read as Windows-1252.'] : [];
  return { sheets: [{ name, hidden: 0, rows }], fromText: true, notes };
}

async function readSource(
  task: SingleTask,
  ext: string,
  ctx: JobContext,
): Promise<Source | Refusal> {
  const bytes = await readFile(task.inputPath);
  throwIfAborted(ctx.signal);
  const stem = basename(task.inputPath, extname(task.inputPath));
  if (ext === '.csv') return readText(bytes, stem);
  const read = await readWorkbook(bytes, ext, ctx.signal);
  if (isRefusal(read)) return read;
  if (read.kind === 'workbook') return { sheets: read.sheets, fromText: false, notes: [] };
  const text = readText(bytes, stem);
  if (isRefusal(text)) return text;
  text.notes.unshift('Really a text file, so read as a CSV.');
  return text;
}

/** What the ticked cleanups did, in a sentence or two. */
function cleanupNotes(options: SpreadsheetOptions, counts: CleanupCounts): string[] {
  const notes: string[] = [];
  if (options.trimSpaces) {
    notes.push(
      counts.trimmed > 0
        ? `Trimmed spaces in ${plural(counts.trimmed, 'cell', 'cells')}.`
        : 'No spaces to trim.',
    );
  }
  const removed: string[] = [];
  const none: string[] = [];
  if (options.dropBlankRows) {
    if (counts.blankRows > 0) removed.push(plural(counts.blankRows, 'blank row', 'blank rows'));
    else none.push('blank rows');
  }
  if (options.removeDuplicates) {
    if (counts.duplicates > 0) removed.push(plural(counts.duplicates, 'duplicate', 'duplicates'));
    else none.push('duplicates');
  }
  if (removed.length > 0) notes.push(`Removed ${removed.join(' and ')}.`);
  if (none.length > 0) notes.push(`No ${none.join(' or ')} found.`);
  return notes;
}

/**
 * Converts one spreadsheet, and cleans it up on the way when asked: a
 * workbook (.xlsx, .xlsm, .xls) or a CSV becomes a CSV or a values-only
 * .xlsx. A workbook with several sheets that hold something becomes a folder
 * of CSV files, one per sheet. Everything is written beside its final name
 * and renamed into place only when complete.
 */
export async function processSpreadsheet(task: SingleTask, ctx: JobContext): Promise<Outcome> {
  const options = SpreadsheetOptionsSchema.parse(task.options);
  const ext = extname(task.inputPath).toLowerCase();
  const nothing = nothingToDo(ext, options);
  if (nothing !== null) return { status: 'skipped', code: 'nothing-to-do', detail: nothing };

  if ((await stat(task.inputPath)).size > SPREADSHEET_LIMITS.inputBytes) return TOO_LARGE.input;
  ctx.progress(task.jobId, 0.02);
  const source = await readSource(task, ext, ctx);
  if (isRefusal(source)) return source;
  throwIfAborted(ctx.signal);
  ctx.progress(task.jobId, 0.4);

  let counts = noCleanup();
  for (const sheet of source.sheets) counts = addCounts(counts, cleanSheet(sheet, options));
  const extents = source.sheets.map(extentOf);
  if (!extents.some(hasContent)) {
    return {
      status: 'skipped',
      code: 'empty',
      detail:
        counts.trimmed > 0
          ? 'Holds nothing but spaces.'
          : source.fromText
            ? 'Holds nothing.'
            : 'No sheet holds anything.',
    };
  }
  // A CSV kept as CSV with no cleanup ticked is written again only to guard formulas.
  if (
    ext === '.csv' &&
    options.format === 'csv' &&
    !anyCleanup(options) &&
    !source.sheets.some((sheet) => formulaLikeCells(sheet) > 0)
  ) {
    return { status: 'skipped', code: 'nothing-to-do', detail: NOTHING_TO_GUARD };
  }
  throwIfAborted(ctx.signal);
  ctx.progress(task.jobId, 0.5);

  const notes = [...source.notes];
  let written: { outputBytes: number; outputPath?: string };
  if (options.format === 'csv') {
    const targets = source.sheets
      .map((sheet, i) => ({ sheet, extent: extents[i]! }))
      .filter(({ extent }) => hasContent(extent));
    const crowded = targets.find(({ extent }) => !withinArea(extent));
    if (crowded) return TOO_LARGE.area(crowded.sheet.name);
    const { guarded, ...output } = await writeCsvOutput(task, targets, options.guardFormulas, ctx);
    written = output;
    if (source.fromText) {
      notes.unshift(`${plural(targets[0]!.extent.rows, 'row', 'rows')}.`);
    } else {
      notes.unshift(`${plural(targets.length, 'sheet', 'sheets')}.`);
      const hidden = targets.filter(({ sheet }) => sheet.hidden !== 0).length;
      if (hidden > 0) notes.push(`Includes ${plural(hidden, 'hidden sheet', 'hidden sheets')}.`);
    }
    if (guarded > 0) {
      notes.push(
        `Put an apostrophe before ${plural(guarded, 'cell', 'cells')} that began like a formula, so a spreadsheet program shows ${guarded === 1 ? 'it' : 'them'} instead of running ${guarded === 1 ? 'it' : 'them'}.`,
      );
    }
  } else {
    const built = buildWorkbook(source.sheets, source.fromText, ctx.signal);
    if (isRefusal(built)) return built;
    ctx.progress(task.jobId, 0.9);
    await writeFileAtomic(task.outputPath, built.bytes);
    written = { outputBytes: built.bytes.length };
    notes.unshift(
      source.fromText
        ? `${plural(extents[0]!.rows, 'row', 'rows')}.`
        : `${plural(source.sheets.length, 'sheet', 'sheets')}.`,
    );
    if (built.keptAsText > 0) {
      notes.push(
        `Kept ${plural(built.keptAsText, 'number-like value', 'number-like values')} as text (leading zeros, or more digits than a number keeps).`,
      );
    }
  }
  notes.push(...cleanupNotes(options, counts));
  ctx.progress(task.jobId, 1);
  return { status: 'done', ...written, detail: notes.join(' ') };
}

/**
 * One sheet: a CSV file at the planned path. Several: a folder named like it
 * without the extension, one CSV per sheet. Either is written at the partial
 * path first, which the main process also removes if this process is stopped.
 */
async function writeCsvOutput(
  task: SingleTask,
  targets: { sheet: Sheet; extent: Extent }[],
  guard: boolean,
  ctx: JobContext,
): Promise<{ outputBytes: number; outputPath?: string; guarded: number }> {
  const partial = partialPathFor(task.outputPath);
  await mkdir(dirname(task.outputPath), { recursive: true });
  await rm(partial, { recursive: true, force: true });
  const totalRows = targets.reduce((sum, { extent }) => sum + extent.rows, 0);
  let rowsDone = 0;
  const progressFor =
    (rows: number) =>
    (fraction: number): void =>
      ctx.progress(task.jobId, 0.5 + (0.5 * (rowsDone + rows * fraction)) / totalRows);

  try {
    if (targets.length === 1) {
      const { sheet, extent } = targets[0]!;
      const csv = await writeCsv(
        partial,
        sheet,
        extent,
        guard,
        ctx.signal,
        progressFor(extent.rows),
      );
      await rename(partial, task.outputPath);
      return { outputBytes: csv.bytes, guarded: csv.guarded };
    }
    await mkdir(partial);
    const names = csvFileNames(targets.map(({ sheet }) => sheet.name));
    let bytes = 0;
    let guarded = 0;
    for (const [i, { sheet, extent }] of targets.entries()) {
      throwIfAborted(ctx.signal);
      const csv = await writeCsv(
        join(partial, names[i]!),
        sheet,
        extent,
        guard,
        ctx.signal,
        progressFor(extent.rows),
      );
      bytes += csv.bytes;
      guarded += csv.guarded;
      rowsDone += extent.rows;
    }
    const folder = folderPathFor(task.outputPath);
    await rename(partial, folder);
    return { outputBytes: bytes, outputPath: folder, guarded };
  } catch (error) {
    await rm(partial, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
}
