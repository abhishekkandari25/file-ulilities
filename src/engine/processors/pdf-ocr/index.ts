import { access } from 'node:fs/promises';
import { extname } from 'node:path';
import type { Outcome, SingleTask } from '@shared/engine-protocol';
import { languageList, ORIENTATION_DATA } from '@shared/ocr-languages';
import { PdfOcrOptionsSchema } from '@shared/tools/pdf-ocr';
import type { JobContext } from '../../context';
import { PdfiumCrash } from '../../lib/pdfium';
import { OcrCrash, type OcrSetup } from '../../lib/tesseract';
import { OUT_OF_MEMORY, READER_STOPPED } from './common';
import { ocrImage } from './image';
import { ocrPdf } from './pdf';

const exists = (path: string): Promise<boolean> =>
  access(path).then(
    () => true,
    () => false,
  );

/**
 * Make searchable: reads the text in a scanned PDF or an image and adds it as
 * an invisible layer, so that the text can be searched, selected and copied.
 * A PDF keeps its pages exactly as they were; an image becomes a PDF page.
 */
export async function makeSearchable(task: SingleTask, ctx: JobContext): Promise<Outcome> {
  const options = PdfOcrOptionsSchema.parse(task.options);
  const files = ctx.data('tessdata') ?? {};

  // A language chosen earlier may have been removed since.
  const missing: string[] = [];
  for (const code of options.languages) {
    const file = files[code];
    if (!file || !(await exists(file))) missing.push(code);
  }
  if (missing.length > 0) {
    const one = missing.length === 1;
    return {
      status: 'failed',
      code: 'addon-missing',
      detail: `${languageList(missing)} ${one ? 'is' : 'are'} no longer installed. Add ${one ? 'it' : 'them'} again on the Add-Ons page, or choose other languages.`,
    };
  }
  const orientation = files[ORIENTATION_DATA];
  const setup: OcrSetup = {
    languages: options.languages,
    files,
    orientation: orientation !== undefined && (await exists(orientation)),
  };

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
