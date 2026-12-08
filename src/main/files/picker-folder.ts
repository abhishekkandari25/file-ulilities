import { stat } from 'node:fs/promises';
import { dirname, isAbsolute } from 'node:path';

/** Whether a path is a folder that is there now. Never throws. */
export async function isFolder(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Where a picker opens: the saved folder, or, if it has been removed or
 * renamed since, the nearest folder above it that is still there. Undefined
 * (nothing saved, or nothing of it left) leaves the choice to the system.
 */
export async function pickerStart(
  saved: string | null,
  exists: (path: string) => Promise<boolean> = isFolder,
): Promise<string | undefined> {
  if (!saved || !isAbsolute(saved)) return undefined;
  let folder = saved;
  for (;;) {
    if (await exists(folder)) return folder;
    const parent = dirname(folder);
    if (parent === folder) return undefined;
    folder = parent;
  }
}

/**
 * The folder the next picker opens in, from what was just picked: the folder
 * the files are in, or the one a picked folder is in, so that the next pick
 * starts beside it.
 */
export function folderToRemember(picked: readonly string[]): string | null {
  const first = picked[0];
  return first ? dirname(first) : null;
}
