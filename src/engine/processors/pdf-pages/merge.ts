import { mkdir, rename, rm, stat } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { AggregateTask, Outcome } from '@shared/engine-protocol';
import { partialPathFor } from '@shared/output-rules';
import { PdfMergeOptionsSchema } from '@shared/tools/pdf-merge';
import type { JobContext } from '../../context';
import { throwIfAborted } from '../../lib/errors';
import { inspectPdf } from '../pdf-compress/inspect';
import { DAMAGED, ENGINE_MISSING, qpdfSucceeded, runQpdf } from './qpdf';

/**
 * Every page of every PDF, in the order of the list, as one new PDF. Each
 * file is checked first, so a file that cannot go in is named on its own row
 * and nothing is written.
 */
export async function mergePdfs(task: AggregateTask, ctx: JobContext): Promise<Outcome> {
  PdfMergeOptionsSchema.parse(task.options);
  const qpdf = ctx.binary('qpdf');
  if (!qpdf) return ENGINE_MISSING;
  if (task.inputs.length < 2) {
    return { status: 'failed', code: 'error', detail: 'Add at least two PDFs to merge.' };
  }

  for (const { jobId, inputPath } of task.inputs) {
    const info = await inspectPdf(qpdf, inputPath, ctx);
    if (info.kind === 'unreadable') return { ...DAMAGED, jobId };
    if (info.kind === 'locked') {
      return {
        status: 'failed',
        code: 'password-protected',
        detail: 'Has a password. Unlock it first.',
        jobId,
      };
    }
    // The merged file is a new one, without the limits this file carries.
    if (info.restricted) {
      return {
        status: 'failed',
        code: 'restricted',
        detail:
          'Printing or copying is limited, and the merged file would not keep that. Unlock it first.',
        jobId,
      };
    }
    ctx.progress(jobId, 0.5);
    throwIfAborted(ctx.signal);
  }

  const partial = partialPathFor(task.outputPath);
  await mkdir(dirname(task.outputPath), { recursive: true });
  try {
    // "1-z" (every page) after each name, so no file name is ever read as a range.
    const sources = task.inputs.flatMap(({ inputPath }) => [inputPath, '1-z']);
    const result = await runQpdf(qpdf, ['--empty', '--pages', ...sources, '--', partial], ctx);
    if (!qpdfSucceeded(result)) {
      await rm(partial, { force: true });
      const reason = result.stderr.split('\n', 1)[0]!.trim().slice(0, 200);
      return {
        status: 'failed',
        code: 'error',
        detail: reason
          ? `The PDFs could not be merged: ${reason}`
          : 'The PDFs could not be merged.',
      };
    }
    await rename(partial, task.outputPath);
  } catch (error) {
    await rm(partial, { force: true }).catch(() => undefined);
    throw error;
  }
  return { status: 'done', outputBytes: (await stat(task.outputPath)).size };
}
