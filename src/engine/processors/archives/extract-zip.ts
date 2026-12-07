import { mkdir, open, utimes, type FileHandle } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import {
  configure,
  ERR_ENCRYPTED_CENTRAL_DIRECTORY,
  ERR_INVALID_UNCOMPRESSED_SIZE,
  ZipReader,
  type Entry,
} from '@zip.js/zip.js';
import type { JobContext } from '../../context';
import { isLink, PathPlanner, userEntryPath } from '../../lib/archive-paths';
import { throwIfAborted } from '../../lib/errors';
import { fileSink, FileReader } from '../../lib/zip-io';
import { passwordFor } from '../unlock/zip';
import {
  ESCAPES,
  LINKS,
  MAX_ENTRIES,
  SIZE_LIE,
  TOO_MANY,
  type ExtractDeps,
  type ExtractResult,
} from './extract-result';

configure({ useWebWorkers: false });

const DAMAGED = 'This file is damaged, or is not really a ZIP archive.';
const DAMAGED_INSIDE = 'Part of this archive is damaged, so it could not all be unpacked.';

/** Stored and deflated: what nearly every ZIP uses, and what the app opens itself. */
const OWN_METHODS = new Set([0, 8]);

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : '');

/** Thrown from inside the writer when an entry turns out larger than it said. */
class SizeLie extends Error {}

/**
 * Unpacks a ZIP archive into `destination`, a folder that does not exist yet.
 * Everything is checked before anything is written: what each name leads to,
 * whether anything is a link, whether it all fits on the disk, and that every
 * encrypted entry really opens with one of `passwords`. `needs-addon` means
 * it uses a compression method or an encryption only the 7-Zip add-on opens;
 * nothing was written then.
 */
export async function extractZip(
  input: string,
  destination: string,
  passwords: readonly string[],
  ctx: JobContext,
  deps: ExtractDeps,
  onProgress: (fraction: number) => void,
): Promise<ExtractResult | 'needs-addon'> {
  const source = await open(input, 'r');
  try {
    // Names are checked below, by the same rule as every other archive. The
    // library's own check would also refuse a name like "a:b.txt", which is
    // only a name with a colon in it.
    const reader = new ZipReader(new FileReader(source, (await source.stat()).size), {
      filenameValidation: 'tolerant',
    });
    let entries: Entry[];
    try {
      entries = await reader.getEntries();
    } catch (error) {
      // Even the names are encrypted, which the app cannot read; 7-Zip may.
      if (messageOf(error) === ERR_ENCRYPTED_CENTRAL_DIRECTORY) return 'needs-addon';
      return { kind: 'unreadable', reason: DAMAGED };
    }
    if (entries.length > MAX_ENTRIES) return { kind: 'unsupported', reason: TOO_MANY };

    // Pass 1: look at every entry. Nothing is written yet.
    const planner = new PathPlanner();
    const folders: string[] = [];
    const files: { entry: Exclude<Entry, { directory: true }>; path: string }[] = [];
    let renamed = false;
    let numbered = false;
    let otherMethod = false;
    let total = 0;
    for (const entry of entries) {
      const where = userEntryPath(entry.filename);
      if (where.kind === 'escapes') return { kind: 'unsafe', reason: ESCAPES };
      if (isLink(entry)) return { kind: 'unsafe', reason: LINKS };
      if (where.kind === 'empty') continue;
      if (where.renamed) renamed = true;
      if (entry.directory) {
        folders.push(planner.folder(where.parts));
        continue;
      }
      if (!OWN_METHODS.has(entry.compressionMethod)) otherMethod = true;
      const planned = planner.file(where.parts);
      if (planned.numbered) numbered = true;
      total += entry.uncompressedSize;
      files.push({ entry, path: planned.path });
    }
    if (otherMethod) return 'needs-addon';
    const locked = files.filter(({ entry }) => entry.encrypted);
    if (locked.length > 0 && passwords.length === 0) return { kind: 'wrong-password', tried: 0 };

    await mkdir(dirname(destination), { recursive: true });
    const free = await deps.freeBytes(dirname(destination));
    if (total > free) return { kind: 'no-space', needed: total, free };

    // Opening the encrypted entries is counted in the progress too: each is
    // decrypted once to find its password, and once more to write it.
    const lockedBytes = locked.reduce((sum, { entry }) => sum + entry.uncompressedSize, 0);
    const work = total + lockedBytes;
    let shown = 0;
    const report = (done: number): void => {
      const fraction = work > 0 ? Math.min(1, done / work) : 1;
      if (fraction <= shown) return;
      shown = fraction;
      onProgress(fraction);
    };

    // Pass 2: settle which password opens each encrypted entry, by decrypting
    // it whole and letting its checksum be verified. Nothing is written: the
    // data goes nowhere, and no further than the size the entry declares.
    // Entries in one archive nearly always share a password, so the last one
    // that worked is tried first.
    const opens = new Map<Entry, string>();
    let order = [...passwords];
    let opened = 0;
    for (const { entry } of locked) {
      let lied = false;
      const found = await passwordFor(entry, order, ctx.signal, {
        sink: () => {
          let seen = 0;
          return new WritableStream<Uint8Array>({
            write(chunk) {
              seen += chunk.length;
              if (seen > entry.uncompressedSize) throw new SizeLie();
              report(opened + seen);
            },
          });
        },
        onFailed: (error) => {
          if (error instanceof SizeLie || messageOf(error) === ERR_INVALID_UNCOMPRESSED_SIZE) {
            lied = true;
          }
        },
      });
      if (found === 'unsupported') return 'needs-addon';
      if (found === 'none') {
        // A password that got that far was almost surely right: a wrong one
        // is turned away at once, or soon after by damaged data.
        if (lied) return { kind: 'unsafe', reason: SIZE_LIE };
        return { kind: 'wrong-password', tried: passwords.length };
      }
      opens.set(entry, found);
      order = [found, ...order.filter((password) => password !== found)];
      opened += entry.uncompressedSize;
    }

    // Pass 3: write it all.
    const root = destination;
    await mkdir(root, { recursive: true });
    for (const folder of folders)
      await mkdir(join(root, ...folder.split('/')), { recursive: true });

    let written = 0;
    for (const { entry, path } of files) {
      throwIfAborted(ctx.signal);
      const target = join(root, ...path.split('/'));
      await mkdir(dirname(target), { recursive: true });
      const handle: FileHandle = await open(target, 'wx');
      let ofThisFile = 0;
      try {
        await entry.getData(
          fileSink(handle, (count) => {
            ofThisFile += count;
            written += count;
            // An entry that unpacks to more than it declared is lying about its size.
            if (ofThisFile > entry.uncompressedSize) throw new SizeLie();
            report(lockedBytes + written);
          }),
          { signal: ctx.signal, password: opens.get(entry) },
        );
      } catch (error) {
        if (ctx.signal.aborted) throw error;
        if (error instanceof SizeLie || messageOf(error) === ERR_INVALID_UNCOMPRESSED_SIZE) {
          return { kind: 'unsafe', reason: SIZE_LIE };
        }
        if ((error as NodeJS.ErrnoException).code === 'ENOSPC') throw error;
        return { kind: 'unreadable', reason: DAMAGED_INSIDE };
      } finally {
        await handle.close();
      }
      const date = entry.lastModDate;
      if (date instanceof Date && !Number.isNaN(date.getTime())) {
        await utimes(target, date, date).catch(() => undefined);
      }
    }
    await reader.close();
    return { kind: 'extracted', files: files.length, bytes: written, renamed, numbered };
  } finally {
    await source.close().catch(() => undefined);
  }
}
