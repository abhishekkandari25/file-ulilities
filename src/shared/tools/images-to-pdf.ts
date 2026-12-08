import { z } from 'zod';
import { FILE_NAME_PART } from '../output-rules';
import { IMAGE_INPUT_EXTS } from './images';
import type { ToolManifest } from './types';

export const ImagesToPdfOptionsSchema = z.strictObject({
  /** Name of the combined PDF, without extension. */
  fileName: z.string().trim().min(1).max(120).regex(FILE_NAME_PART),
  /** `fit`: each page takes the size of its image. */
  pageSize: z.enum(['fit', 'a4', 'letter']),
  orientation: z.enum(['auto', 'portrait', 'landscape']),
  marginMm: z.number().min(0).max(50),
  /** Re-encode every image as JPEG to shrink the PDF (lossy). */
  recompress: z.boolean(),
  quality: z.number().int().min(1).max(100),
});

export type ImagesToPdfOptions = z.infer<typeof ImagesToPdfOptionsSchema>;

const defaults: ImagesToPdfOptions = {
  fileName: 'combined',
  pageSize: 'fit',
  orientation: 'auto',
  marginMm: 0,
  recompress: false,
  quality: 80,
};

export const imagesToPdfManifest: ToolManifest<ImagesToPdfOptions> = {
  id: 'images-to-pdf',
  title: 'Images to PDF',
  mode: 'aggregate',
  accepts: IMAGE_INPUT_EXTS,
  optionsSchema: ImagesToPdfOptionsSchema,
  defaults,
  presets: [
    {
      id: 'original',
      label: 'Original quality',
      description: 'Pages sized to each image, no re-encoding.',
      options: defaults,
    },
    {
      id: 'a4',
      label: 'A4 document',
      description: 'A4 pages with a 10 mm margin.',
      options: { ...defaults, pageSize: 'a4', marginMm: 10 },
    },
    {
      id: 'small',
      label: 'Small file',
      description: 'A4 pages, images re-encoded as JPEG.',
      options: { ...defaults, pageSize: 'a4', marginMm: 10, recompress: true, quality: 70 },
    },
  ],
  outputExt: () => '.pdf',
  outputBaseName: (options) => options.fileName,
};
