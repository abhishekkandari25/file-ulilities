import { copyFile, mkdir, mkdtemp, open, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, extname, join } from 'node:path';
import type { Outcome, SingleTask } from '@shared/engine-protocol';
import { partialPathFor } from '@shared/output-rules';
import {
  OFFICE_TO_PDF_LIMITS,
  OfficeToPdfOptionsSchema,
  officeTimeoutMs,
} from '@shared/tools/office-to-pdf';
import type { JobContext } from '../../context';
import { AbortError, throwIfAborted } from '../../lib/errors';
import type { ExecResult } from '../../lib/exec';
import { openPdf } from '../../lib/pdfium';
import { inspectOfficeFile } from './inspect';
import { convertArgs, RESTART_EXIT_CODE } from './profile';
import { MAX_RESTARTS, profileFor, type RunOffice } from './template';

const ADDON_MISSING: Outcome = {
  status: 'failed',
  code: 'addon-missing',
  detail: 'Needs the LibreOffice add-on. Install it on the Add-Ons page, then try again.',
};

const UNAVAILABLE: Outcome = {
  status: 'failed',
  code: 'addon-missing',
  detail:
    'LibreOffice could not be started: it may have been moved or uninstalled. Check it on the Add-Ons page.',
};

const UNREADABLE: Outcome = {
  status: 'failed',
  code: 'read-error',
  detail:
    'LibreOffice could not read this file. It may be damaged, or not really a Word, PowerPoint or OpenDocument file.',
};

const crashed = (detail: string): Outcome => ({ status: 'failed', code: 'engine-crashed', detail });

/** LibreOffice could not be started at all (as opposed to failing on a file). */
class Unavailable extends Error {}

/** The time allowed for a file ran out (as opposed to the user cancelling). */
class TimedOut extends Error {}

const minutes = (ms: number): string => {
  const count = Math.round(ms / 60_000);
  return count === 1 ? '1 minute' : `${count} minutes`;
};

const pagesNote = (count: number): string => (count === 1 ? '1 page.' : `${count} pages.`);

/** The number of pages of a finished PDF; null when it cannot be told; 'damaged' when it does not open. */
async function pagesOf(pdf: string, signal: AbortSignal): Promise<number | null | 'damaged'> {
  let opened;
  try {
    opened = await openPdf(pdf, { maxBytes: Number.MAX_SAFE_INTEGER, signal });
  } catch (error) {
    if (signal.aborted) throw error;
    // PDFium itself could not be loaded: the PDF is not the problem.
    return null;
  }
  if (opened.kind !== 'ok') return opened.kind === 'unreadable' ? 'damaged' : null;
  try {
    return opened.doc.pageCount;
  } finally {
    opened.doc.close();
  }
}

/** Whether a file starts as every PDF does. */
async function looksLikePdf(path: string): Promise<boolean> {
  const handle = await open(path, 'r');
  try {
    const head = Buffer.alloc(5);
    const { bytesRead } = await handle.read(head, 0, 5, 0);
    return bytesRead === 5 && head.toString('latin1') === '%PDF-';
  } finally {
    await handle.close();
  }
}

/** Moves a file, copying it when the two places are on different drives. */
async function move(from: string, to: string): Promise<void> {
  try {
    await rename(from, to);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error;
    await copyFile(from, to);
    await rm(from, { force: true });
  }
}

/**
 * Turns one Word, PowerPoint, RTF or OpenDocument file into a PDF with the
 * user's own LibreOffice.
 *
 * The file is looked at first (see `inspect.ts`): one with a password, or that
 * links to another computer, is answered without starting LibreOffice. Then
 * LibreOffice converts a private copy of it in a private folder, with a
 * private, throwaway profile (see `profile.ts`), within a time limit. The PDF
 * is found there by the name it must have, checked, and moved beside its final
 * name, then renamed into place only when complete. The private folder goes,
 * whatever happens.
 */
export function convertOfficeFile(task: SingleTask, ctx: JobContext): Promise<Outcome> {
  return convertOfficeFileWith(task, ctx, {});
}

