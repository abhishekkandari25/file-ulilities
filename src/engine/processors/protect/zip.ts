import { mkdir, open, rename, rm, stat, type FileHandle } from 'node:fs/promises';
import { dirname } from 'node:path';
import { configure, ZipReader, ZipWriter, type Entry, type FileEntry } from '@zip.js/zip.js';
import type { Outcome } from '@shared/engine-protocol';
import { partialPathFor } from '@shared/output-rules';
import { zipPasswordProblem, type ZipEncryption } from '@shared/tools/protect';
import type { JobContext } from '../../context';
import { throwIfAborted } from '../../lib/errors';
import { fileSink, FileReader } from '../../lib/zip-io';
import { ALREADY_PROTECTED, NOT_VERIFIED } from './outcomes';

// This already runs in a worker process of its own; zip.js's web workers
// would add nothing here.
configure({ useWebWorkers: false });

const DAMAGED: Outcome = {
  status: 'failed',
  code: 'read-error',
  detail: 'This file is damaged, or is not really a ZIP archive.',
};

const discard = (): WritableStream<Uint8Array> => new WritableStream<Uint8Array>({});

/**
 * Whether every entry with content in the archive at `path` is encrypted and
 * opens with the password, its data checked to the last byte.
 */
async function opensWith(
  path: string,
  password: string,
  signal: AbortSignal,
  onProgress: (fraction: number) => void,
): Promise<boolean> {
  const handle = await open(path, 'r');
  try {
    const reader = new ZipReader(new FileReader(handle, (await handle.stat()).size));
    const files = (await reader.getEntries()).filter(
      (entry): entry is FileEntry => !entry.directory && entry.uncompressedSize > 0,
    );
    for (const [index, entry] of files.entries()) {
      throwIfAborted(signal);
      if (!entry.encrypted) return false;
      await entry.getData(discard(), { password, signal });
      onProgress((index + 1) / files.length);
    }
    return true;
  } catch (error) {
    if (signal.aborted) throw error;
    return false;
  } finally {
    await handle.close().catch(() => undefined);
  }
}

/**
 * Writes a copy of a ZIP archive whose entries need the password to open.
 * The names of the entries stay readable, as the ZIP format has it; their
 * contents do not.
 */
export async function protectZip(
  input: string,
  output: string,
  password: string,
  encryption: ZipEncryption,
  ctx: JobContext,
  onProgress: (fraction: number) => void,
): Promise<Outcome> {
  const problem = zipPasswordProblem(password);
  if (problem) return { status: 'failed', code: 'error', detail: problem };

  const source = await open(input, 'r');
  const partial = partialPathFor(output);
  let target: FileHandle | undefined;

  try {
    const reader = new ZipReader(new FileReader(source, (await source.stat()).size));
    let entries: Entry[];
    try {
      entries = await reader.getEntries();
    } catch {
      return DAMAGED;
    }
    if (entries.some((entry) => entry.encrypted)) return ALREADY_PROTECTED;
    if (entries.every((entry) => entry.directory)) {
      return {
        status: 'skipped',
        code: 'unsupported',
        detail: 'Holds no files, so there is nothing to put a password on.',
      };
    }

    await mkdir(dirname(output), { recursive: true });
    target = await open(partial, 'w');
    const writer = new ZipWriter(fileSink(target), {
      bufferedWrite: false,
      keepOrder: true,
      password,
      ...(encryption === 'zipcrypto' ? { zipCrypto: true } : { encryptionStrength: 3 as const }),
    });
    const total = entries.reduce((sum, entry) => sum + entry.uncompressedSize, 0) || 1;
    let written = 0;

    for (const entry of entries) {
      throwIfAborted(ctx.signal);
      const common = {
        lastModDate: entry.lastModDate,
        lastAccessDate: entry.lastAccessDate,
        creationDate: entry.creationDate,
        comment: entry.comment,
        externalFileAttributes: entry.externalFileAttributes,
        msDosCompatible: entry.msDosCompatible,
        signal: ctx.signal,
      };
      if (entry.directory) {
        await writer.add(entry.filename, undefined, { ...common, directory: true });
        continue;
      }

      const pipe = new TransformStream<Uint8Array, Uint8Array>();
      const adding = writer.add(entry.filename, pipe.readable, {
        ...common,
        // Keep "stored" entries stored: they are usually already compressed.
        level: entry.compressionMethod === 0 ? 0 : 6,
      });
      await Promise.all([entry.getData(pipe.writable, { signal: ctx.signal }), adding]);
      written += entry.uncompressedSize;
      // Writing is most of the work; reading the copy back is the rest.
      onProgress(Math.min(0.8, (written / total) * 0.8));
    }

    await writer.close(reader.comment);
    await target.close();
    target = undefined;

    if (!(await opensWith(partial, password, ctx.signal, (f) => onProgress(0.8 + f * 0.2)))) {
      await rm(partial, { force: true });
      return NOT_VERIFIED;
    }
    await rename(partial, output);
    return { status: 'done', outputBytes: (await stat(output)).size };
  } catch (error) {
    await target?.close().catch(() => undefined);
    target = undefined;
    await rm(partial, { force: true }).catch(() => undefined);
    throw error;
  } finally {
    await target?.close().catch(() => undefined);
    await source.close().catch(() => undefined);
  }
}
