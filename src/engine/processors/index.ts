import type { Outcome, SingleTask } from '@shared/engine-protocol';
import type { ToolId } from '@shared/tools';
import type { JobContext, Processor } from '../context';
import { processImage } from './images/pipeline';
import { imagesToPdf } from './images/to-pdf';
import { compressPdfFile } from './pdf-compress';
import { mergePdfs } from './pdf-pages/merge';
import { processPdfPages } from './pdf-pages/pages';
import { protectFile } from './protect';
import { unlockFile } from './unlock';
import { processVideo } from './video';
import { watermarkFile } from './watermark';

const WRONG_KIND: Outcome = {
  status: 'failed',
  code: 'error',
  detail: 'Internal error: task shape does not match the tool.',
};

/** Adapts a one-input-one-output function to the general processor shape. */
const perFile =
  (run: (task: SingleTask, ctx: JobContext) => Promise<Outcome>): Processor =>
  async (task, ctx) =>
    task.kind === 'single' ? run(task, ctx) : WRONG_KIND;

/**
 * The engine half of every tool. Registering a processor here (and a manifest
 * in `shared/tools`) is all a new tool needs on this side.
 */
export const processors: Record<ToolId, Processor> = {
  images: perFile(processImage),
  'images-to-pdf': async (task, ctx) =>
    task.kind === 'aggregate' ? imagesToPdf(task, ctx) : WRONG_KIND,
  unlock: perFile(unlockFile),
  protect: perFile(protectFile),
  watermark: perFile(watermarkFile),
  'pdf-compress': perFile(compressPdfFile),
  'pdf-merge': async (task, ctx) => (task.kind === 'aggregate' ? mergePdfs(task, ctx) : WRONG_KIND),
  'pdf-pages': perFile(processPdfPages),
  video: perFile(processVideo),
};
