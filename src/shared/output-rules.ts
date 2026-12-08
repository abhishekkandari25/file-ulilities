import { z } from 'zod';

/**
 * A fragment of a file name: no path separators, no characters Windows
 * rejects, no control characters. Used for prefixes, suffixes and names.
 */
// eslint-disable-next-line no-control-regex -- control characters are exactly what must be rejected
export const FILE_NAME_PART = /^[^\\/:*?"<>|\u0000-\u001f]*$/;

const namePart = z.string().max(64).regex(FILE_NAME_PART);

export const OutputRulesSchema = z.strictObject({
  /**
   * - `subfolder`: a folder next to each original (default, safest)
   * - `beside`: same folder as the original, told apart by prefix/suffix
   * - `folder`: one folder chosen by the user
   */
  mode: z.enum(['subfolder', 'beside', 'folder']),
  subfolderName: namePart.min(1).refine((v) => v !== '.' && v !== '..' && v.trim() === v, {
    message: 'Invalid folder name',
  }),
  /** Absolute path, only used when mode is `folder`. */
  folder: z.string().max(4096).nullable(),
  prefix: namePart,
  suffix: namePart,
  /** What to do when the output file already exists. Originals are never overwritten. */
  collision: z.enum(['number', 'skip', 'overwrite']),
  /** `folder` mode: recreate the dropped folder structure inside the chosen folder. */
  mirrorStructure: z.boolean(),
});

export type OutputRules = z.infer<typeof OutputRulesSchema>;

export const DEFAULT_OUTPUT_RULES: OutputRules = {
  mode: 'subfolder',
  subfolderName: 'output',
  folder: null,
  prefix: '',
  suffix: '',
  collision: 'number',
  mirrorStructure: true,
};

/** Outputs are written here first and renamed into place once complete. */
export function partialPathFor(outputPath: string): string {
  return `${outputPath}.partial`;
}

/**
 * `file-or-folder` tools: the folder written in place of `outputPath` when one
 * file is not enough ("out/report.png" gives "out/report").
 */
export function folderPathFor(outputPath: string): string {
  const slash = Math.max(outputPath.lastIndexOf('/'), outputPath.lastIndexOf('\\'));
  const dot = outputPath.lastIndexOf('.');
  return dot > slash + 1 ? outputPath.slice(0, dot) : outputPath;
}
