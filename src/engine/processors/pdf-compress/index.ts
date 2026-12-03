import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { Outcome, SingleTask } from '@shared/engine-protocol';
import { partialPathFor } from '@shared/output-rules';
import { PdfCompressOptionsSchema, type PdfCompressLevel } from '@shared/tools/pdf-compress';
import type { JobContext } from '../../context';
import { AbortError, throwIfAborted } from '../../lib/errors';
import { shrinkPictures, type ImageSettings } from './image-pass';
import { inspectPdf } from './inspect';
import { repackPdf } from './repack';

/**
 * What Medium and Aggressive do to pictures. Light does nothing to them.
 * 150 dpi still prints cleanly at normal reading size; 100 dpi is for
 * reading on a screen.
 */
export const IMAGE_SETTINGS: Record<Exclude<PdfCompressLevel, 'light'>, ImageSettings> = {
  medium: { dpi: 150, quality: 72 },
  aggressive: { dpi: 100, quality: 50 },
};

/** The picture pass holds the whole file in memory; beyond this it only re-packs. */
const MAX_BYTES_FOR_PICTURES = 512 * 1024 * 1024;

const ENGINE_MISSING: Outcome = {
  status: 'failed',
  code: 'engine-missing',
  detail: 'A part of the app needed for PDFs is missing. Reinstalling should fix it.',
};
const DAMAGED: Outcome = {
  status: 'failed',
  code: 'read-error',
  detail: 'This file is damaged, or is not really a PDF.',
};

async function pageCount(qpdf: string, file: string, ctx: JobContext): Promise<number | null> {
  const result = await ctx.exec(qpdf, ['--show-npages', file]);
  const pages = Number.parseInt(result.stdout.trim(), 10);
  return (result.code === 0 || result.code === 3) && Number.isFinite(pages) ? pages : null;
}

/**
 * Writes a smaller copy of a PDF, or nothing at all: a result that is not
 * smaller than the original is never kept.
 */
export async function compressPdfFile(task: SingleTask, ctx: JobContext): Promise<Outcome> {
  const { level, includeSigned } = PdfCompressOptionsSchema.parse(task.options);
  const qpdf = ctx.binary('qpdf');
  if (!qpdf) return ENGINE_MISSING;

  const info = await inspectPdf(qpdf, task.inputPath, ctx);
  if (info.kind === 'unreadable') return DAMAGED;
  if (info.kind === 'locked') {
    return {
      status: 'skipped',
      code: 'password-protected',
      detail: 'Has a password. Unlock it first.',
    };
  }
  if (info.signed && !includeSigned) {
    return {
      status: 'skipped',
      code: 'signed',
      detail: 'Compressing would break its signature.',
    };
  }
  if (info.restricted && level !== 'light') {
    // Changing its pictures would mean writing it without its restrictions.
    return {
      status: 'skipped',
      code: 'restricted',
      detail: 'Printing or copying is limited. Unlock it first, or use Light.',
    };
  }
  ctx.progress(task.jobId, 0.05);

  const inputBytes = (await stat(task.inputPath)).size;
  const partial = partialPathFor(task.outputPath);
  const working = `${partial}.pictures`;
  await mkdir(dirname(task.outputPath), { recursive: true });
  const notes: string[] = [];

  try {
    let source = task.inputPath;

    if (level !== 'light') {
      if (inputBytes > MAX_BYTES_FOR_PICTURES) {
        notes.push('Too large for this level, so it was only re-packed.');
      } else {
        try {
          const result = await shrinkPictures(
            await readFile(task.inputPath),
            IMAGE_SETTINGS[level],
            ctx.signal,
            (fraction) => ctx.progress(task.jobId, 0.05 + fraction * 0.8),
          );
          if (result.shrunk > 0) {
            await writeFile(working, result.bytes);
            // Rewriting must never lose a page; if it somehow did, the
            // rewritten file is discarded and the original re-packed instead.
            const before = await pageCount(qpdf, task.inputPath, ctx);
            const after = await pageCount(qpdf, working, ctx);
            if (before !== null && before === after) source = working;
            else notes.push('Its pictures could not be changed safely, so it was only re-packed.');
          }
        } catch (error) {
          if (error instanceof AbortError || ctx.signal.aborted) throw error;
          notes.push('Its pictures could not be read, so it was only re-packed.');
        }
      }
    }

    throwIfAborted(ctx.signal);
    ctx.progress(task.jobId, 0.9);
    let repacked = await repackPdf(qpdf, source, partial, ctx);
    if (!repacked && source !== task.inputPath) {
      // The rewritten file did not survive a re-pack: fall back to the original.
      notes.push('Its pictures could not be changed safely, so it was only re-packed.');
      repacked = await repackPdf(qpdf, task.inputPath, partial, ctx);
    }
    if (!repacked) {
      await rm(partial, { force: true });
      return DAMAGED;
    }

    const outputBytes = (await stat(partial)).size;
    if (outputBytes >= inputBytes) {
      await rm(partial, { force: true });
      return {
        status: 'skipped',
        code: 'not-smaller',
        detail:
          level === 'aggressive'
            ? 'Could not be made smaller. No copy saved.'
            : 'Not smaller at this level. No copy saved.',
      };
    }

    await rename(partial, task.outputPath);
    ctx.progress(task.jobId, 1);
    if (info.signed) notes.unshift('The signature is not valid in this copy.');
    return {
      status: 'done',
      outputBytes,
      ...(notes.length > 0 ? { detail: notes.join(' '), warning: true } : {}),
    };
  } catch (error) {
    await rm(partial, { force: true }).catch(() => undefined);
    throw error;
  } finally {
    await rm(working, { force: true }).catch(() => undefined);
  }
}
