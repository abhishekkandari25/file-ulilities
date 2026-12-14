import { z } from 'zod';
import type { ToolManifest } from './types';

/**
 * Word, Excel and PowerPoint files of Office 2007 and later, with their
 * macro-enabled, template and slideshow variants: all keep their properties
 * in the same parts of the same kind of package.
 */
export const METADATA_OFFICE_EXTS = [
  '.docx',
  '.docm',
  '.dotx',
  '.dotm',
  '.xlsx',
  '.xlsm',
  '.xltx',
  '.xltm',
  '.xlsb',
  '.pptx',
  '.pptm',
  '.potx',
  '.potm',
  '.ppsx',
  '.ppsm',
] as const;

export const METADATA_INPUT_EXTS: readonly string[] = ['.pdf', ...METADATA_OFFICE_EXTS];

/** There is nothing to choose: everything the tool can remove is removed. */
export const MetadataOptionsSchema = z.strictObject({});
export type MetadataOptions = z.infer<typeof MetadataOptionsSchema>;

export const metadataManifest: ToolManifest<MetadataOptions> = {
  id: 'metadata',
  title: 'Remove metadata',
  mode: 'per-file',
  accepts: METADATA_INPUT_EXTS,
  optionsSchema: MetadataOptionsSchema,
  defaults: {},
  presets: [],
  outputExt: (inputExt) => inputExt,
};
