import { lstat, mkdir, readdir, rename } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { isCompressedTar } from '@shared/tools/archives';
import type { JobContext } from '../../context';
import { userEntryPath } from '../../lib/archive-paths';
import { throwIfAborted } from '../../lib/errors';
import type { ExecResult } from '../../lib/exec';
import {
  DISK_FULL,
  diskFull,
  holdsLinks,
  LINK_REFUSED,
  percentages,
  UNSUPPORTED,
  UTF8,
  wipe,
  WRONG_PASSWORD,
} from '../../lib/seven-zip';
import {
  ESCAPES,
  LINKS,
  MAX_ENTRIES,
  SIZE_LIE,
  TOO_MANY,
  type ExtractDeps,
  type ExtractResult,
} from './extract-result';

// Every archive but ZIP, through the 7-Zip add-on.
//
// 7-Zip is asked for a listing first, and the listing is read the way the
// app reads a ZIP: a name that leads out of the folder, or a link, and the
// archive is refused before anything is written. (7-Zip would quietly drop
// the ".." and write the file somewhere else than the archive says.)
//
// A password goes to 7-Zip the one way that leaves no trace: as the answer to
// its prompt, on standard input. Never on its command line, which other
// programs on the computer can read.

const DAMAGED = 'This file is damaged, or is not really an archive.';
const NOT_UNPACKED = 'The archive engine could not unpack all of this file. It may be damaged.';
const OTHER_METHOD = 'Packed with a method the archive engine cannot open.';
const WILDCARDS =
  'Its name or folder contains * or ?, which the archive engine would misread. Rename it and try again.';

/** What the listing says about the entries of an archive. */
export interface Listing {
  /** The archive's kind as 7-Zip names it ("7z", "tar", "gzip"…). */
  type: string;
  entries: number;
  /** Declared unpacked size of every file. */
  bytes: number;
  /**
   * Every file has a declared size that bounds what it unpacks to. Not so
   * when one is missing (bzip2, Zstandard and LZMA streams often have none),
   * or for gzip, which keeps only the remainder after 4 GB.
   */
  sizesKnown: boolean;
  encrypted: boolean;
  escapes: boolean;
  links: boolean;
  /** Some names hold characters Windows cannot use. */
  renamed: boolean;
  /** Some names are taken twice, ignoring case. */
  numbered: boolean;
}

/**
 * Reads the output of `7z l -slt` as it comes. Entries are blocks of
 * "Key = value" lines after a line of dashes, separated by empty lines.
 */
export class ListingReader {
  private readonly decoder = new StringDecoder('utf8');
  private rest = '';
  private started = false;
  private block = new Map<string, string>();
  private readonly seen = new Set<string>();
  readonly result: Listing = {
    type: '',
    entries: 0,
    bytes: 0,
    sizesKnown: true,
    encrypted: false,
    escapes: false,
    links: false,
    renamed: false,
    numbered: false,
  };

  push(chunk: Buffer): void {
    const lines = (this.rest + this.decoder.write(chunk)).split(/\r?\n/);
    this.rest = lines.pop() ?? '';
    for (const line of lines) this.line(line);
  }

  end(): Listing {
    const last = this.rest + this.decoder.end();
    this.rest = '';
    if (last !== '') this.line(last);
    this.line('');
    if (this.result.type === 'gzip') this.result.sizesKnown = false;
    return this.result;
  }

  private line(line: string): void {
    if (!this.started) {
      // Before the dashes: the archive itself. Its first "Type" is its kind.
      if (line.startsWith('----------')) this.started = true;
      else if (this.result.type === '' && line.startsWith('Type = '))
        this.result.type = line.slice(7);
      return;
    }
    if (line === '') {
      this.flush();
      return;
    }
    const at = line.indexOf(' = ');
    if (at > 0) this.block.set(line.slice(0, at), line.slice(at + 3));
    else if (line.endsWith(' =')) this.block.set(line.slice(0, -2), '');
  }

  private flush(): void {
    const block = this.block;
    this.block = new Map();
    if (block.size === 0) return;
    const result = this.result;
    result.entries += 1;
    const path = block.get('Path');
    if (path === undefined) {
      // A single compressed stream (".lzma") names no file: 7-Zip writes it
      // under the archive's own name, less the extension. Nothing to check
      // but its size, which such streams rarely state.
      const size = Number(block.get('Size') || NaN);
      if (Number.isFinite(size) && size >= 0) result.bytes += size;
      else result.sizesKnown = false;
      return;
    }
    if (block.get('Encrypted') === '+') result.encrypted = true;
    // A Unix mode starting with "l" marks a link too, in formats that keep one.
    if (
      (block.get('Symbolic Link') ?? '') !== '' ||
      /\sl[rwx-]{9}/.test(block.get('Attributes') ?? '')
    ) {
      result.links = true;
    }
    const where = userEntryPath(path);
    if (where.kind === 'escapes') result.escapes = true;
    if (where.kind !== 'ok') return;
    if (where.renamed) result.renamed = true;
    const folder = block.get('Folder') === '+';
    if (!folder) {
      const size = Number(block.get('Size') || NaN);
      if (Number.isFinite(size) && size >= 0) result.bytes += size;
      else result.sizesKnown = false;
      const key = where.parts.join('/').toLowerCase();
      if (this.seen.has(key)) result.numbered = true;
      else this.seen.add(key);
    }
  }
}

