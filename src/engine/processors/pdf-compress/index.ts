import { mkdir, rename, rm, stat } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { Outcome, SingleTask } from '@shared/engine-protocol';
import { partialPathFor } from '@shared/output-rules';
import { PdfCompressOptionsSchema } from '@shared/tools/pdf-compress';
import type { JobContext } from '../../context';
import { throwIfAborted } from '../../lib/errors';
import { inspectPdf } from './inspect';
import { repackPdf } from './repack';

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

/**
 * Writes a smaller copy of a PDF, or nothing at all: a result that is not
 * smaller than the original is never kept.
 */
export async function compressPdfFile(task: SingleTask, ctx: JobContext): Promise<Outcome> {
  const { level } = PdfCompressOptionsSchema.parse(task.options);
  const qpdf = ctx.binary('qpdf');
  if (!qpdf) return ENGINE_MISSING;

  const info = await inspectPdf(qpdf, task.inputPath, ctx);
  if (info.kind === 'unreadable') return DAMAGED;
  if (info.kind === 'locked') {
    return {
      status: 'skipped',
      code: 'password-protected',
      detail: 'Password-protected. Unlock it first, then compress the unlocked copy.',
    };
  }
  if (info.signed) {
    return {
      status: 'skipped',
      code: 'signed',
      detail: 'Digitally signed. Compressing it would invalidate the signature.',
    };
  }
  ctx.progress(task.jobId, 0.1);

  const inputBytes = (await stat(task.inputPath)).size;
  const partial = partialPathFor(task.outputPath);
  await mkdir(dirname(task.outputPath), { recursive: true });

  try {
    if (level !== 'light') {
      return {
        status: 'failed',
        code: 'unsupported',
        detail: 'Medium and Aggressive are not available yet. Use Light for now.',
      };
    }

    throwIfAborted(ctx.signal);
    if (!(await repackPdf(qpdf, task.inputPath, partial, ctx))) {
      await rm(partial, { force: true });
      return DAMAGED;
    }

    const outputBytes = (await stat(partial)).size;
    if (outputBytes >= inputBytes) {
      await rm(partial, { force: true });
      return {
        status: 'skipped',
        code: 'not-smaller',
        detail: 'Already compact. This level could not make it smaller.',
      };
    }
    await rename(partial, task.outputPath);
    ctx.progress(task.jobId, 1);
    return { status: 'done', outputBytes };
  } catch (error) {
    await rm(partial, { force: true }).catch(() => undefined);
    throw error;
  }
}
