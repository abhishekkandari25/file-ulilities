import { extname } from 'node:path';
import type { Outcome, SingleTask } from '@shared/engine-protocol';
import { PdfOcrOptionsSchema } from '@shared/tools/pdf-ocr';
import type { JobContext } from '../../context';
import { PdfiumCrash } from '../../lib/pdfium';
import { OcrCrash } from '../../lib/tesseract';
import { OUT_OF_MEMORY, READER_STOPPED } from './common';
import { ocrImage } from './image';
import { ocrPdf } from './pdf';
import { ocrSetup } from './setup';

/**
 * Make searchable: reads the text in a scanned PDF or an image and adds it as
 * an invisible layer, so that the text can be searched, selected and copied.
 * A PDF keeps its pages exactly as they were; an image becomes a PDF page.
 */
export async function makeSearchable(task: SingleTask, ctx: JobContext): Promise<Outcome> {
  const options = PdfOcrOptionsSchema.parse(task.options);
  const setup = await ocrSetup(options.languages, ctx);
  if ('status' in setup) return setup;

  try {
    return extname(task.inputPath).toLowerCase() === '.pdf'
      ? await ocrPdf(task, ctx, setup)
      : await ocrImage(task, ctx, setup);
  } catch (error) {
    if (!ctx.signal.aborted && (error instanceof OcrCrash || error instanceof PdfiumCrash)) {
      return error.outOfMemory ? OUT_OF_MEMORY : READER_STOPPED;
    }
    throw error;
  }
}
