import type { JobContext } from '../../context';

/**
 * qpdf options for a lossless re-pack. Measured on this app's test files:
 * generating object streams is what saves space (about half on text-heavy
 * files, far more when a producer left streams uncompressed); re-deflating at
 * level 9 adds a little; linearising makes files larger and is left out; and
 * `--optimize-images` is lossy, so it has no place here.
 */
export const REPACK_ARGS = [
  '--object-streams=generate',
  '--recompress-flate',
  '--compression-level=9',
] as const;

/**
 * Rewrites `input` as `output` without changing anything a reader can see.
 * A PDF that is restricted but opens without a password keeps its
 * restrictions. Returns false when qpdf could not rewrite the file.
 */
export async function repackPdf(
  qpdf: string,
  input: string,
  output: string,
  ctx: JobContext,
): Promise<boolean> {
  const result = await ctx.exec(qpdf, [...REPACK_ARGS, input, output]);
  // 3 = finished with warnings: qpdf repaired something and the output is usable.
  return result.code === 0 || result.code === 3;
}
