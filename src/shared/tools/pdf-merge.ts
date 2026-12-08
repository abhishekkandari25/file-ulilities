import { z } from 'zod';
import { FILE_NAME_PART } from '../output-rules';
import type { ToolManifest } from './types';

export const PdfMergeOptionsSchema = z.strictObject({
  /** Name of the merged PDF, without extension. */
  fileName: z.string().trim().min(1).max(120).regex(FILE_NAME_PART),
});

export type PdfMergeOptions = z.infer<typeof PdfMergeOptionsSchema>;

/** Many PDFs into one, every page of each, in the order of the list. */
export const pdfMergeManifest: ToolManifest<PdfMergeOptions> = {
  id: 'pdf-merge',
  title: 'Merge PDFs',
  mode: 'aggregate',
  accepts: ['.pdf'],
  optionsSchema: PdfMergeOptionsSchema,
  defaults: { fileName: 'merged' },
  presets: [],
  outputExt: () => '.pdf',
  outputBaseName: (options) => options.fileName,
};
