import { extname } from 'node:path';
import type { Outcome, SingleTask } from '@shared/engine-protocol';
import { watermarkTextProblem, WatermarkOptionsSchema } from '@shared/tools/watermark';
import type { JobContext } from '../../context';
import { watermarkImage } from './image';
import { outlineText } from './outline';
import { watermarkPdf } from './pdf';

/** A copy of a PDF or a picture with a line of text drawn over it. */
export async function watermarkFile(task: SingleTask, ctx: JobContext): Promise<Outcome> {
  const options = WatermarkOptionsSchema.parse(task.options);
  const problem = watermarkTextProblem(options.text);
  if (problem) return { status: 'failed', code: 'error', detail: problem };

  const outline = outlineText(options.text);
  if (outline.width <= 0 || outline.height <= 0) {
    return {
      status: 'failed',
      code: 'error',
      detail: 'The text of the watermark has nothing that can be seen.',
    };
  }

  const onProgress = (fraction: number): void => ctx.progress(task.jobId, fraction);
  return extname(task.inputPath).toLowerCase() === '.pdf'
    ? watermarkPdf(task.inputPath, task.outputPath, outline, options, ctx, onProgress)
    : watermarkImage(task.inputPath, task.outputPath, outline, options, ctx, onProgress);
}
