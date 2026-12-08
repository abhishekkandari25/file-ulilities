import { z } from 'zod';
import type { ToolManifest } from './types';

/** Which engine removes the protection from a file. */
export type UnlockKind = 'pdf' | 'office' | 'office-legacy' | 'zip' | '7z' | 'rar';

const KIND_BY_EXT: Record<string, UnlockKind> = {
  '.pdf': 'pdf',

  // Office Open XML: Word, Excel and PowerPoint, with their macro-enabled,
  // template and slideshow variants. All are protected the same way.
  '.docx': 'office',
  '.docm': 'office',
  '.dotx': 'office',
  '.dotm': 'office',
  '.xlsx': 'office',
  '.xlsm': 'office',
  '.xltx': 'office',
  '.xltm': 'office',
  '.xlsb': 'office',
  '.pptx': 'office',
  '.pptm': 'office',
  '.potx': 'office',
  '.potm': 'office',
  '.ppsx': 'office',
  '.ppsm': 'office',

  // Office 97–2003 binary formats. Several protection schemes exist and not
  // all of them can be removed; the tool says so per file.
  '.doc': 'office-legacy',
  '.xls': 'office-legacy',
  '.ppt': 'office-legacy',

  '.zip': 'zip',

  // Opened by the 7-Zip add-on; without it the tool says so per file.
  '.7z': '7z',
  '.rar': 'rar',
};

export const UNLOCK_INPUT_EXTS: readonly string[] = Object.keys(KIND_BY_EXT);

export function unlockKindForExt(ext: string): UnlockKind | undefined {
  return KIND_BY_EXT[ext.toLowerCase()];
}

/**
 * The passwords themselves are not options: they are session secrets held by
 * the main process and are never saved (see `shared/secrets.ts`).
 */
export const UnlockOptionsSchema = z.strictObject({
  /**
   * Also copy files that were never locked, so that the output folder holds
   * the complete set. Off by default: nothing unasked is written.
   */
  copyUnprotected: z.boolean().default(false),
});

export type UnlockOptions = z.infer<typeof UnlockOptionsSchema>;

export const unlockManifest: ToolManifest<UnlockOptions> = {
  id: 'unlock',
  title: 'Unlock',
  mode: 'per-file',
  accepts: UNLOCK_INPUT_EXTS,
  optionsSchema: UnlockOptionsSchema,
  defaults: { copyUnprotected: false },
  presets: [],
  // An unlocked copy is the same kind of file as its original. The one
  // exception is RAR, which only its maker's own program can write: its copy
  // is a ZIP archive, and the row says so.
  outputExt: (inputExt) => (unlockKindForExt(inputExt) === 'rar' ? '.zip' : inputExt),
  usesSecrets: true,
  usesAddons: ['7zip'],
};