/** `convertOfficeFile`, with another time limit (tests). */
export async function convertOfficeFileWith(
  task: SingleTask,
  ctx: JobContext,
  { timeoutMs }: { timeoutMs?: number },
): Promise<Outcome> {
  OfficeToPdfOptionsSchema.parse(task.options);
  const soffice = ctx.addon('libreoffice')?.soffice;
  if (!soffice) return ADDON_MISSING;
  // Uninstalled or moved since it was chosen: said before any work is done.
  if (!(await stat(soffice).catch(() => null))?.isFile()) return UNAVAILABLE;

  const { size } = await stat(task.inputPath);
  if (size > OFFICE_TO_PDF_LIMITS.inputBytes) {
    return {
      status: 'failed',
      code: 'too-large',
      detail: `Larger than this tool reads (${OFFICE_TO_PDF_LIMITS.inputBytes / (1024 * 1024)} MB).`,
    };
  }
  const inspection = await inspectOfficeFile(task.inputPath, size, ctx.signal);
  if (!inspection.ok) return inspection.outcome;
  throwIfAborted(ctx.signal);
  ctx.progress(task.jobId, 0.05);

  const allowed = timeoutMs ?? officeTimeoutMs(size);
  const deadline = AbortSignal.timeout(allowed);
  const run: RunOffice = async (args) => {
    try {
      return await ctx.exec(soffice, args, { signal: deadline });
    } catch (error) {
      if (ctx.signal.aborted) throw error;
      if (deadline.aborted) throw new TimedOut();
      if (error instanceof AbortError) throw error;
      // It did not start: missing, not a program, not allowed to run.
      throw new Unavailable();
    }
  };

  const work = await mkdtemp(join(tmpdir(), 'fu-office-'));
  const partial = partialPathFor(task.outputPath);
  try {
    const { profile, javaSettings } = await profileFor(soffice, work, run);
    const inDir = join(work, 'in');
    const outDir = join(work, 'out');
    await mkdir(inDir);
    await mkdir(outDir);
    // A copy under a plain name: LibreOffice's lock files and anything else it
    // writes beside its input stay in the private folder, and the PDF has a
    // name known in advance. The extension stays: it helps LibreOffice tell
    // a template from a document.
    const input = join(inDir, `document${extname(task.inputPath).toLowerCase()}`);
    if (inspection.content) await writeFile(input, inspection.content);
    else await copyFile(task.inputPath, input);

    const args = convertArgs({ profile, javaSettings, outDir, input });
    let result: ExecResult | null = null;
    for (let attempt = 0; attempt < MAX_RESTARTS; attempt += 1) {
      result = await run(args);
      if (result.code !== RESTART_EXIT_CODE) break;
    }
    // A file LibreOffice cannot open: 7.x says so and exits with 0, 26.8 with 1.
    if (result && /could not be loaded/i.test(`${result.stderr}\n${result.stdout}`)) {
      return UNREADABLE;
    }
    if (result?.code !== 0) {
      return crashed(
        result?.code === RESTART_EXIT_CODE
          ? 'LibreOffice kept asking to be restarted, so the file was not converted.'
          : `LibreOffice stopped unexpectedly on this file${result?.code === null ? '' : ` (exit code ${result?.code})`}. The file may be damaged.`,
      );
    }

    // Only the name it must have is looked for: nothing else LibreOffice
    // might have written is ever taken.
    const pdf = join(outDir, 'document.pdf');
    const written = await stat(pdf).catch(() => null);
    if (!written?.isFile()) return crashed('LibreOffice finished without writing a PDF.');
    if (written.size === 0) return crashed('LibreOffice wrote an empty PDF.');
    if (!(await looksLikePdf(pdf)))
      return crashed('LibreOffice wrote something that is not a PDF.');
    const pages = await pagesOf(pdf, ctx.signal);
    if (pages === 'damaged') return crashed('LibreOffice wrote a damaged PDF.');
    throwIfAborted(ctx.signal);

    await mkdir(dirname(task.outputPath), { recursive: true });
    await move(pdf, partial);
    await rename(partial, task.outputPath);
    ctx.progress(task.jobId, 1);
    return {
      status: 'done',
      outputBytes: written.size,
      ...(pages === null ? {} : { detail: pagesNote(pages) }),
    };
  } catch (error) {
    await rm(partial, { force: true }).catch(() => undefined);
    if (error instanceof TimedOut) {
      return {
        status: 'failed',
        code: 'error',
        detail: `LibreOffice took longer than ${minutes(allowed)} on this file, so it was stopped. The file may be very large or damaged.`,
      };
    }
    if (error instanceof Unavailable) return UNAVAILABLE;
    throw error;
  } finally {
    // LibreOffice has been stopped by now, but Windows may hold its files a
    // moment longer.
    await rm(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(
      () => undefined,
    );
  }
}
