import { z } from 'zod';
import type { Preset, ToolManifest } from './types';

export const PDF_COMPRESS_LEVELS = ['light', 'medium', 'aggressive'] as const;
export type PdfCompressLevel = (typeof PDF_COMPRESS_LEVELS)[number];

export const PdfCompressOptionsSchema = z.strictObject({
  /**
   * - `light`: the file is re-packed; nothing visible changes.
   * - `medium`: also lowers the resolution of embedded images.
   * - `aggressive`: lowers it further, with visibly softer pictures.
   */
  level: z.enum(PDF_COMPRESS_LEVELS),
});

export type PdfCompressOptions = z.infer<typeof PdfCompressOptionsSchema>;

const presets: readonly Preset<PdfCompressOptions>[] = [
  {
    id: 'light',
    label: 'Light',
    description: 'Re-packs the file. Nothing visible changes.',
    options: { level: 'light' },
  },
  {
    id: 'medium',
    label: 'Medium',
    description: 'Also reduces the resolution of pictures. Good for email and screens.',
    options: { level: 'medium' },
  },
  {
    id: 'aggressive',
    label: 'Aggressive',
    description: 'Smallest file. Pictures become visibly softer.',
    options: { level: 'aggressive' },
  },
];

export const pdfCompressManifest: ToolManifest<PdfCompressOptions> = {
  id: 'pdf-compress',
  title: 'PDF Compress',
  mode: 'per-file',
  accepts: ['.pdf'],
  optionsSchema: PdfCompressOptionsSchema,
  defaults: { level: 'medium' },
  presets,
  outputExt: () => '.pdf',
};
