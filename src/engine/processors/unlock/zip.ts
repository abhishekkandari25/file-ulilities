import { mkdir, open, rename, rm, type FileHandle } from 'node:fs/promises';
import { dirname } from 'node:path';
import {
  configure,
  ERR_UNSUPPORTED_ENCRYPTION,
  ZipReader,
  ZipWriter,
  type Entry,
  type FileEntry,
} from '@zip.js/zip.js';
import { partialPathFor } from '@shared/output-rules';
import type { JobContext } from '../../context';
import { throwIfAborted } from '../../lib/errors';
import { fileSink, FileReader } from '../../lib/zip-io';
import type { UnlockResult } from './types';

// This already runs in a worker process of its own; zip.js's web workers
// would add nothing here.
configure({ useWebWorkers: false });

const DAMAGED = 'This file is damaged, or is not really a ZIP archive.';
const OTHER_PROTECTION = 'Encrypted in a way that cannot be removed here.';

const discard = (): WritableStream<Uint8Array> => new WritableStream<Uint8Array>({});

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : '');

/** Ways for a caller to watch `passwordFor` at work. */
export interface PasswordTries {
  /** Takes what is decrypted, a fresh one for each try. By default it is thrown away. */
  sink?: () => WritableStream<Uint8Array>;
  /** Told why each try that failed did. */
  onFailed?: (error: unknown) => void;
}

/** Finds, among the candidates, the password that really opens one entry. */
export async function passwordFor(
  entry: FileEntry,
  candidates: readonly string[],
  signal: AbortSignal,
  tries: PasswordTries = {},
): Promise<string | 'none' | 'unsupported'> {
  const sink = tries.sink ?? discard;
  for (const password of candidates) {
    throwIfAborted(signal);
    try {
      // Decrypting the whole entry and letting its checksum be verified is
      // the only test that cannot be fooled; the data is thrown away.
      await entry.getData(sink(), { password, signal });
      return password;
    } catch (error) {
      if (signal.aborted) throw error;
      if (messageOf(error) === ERR_UNSUPPORTED_ENCRYPTION) return 'unsupported';
      // Every other failure is what a wrong password looks like: refused
      // outright, or (the old ZIP scheme has a single check byte) accepted and
      // then caught by bad data or a bad checksum. Try the next one.
      tries.onFailed?.(error);
      continue;
    }
  }
  return 'none';
}

/**
 * Writes a copy of a ZIP archive with the same entries and no password.
 * Every encrypted entry must open with one of the passwords, or nothing is
 * written: half an archive would be worse than none.
 */
export async function unlockZip(
  input: string,
  output: string,
  passwords: readonly string[],
  ctx: JobContext,
  onProgress: (fraction: number) => void,
): Promise<UnlockResult> {
  const source = await open(input, 'r');
  const partial = partialPathFor(output);
  let target: FileHandle | undefined;

  try {
    const reader = new ZipReader(new FileReader(source, (await source.stat()).size));
    let entries: Entry[];
    try {
      entries = await reader.getEntries();
    } catch {
      return { kind: 'unreadable', reason: DAMAGED };
    }

    const locked = entries.filter(
      (entry): entry is FileEntry => entry.encrypted && !entry.directory,
    );
    if (locked.length === 0) return { kind: 'not-protected' };

    // Pass 1: settle which password opens each encrypted entry. Entries in
    // one archive nearly always share a password, so the last one that
    // worked is tried first.
    const opens = new Map<FileEntry, string>();
    let order = [...passwords];
    for (const entry of locked) {
      const found = await passwordFor(entry, order, ctx.signal);
      if (found === 'unsupported') return { kind: 'unsupported', reason: OTHER_PROTECTION };
      if (found === 'none') return { kind: 'wrong-password', tried: passwords.length };
      opens.set(entry, found);
      order = [found, ...order.filter((password) => password !== found)];
    }

    // Pass 2: write every entry, in order, into a new archive.
    await mkdir(dirname(output), { recursive: true });
    target = await open(partial, 'w');
    const writer = new ZipWriter(fileSink(target), { bufferedWrite: false, keepOrder: true });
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
      await Promise.all([
        entry.getData(pipe.writable, { password: opens.get(entry), signal: ctx.signal }),
        adding,
      ]);
      written += entry.uncompressedSize;
      onProgress(Math.min(0.99, written / total));
    }

    await writer.close(reader.comment);
    await target.close();
    target = undefined;
    await rename(partial, output);
    return { kind: 'unlocked', withoutPassword: false };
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
