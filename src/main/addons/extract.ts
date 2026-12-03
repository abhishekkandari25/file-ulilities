import { mkdir, open } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { configure, ERR_UNSAFE_FILENAME, ZipReader, type Entry } from '@zip.js/zip.js';
import { fileSink, FileReader } from '../../engine/lib/zip-io';

// Unpacks an add-on archive. The archive may be one the user picked from
// anywhere, so nothing about it is trusted: where its names point, how large
// it claims to be, or what kinds of entry it holds.

configure({ useWebWorkers: false });

export const LIMITS = {
  /** More files than any add-on has, far fewer than a prank archive. */
  entries: 5_000,
  /** Total unpacked size. */
  bytes: 3 * 1024 * 1024 * 1024,
};

export type ArchiveProblem = 'not-zip' | 'unsafe-name' | 'too-large' | 'encrypted' | 'links';

export class ArchiveError extends Error {
  constructor(readonly problem: ArchiveProblem) {
    super(`archive rejected: ${problem}`);
    this.name = 'ArchiveError';
  }
}

const RESERVED = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;

/**
 * The path an entry may be written to, relative to the destination and with
 * forward slashes, or null if its name must not be trusted: absolute, climbing
 * out with "..", or spelled in a way Windows would silently read differently.
 */
export function safeRelativePath(name: string): string | null {
  const slashed = name.replace(/\\/g, '/');
  if (slashed === '' || slashed.startsWith('/') || /^[A-Za-z]:/.test(slashed)) return null;
  const parts = slashed.split('/');
  if (parts[parts.length - 1] === '') parts.pop(); // a folder's own entry ends in "/"
  if (parts.length === 0) return null;
  for (const part of parts) {
    if (part === '' || part === '.' || part === '..') return null;
    // Control characters, and characters Windows gives a meaning to.
    // eslint-disable-next-line no-control-regex
    if (/[\u0000-\u001f<>:"|?*]/.test(part)) return null;
    if (part.endsWith(' ') || part.endsWith('.')) return null;
    if (RESERVED.test(part)) return null;
  }
  return parts.join('/');
}

/** Unix archives mark a symbolic link in the file-type bits of an entry's mode. */
function isLink(entry: Entry): boolean {
  const madeOnUnix = entry.versionMadeBy >> 8 === 3;
  return madeOnUnix && ((entry.externalFileAttributes >>> 16) & 0o170000) === 0o120000;
}

export interface Extracted {
  /** Every file written, as a path relative to the destination, with forward slashes. */
  files: string[];
  bytes: number;
}

/**
 * Unpacks every file of a ZIP archive into `destination`, which must not
 * exist yet or be empty. Throws an ArchiveError, having possibly written some
 * files, if the archive is not acceptable; the caller deletes the folder.
 */
export async function extractArchive(
  zipPath: string,
  destination: string,
  signal: AbortSignal,
  onProgress: (fraction: number) => void = () => undefined,
): Promise<Extracted> {
  const source = await open(zipPath, 'r');
  try {
    const reader = new ZipReader(new FileReader(source, (await source.stat()).size));
    let entries: Entry[];
    try {
      entries = await reader.getEntries();
    } catch (error) {
      // The library refuses names that climb out of the folder or are
      // absolute before handing any entry over. The names it does hand over
      // are checked again below, more strictly.
      const unsafe = error instanceof Error && error.message === ERR_UNSAFE_FILENAME;
      throw new ArchiveError(unsafe ? 'unsafe-name' : 'not-zip');
    }

    // Everything is checked before anything is written.
    if (entries.length > LIMITS.entries) throw new ArchiveError('too-large');
    const planned: Array<{ entry: Exclude<Entry, { directory: true }>; path: string }> = [];
    const seen = new Set<string>();
    let total = 0;
    for (const entry of entries) {
      const path = safeRelativePath(entry.filename);
      if (path === null) throw new ArchiveError('unsafe-name');
      if (isLink(entry)) throw new ArchiveError('links');
      if (entry.directory) continue;
      if (entry.encrypted) throw new ArchiveError('encrypted');
      // Two names that differ only in case are one file on Windows and macOS.
      const key = path.toLowerCase();
      if (seen.has(key)) throw new ArchiveError('unsafe-name');
      seen.add(key);
      total += entry.uncompressedSize;
      if (total > LIMITS.bytes) throw new ArchiveError('too-large');
      planned.push({ entry, path });
    }

    const root = resolve(destination);
    await mkdir(root, { recursive: true });
    let written = 0;
    for (const { entry, path } of planned) {
      signal.throwIfAborted();
      const target = join(root, ...path.split('/'));
      // Belt and braces: the name was checked above, the result is checked here.
      if (!target.startsWith(root + sep)) throw new ArchiveError('unsafe-name');
      await mkdir(dirname(target), { recursive: true });
      const handle = await open(target, 'wx');
      let ofThisFile = 0;
      let overflowed = false;
      try {
        await entry.getData(
          fileSink(handle, (count) => {
            ofThisFile += count;
            written += count;
            // An entry that unpacks to more than it declared is lying about its size.
            if (ofThisFile > entry.uncompressedSize) {
              overflowed = true;
              throw new ArchiveError('too-large');
            }
            onProgress(total > 0 ? Math.min(1, written / total) : 1);
          }),
          { signal },
        );
      } catch (error) {
        if (signal.aborted) throw error;
        // Anything else is an archive that does not unpack cleanly: damaged, or not what it says.
        throw new ArchiveError(overflowed ? 'too-large' : 'not-zip');
      } finally {
        await handle.close();
      }
    }
    await reader.close();
    return { files: planned.map((item) => item.path), bytes: written };
  } finally {
    await source.close().catch(() => undefined);
  }
}
