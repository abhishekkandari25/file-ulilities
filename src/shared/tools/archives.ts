import { z } from 'zod';
import { FILE_NAME_PART } from '../output-rules';
import type { ToolManifest } from './types';

// ── Create ZIP ─────────────────────────────────────────────────────────────

export const ArchiveCreateOptionsSchema = z.strictObject({
  /** Name of the ZIP archive, without extension. */
  fileName: z.string().trim().min(1).max(120).regex(FILE_NAME_PART),
});

export type ArchiveCreateOptions = z.infer<typeof ArchiveCreateOptionsSchema>;

/** Every file in the list, with the folders it was added in, as one ZIP archive. */
export const archiveCreateManifest: ToolManifest<ArchiveCreateOptions> = {
  id: 'archive-create',
  title: 'Create ZIP',
  mode: 'aggregate',
  accepts: 'any',
  optionsSchema: ArchiveCreateOptionsSchema,
  defaults: { fileName: 'archive' },
  presets: [],
  outputExt: () => '.zip',
  outputBaseName: (options) => options.fileName,
};

// ── Extract ────────────────────────────────────────────────────────────────

/** `zip`: opened by the app itself. `addon`: opened by the 7-Zip add-on. */
export type ArchiveEngine = 'zip' | 'addon';

const ENGINE_BY_EXT: Record<string, ArchiveEngine> = {
  '.zip': 'zip',
  '.7z': 'addon',
  '.rar': 'addon',
  '.tar': 'addon',
  '.gz': 'addon',
  '.tgz': 'addon',
  '.bz2': 'addon',
  '.tbz': 'addon',
  '.tbz2': 'addon',
  '.xz': 'addon',
  '.txz': 'addon',
  '.zst': 'addon',
  '.tzst': 'addon',
  '.lzma': 'addon',
  '.z': 'addon',
  '.cab': 'addon',
  '.iso': 'addon',
  '.arj': 'addon',
  '.lzh': 'addon',
  '.lha': 'addon',
  '.cpio': 'addon',
};

export const ARCHIVE_EXTRACT_EXTS: readonly string[] = Object.keys(ENGINE_BY_EXT);

export function archiveEngineForExt(ext: string): ArchiveEngine | undefined {
  return ENGINE_BY_EXT[ext.toLowerCase()];
}

/** A compressed tar written as one name: "photos.tar.gz", "photos.tgz". */
const TAR_PAIR = /\.tar\.[a-z0-9]+$/i;

/** Whether the file is a tar inside a compressed file, which takes two steps to open. */
export function isCompressedTar(fileName: string): boolean {
  return TAR_PAIR.test(fileName) || /\.(?:tgz|tbz2?|txz|tzst|taz|tpz)$/i.test(fileName);
}

export const ArchiveExtractOptionsSchema = z.strictObject({});

export type ArchiveExtractOptions = z.infer<typeof ArchiveExtractOptionsSchema>;

/** Each archive unpacked into a folder of its own, named after it. */
export const archiveExtractManifest: ToolManifest<ArchiveExtractOptions> = {
  id: 'archive-extract',
  title: 'Extract',
  mode: 'per-file',
  accepts: ARCHIVE_EXTRACT_EXTS,
  optionsSchema: ArchiveExtractOptionsSchema,
  defaults: {},
  presets: [],
  outputExt: () => '',
  outputKind: () => 'folder',
  // "photos.tar.gz" becomes "photos", not "photos.tar".
  outputStem: (fileName) => {
    const pair = TAR_PAIR.exec(fileName);
    if (pair) return fileName.slice(0, pair.index);
    const dot = fileName.lastIndexOf('.');
    return dot > 0 ? fileName.slice(0, dot) : fileName;
  },
  usesAddons: ['7zip'],
  // Passwords typed in the window, for archives that have one.
  usesSecrets: true,
};
