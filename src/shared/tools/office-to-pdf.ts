import { z } from 'zod';
import type { ToolManifest } from './types';

/** Word and its templates, Rich Text and OpenDocument text. */
export const OFFICE_DOCUMENT_EXTS = ['.doc', '.docx', '.docm', '.dot', '.dotx', '.rtf', '.odt'];
/** PowerPoint, its shows, and OpenDocument presentations. */
export const OFFICE_PRESENTATION_EXTS = ['.ppt', '.pptx', '.pptm', '.pps', '.ppsx', '.odp'];
export const OFFICE_INPUT_EXTS: readonly string[] = [
  ...OFFICE_DOCUMENT_EXTS,
  ...OFFICE_PRESENTATION_EXTS,
];

/** The tool has nothing to choose: every file becomes a PDF of the same name. */
export const OfficeToPdfOptionsSchema = z.strictObject({});
export type OfficeToPdfOptions = z.infer<typeof OfficeToPdfOptionsSchema>;

const MB = 1024 * 1024;

export const OFFICE_TO_PDF_LIMITS = {
  /** The largest file handed to LibreOffice. A deck full of video can be large; more is unlikely to be a document. */
  inputBytes: 500 * MB,
  /** How long LibreOffice gets for a file, before its size is counted. */
  baseTimeoutMs: 2 * 60_000,
  /** And for every 10 MB of it. */
  timeoutPer10MbMs: 60_000,
  /** Never longer than this, however large the file. */
  maxTimeoutMs: 15 * 60_000,
} as const;

/** How long LibreOffice may take to convert a file of this size. */
export function officeTimeoutMs(bytes: number): number {
  const { baseTimeoutMs, timeoutPer10MbMs, maxTimeoutMs } = OFFICE_TO_PDF_LIMITS;
  return Math.min(maxTimeoutMs, baseTimeoutMs + Math.ceil(bytes / (10 * MB)) * timeoutPer10MbMs);
}

export const officeToPdfManifest: ToolManifest<OfficeToPdfOptions> = {
  id: 'office-to-pdf',
  title: 'Office to PDF',
  mode: 'per-file',
  accepts: OFFICE_INPUT_EXTS,
  optionsSchema: OfficeToPdfOptionsSchema,
  defaults: {},
  presets: [],
  outputExt: () => '.pdf',
  usesAddons: ['libreoffice'],
  // Each conversion is a whole LibreOffice: about 350 MB at its peak, and a
  // core while it starts. On a 4-core, 8-thread laptop, six small files took
  // 21.5 s one at a time, 12.9-16.4 s two at a time, 13.0-13.1 s three and
  // 11.8 s four at a time: two gets most of the gain, and each one more costs
  // another 350 MB for little or nothing (see the README).
  maxConcurrent: 2,
};
