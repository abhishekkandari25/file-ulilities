import { readdir, stat } from 'node:fs/promises';
import { dirname, extname, join, relative } from 'node:path';

export interface ExpandedFile {
  path: string;
  size: number;
  /** Folder path relative to the parent of the dropped folder; '' for loose files. */
  relDir: string;
}

export interface ExpandResult {
  files: ExpandedFile[];
  /** Files seen but not accepted by the tool. */
  unsupported: number;
  /** True when the scan stopped at `maxFiles`. */
  truncated: boolean;
  /** Output folders found inside a scanned folder and deliberately left out. */
  skippedFolders: number;
}

export interface ExpandOptions {
  /**
   * Names of the app's own output folders. One of these found *inside* a
   * scanned folder is not descended into. A folder the user names directly
   * is always scanned, whatever it is called.
   */
  skipDirNames: readonly string[];
  maxFiles?: number;
}

const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/**
 * Turns dropped or picked paths into a flat list of accepted files. Folders
 * are walked recursively. Symbolic links and hidden folders are skipped, and
 * so are the app's own output folders nested inside a scanned folder, so a
 * second run over the same folder never re-processes its outputs.
 *
 * The paths passed in are never filtered that way: picking the output folder
 * itself (to combine converted images into a PDF, say) must work.
 */
export async function expandInputs(
  paths: readonly string[],
  accepts: readonly string[],
  options: ExpandOptions,
): Promise<ExpandResult> {
  const accepted = new Set(accepts.map((ext) => ext.toLowerCase()));
  const skipDirs = new Set(options.skipDirNames.map((name) => name.toLowerCase()));
  const maxFiles = options.maxFiles ?? 100_000;
  const result: ExpandResult = { files: [], unsupported: 0, truncated: false, skippedFolders: 0 };

  const addFile = async (path: string, relDir: string): Promise<void> => {
    if (!accepted.has(extname(path).toLowerCase())) {
      result.unsupported += 1;
      return;
    }
    if (result.files.length >= maxFiles) {
      result.truncated = true;
      return;
    }
    try {
      const info = await stat(path);
      if (info.isFile()) result.files.push({ path, size: info.size, relDir });
    } catch {
      // Vanished or unreadable between listing and stat: ignore.
    }
  };

  const walk = async (root: string): Promise<void> => {
    const base = dirname(root);
    const pending = [root];
    while (pending.length > 0 && !result.truncated) {
      const dir = pending.pop()!;
      let entries;
      try {
        entries = await readdir(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      entries.sort((a, b) => byName.compare(a.name, b.name));
      const subdirs: string[] = [];
      for (const entry of entries) {
        if (entry.isSymbolicLink()) continue;
        const full = join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name.startsWith('.')) continue;
          if (skipDirs.has(entry.name.toLowerCase())) {
            result.skippedFolders += 1;
            continue;
          }
          subdirs.push(full);
        } else if (entry.isFile()) {
          await addFile(full, relative(base, dir));
        }
      }
      // Depth-first, keeping siblings in name order.
      for (let i = subdirs.length - 1; i >= 0; i -= 1) pending.push(subdirs[i]!);
    }
  };

  for (const path of paths) {
    if (result.truncated) break;
    let info;
    try {
      info = await stat(path);
    } catch {
      continue;
    }
    if (info.isDirectory()) {
      await walk(path);
    } else if (info.isFile()) {
      await addFile(path, '');
    }
  }

  return result;
}