/**
 * One line of standard input carries a password, so a line break cannot be
 * part of one; nor can the zero character, at which 7-Zip stops reading.
 */
const sendable = (passwords: readonly string[]): string[] =>
  passwords.filter((password) => !['\r', '\n', '\0'].some((mark) => password.includes(mark)));

/** The answer to 7-Zip's password prompt. An empty line, when there is no password. */
const answer = (password: string | null): string => `${password ?? ''}\n`;

/** Lists an archive. `exec` is the raw result, for its exit code and error text. */
async function list(
  sevenZip: string,
  input: string,
  password: string | null,
  ctx: JobContext,
): Promise<{ listing: Listing; exec: ExecResult }> {
  const reader = new ListingReader();
  // The line answers the password prompt of an archive whose names are
  // themselves encrypted; without the right one, the listing fails with
  // "wrong password".
  const exec = await ctx.exec(sevenZip, ['l', '-slt', UTF8, '--', input], {
    stdin: answer(password),
    maxOutputBytes: 64 * 1024,
    onStdout: (chunk) => reader.push(chunk),
  });
  return { listing: reader.end(), exec };
}

/**
 * Lists an archive, with the first of `passwords` that opens it when even its
 * names are encrypted. `opener` is that password; null when none was needed.
 */
async function listOpened(
  sevenZip: string,
  input: string,
  passwords: readonly string[],
  ctx: JobContext,
): Promise<{ listing: Listing; opener: string | null } | ExtractResult> {
  const plain = await list(sevenZip, input, null, ctx);
  if (plain.exec.code === 0) return { listing: plain.listing, opener: null };
  if (!WRONG_PASSWORD.test(plain.exec.stderr)) return { kind: 'unreadable', reason: DAMAGED };
  for (const password of passwords) {
    const tried = await list(sevenZip, input, password, ctx);
    if (tried.exec.code === 0) return { listing: tried.listing, opener: password };
    if (!WRONG_PASSWORD.test(tried.exec.stderr)) return { kind: 'unreadable', reason: DAMAGED };
  }
  return { kind: 'wrong-password', tried: passwords.length };
}

/** Every file in a folder, at any depth: how many and how large. */
async function measure(dir: string): Promise<{ files: number; bytes: number }> {
  let files = 0;
  let bytes = 0;
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      const inner = await measure(path);
      files += inner.files;
      bytes += inner.bytes;
    } else if (entry.isFile()) {
      files += 1;
      bytes += (await lstat(path)).size;
    }
  }
  return { files, bytes };
}

/**
 * Looks at how much has been written into `dir` now and then, and calls
 * `onOver` once it passes `limit`. Each look walks the folder, so the next
 * waits four times as long as the last one took: never more than a fifth of
 * the time goes to looking, however many files there are.
 */
function watchSize(dir: string, limit: number, onOver: () => void): { stop(): void } {
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  const look = async (): Promise<void> => {
    const started = Date.now();
    let bytes = 0;
    try {
      bytes = (await measure(dir)).bytes;
    } catch {
      // A file was renamed or removed while being looked at; look again later.
    }
    if (stopped) return;
    if (bytes > limit) {
      onOver();
      return;
    }
    timer = setTimeout(() => void look(), Math.max(250, (Date.now() - started) * 4));
  };
  timer = setTimeout(() => void look(), 250);
  return {
    stop() {
      stopped = true;
      clearTimeout(timer);
    },
  };
}

/** What a listing's sizes allow to be written, with room for rounding. */
const allowance = (bytes: number): number => bytes + Math.max(1024 * 1024, bytes / 100);

/** Why unpacking stopped, in this app's words. 7-Zip's own name the files inside. */
function explain(result: ExecResult): ExtractResult {
  if (DISK_FULL.test(result.stderr)) throw diskFull();
  if (UNSUPPORTED.test(result.stderr)) return { kind: 'unsupported', reason: OTHER_METHOD };
  if (LINK_REFUSED.test(result.stderr)) return { kind: 'unsafe', reason: LINKS };
  return { kind: 'unreadable', reason: NOT_UNPACKED };
}

/**
 * One archive into one folder, which must not exist yet. An encrypted one is
 * opened with the first of `passwords` that 7-Zip accepts for all of it.
 */
