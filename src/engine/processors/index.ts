import type { Outcome, SingleTask } from '@shared/engine-protocol';
import type { ToolId } from '@shared/tools';
import type { JobContext, Processor } from '../context';
import { createZip } from './archives/create';
import { extractArchiveFile } from './archives/extract';
import { processAudio } from './audio';
import { extractText } from './extract-text';
import { processImage } from './images/pipeline';
import { imagesToPdf } from './images/to-pdf';
import { removeMetadata } from './metadata';
import { convertOfficeFile } from './office-to-pdf';
import { compressPdfFile } from './pdf-compress';
import { numberPages } from './pdf-number';
import { makeSearchable } from './pdf-ocr';
import { mergePdfs } from './pdf-pages/merge';
import { processPdfPages } from './pdf-pages/pages';
import { pdfToImages } from './pdf-to-images';
import { protectFile } from './protect';
import { processSpreadsheet } from './spreadsheets';
import { unlockFile } from './unlock';
import { processVideo } from './video';
import { joinClips } from './video/join';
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
  'pdf-to-images': perFile(pdfToImages),
  'office-to-pdf': perFile(convertOfficeFile),
  video: perFile(processVideo),
  'video-join': async (task, ctx) =>
    task.kind === 'aggregate' ? joinClips(task, ctx) : WRONG_KIND,
  'archive-create': async (task, ctx) =>
    task.kind === 'aggregate' ? createZip(task, ctx) : WRONG_KIND,
  'archive-extract': perFile((task, ctx) => extractArchiveFile(task, ctx)),
  audio: perFile(processAudio),
  spreadsheets: perFile(processSpreadsheet),
  'pdf-ocr': perFile(makeSearchable),
  'extract-text': perFile(extractText),
  metadata: perFile(removeMetadata),
  'pdf-number': perFile(numberPages),
};
