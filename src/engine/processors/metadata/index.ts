import { extname } from 'node:path';
import type { Outcome, SingleTask } from '@shared/engine-protocol';
import { MetadataOptionsSchema } from '@shared/tools/metadata';
import type { JobContext } from '../../context';
import { cleanOffice } from './office';
import { cleanPdf } from './pdf';

/**
 * Remove metadata: a copy of a PDF or an Office file without what it says
 * about itself (who wrote it, with which program, when). What is on its
 * pages is not touched.
 */
export async function removeMetadata(task: SingleTask, ctx: JobContext): Promise<Outcome> {
  MetadataOptionsSchema.parse(task.options);
  const onProgress = (fraction: number): void => ctx.progress(task.jobId, fraction);
  return extname(task.inputPath).toLowerCase() === '.pdf'
    ? cleanPdf(task.inputPath, task.outputPath, ctx, onProgress)
    : cleanOffice(task.inputPath, task.outputPath, ctx, onProgress);
}