async function unpackOnce(
  sevenZip: string,
  input: string,
  destination: string,
  passwords: readonly string[],
  ctx: JobContext,
  deps: ExtractDeps,
  onProgress: (fraction: number) => void,
): Promise<ExtractResult> {
  const opened = await listOpened(sevenZip, input, passwords, ctx);
  if ('kind' in opened) return opened;
  const { listing, opener } = opened;
  if (listing.escapes) return { kind: 'unsafe', reason: ESCAPES };
  if (listing.links) return { kind: 'unsafe', reason: LINKS };
  if (listing.entries > MAX_ENTRIES) return { kind: 'unsupported', reason: TOO_MANY };
  if (listing.encrypted && passwords.length === 0) return { kind: 'wrong-password', tried: 0 };

  await mkdir(dirname(destination), { recursive: true });
  const free = await deps.freeBytes(dirname(destination));
  if (listing.bytes > free) return { kind: 'no-space', needed: listing.bytes, free };

  // What to answer the password prompt with, in turn. The password that
  // opened the names opens the rest. An archive that says nothing is
  // encrypted is tried without one first, and only asked for one if it then
  // turns out to need it.
  const answers: (string | null)[] =
    opener !== null ? [opener] : listing.encrypted ? [...passwords] : [null, ...passwords];

  // An archive that unpacks to more than its listing says is stopped as soon
  // as that shows. Only where the sizes it states are a real bound.
  const limit = listing.sizesKnown ? allowance(listing.bytes) : Infinity;
  let tried = 0;
  let unpacked = false;
  for (const password of answers) {
    throwIfAborted(ctx.signal);
    // Start clean each time: a wrong password can leave empty folders and
    // broken files behind.
    await wipe(destination);
    await mkdir(destination, { recursive: true });
    const tooLarge = new AbortController();
    const watcher = Number.isFinite(limit)
      ? watchSize(destination, limit, () => tooLarge.abort())
      : null;
    let unpacking: ExecResult;
    try {
      // Unpacked into the folder it runs in. "-aou" numbers a file that would
      // take the place of another (two names differing only in case, on
      // Windows) rather than overwrite it.
      unpacking = await ctx.exec(sevenZip, ['x', '-aou', '-y', '-bsp1', UTF8, '--', input], {
        cwd: destination,
        stdin: answer(password),
        onStdout: percentages(onProgress),
        signal: tooLarge.signal,
      });
    } catch (error) {
      if (tooLarge.signal.aborted && !ctx.signal.aborted) {
        return { kind: 'unsafe', reason: SIZE_LIE };
      }
      throw error;
    } finally {
      watcher?.stop();
    }
    if (password !== null) tried += 1;
    if (unpacking.code === 0) {
      unpacked = true;
      break;
    }
    if (WRONG_PASSWORD.test(unpacking.stderr) && !DISK_FULL.test(unpacking.stderr)) continue;
    return explain(unpacking);
  }
  if (!unpacked) return { kind: 'wrong-password', tried };
  // Belt and braces: whatever made it through, a link is not kept.
  if (await holdsLinks(destination, ctx.signal)) return { kind: 'unsafe', reason: LINKS };

  const written = await measure(destination);
  // And whatever the look-ins missed between two looks.
  if (written.bytes > limit) return { kind: 'unsafe', reason: SIZE_LIE };
  const onWindows = process.platform === 'win32';
  const caseBlind = onWindows || process.platform === 'darwin';
  return {
    kind: 'extracted',
    ...written,
    // 7-Zip makes such names writable only where they are not.
    renamed: onWindows && listing.renamed,
    numbered: caseBlind && listing.numbered,
  };
}

/**
 * Unpacks an archive with 7-Zip into `destination`. A compressed tar
 * ("photos.tar.gz") comes out of the first step as one .tar, which is
 * unpacked in turn, so the folder holds what the tar holds. `scratch` is a
 * folder of the app's own, beside the destination, for the tar in between.
 * `passwords` are tried on an encrypted archive, in order.
 */
export async function extractWithAddon(
  sevenZip: string,
  input: string,
  destination: string,
  scratch: string,
  passwords: readonly string[],
  ctx: JobContext,
  deps: ExtractDeps,
  onProgress: (fraction: number) => void,
): Promise<ExtractResult> {
  // 7-Zip reads * and ? in an archive's path as wildcards. Windows allows
  // neither in a file name, so this can only happen elsewhere.
  if (process.platform !== 'win32' && /[*?]/.test(input)) {
    return { kind: 'unsupported', reason: WILDCARDS };
  }

  const twoSteps = isCompressedTar(basename(input));
  const first = await unpackOnce(
    sevenZip,
    input,
    destination,
    sendable(passwords),
    ctx,
    deps,
    (fraction) => onProgress(twoSteps ? fraction * 0.5 : fraction),
  );
  if (first.kind !== 'extracted' || !twoSteps) return first;

  throwIfAborted(ctx.signal);
  const inside = await readdir(destination, { withFileTypes: true });
  const only = inside[0];
  if (inside.length !== 1 || !only?.isFile() || !/\.tar$/i.test(only.name)) return first;

  await mkdir(scratch, { recursive: true });
  const tar = join(scratch, 'inner.tar');
  await rename(join(destination, only.name), tar);
  // A tar has no password of its own.
  return unpackOnce(sevenZip, tar, destination, [], ctx, deps, (fraction) =>
    onProgress(0.5 + fraction * 0.5),
  );
}
