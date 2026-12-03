import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { partialPathFor } from '@shared/output-rules';

/**
 * Writes to `<output>.partial` and renames into place, so a crash or cancel
 * never leaves a truncated file under the real name.
 */
export async function writeFileAtomic(outputPath: string, data: Uint8Array): Promise<void> {
  const partial = partialPathFor(outputPath);
  await mkdir(dirname(outputPath), { recursive: true });
  try {
    await writeFile(partial, data);
    await rename(partial, outputPath);
  } catch (error) {
    await rm(partial, { force: true }).catch(() => undefined);
    throw error;
  }
}
