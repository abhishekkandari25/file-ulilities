import { readFile } from 'node:fs/promises';
import officeCrypto from 'officecrypto-tool';
import type { Outcome } from '@shared/engine-protocol';
import type { JobContext } from '../../context';
import { writeFileAtomic } from '../../lib/atomic';
import { throwIfAborted } from '../../lib/errors';
import { BUILT_IN } from '../unlock/office';
import { ALREADY_PROTECTED, NOT_VERIFIED } from './outcomes';

const DAMAGED: Outcome = {
  status: 'failed',
  code: 'read-error',
  detail: 'This file is damaged, or is not really an Office document.',
};

const OLD_FORMAT: Outcome = {
  status: 'skipped',
  code: 'unsupported',
  detail:
    'Files in the old Office formats (.doc, .xls, .ppt) cannot be given a password here. Save it as .docx, .xlsx or .pptx first.',
};

const isZip = (bytes: Uint8Array): boolean => bytes[0] === 0x50 && bytes[1] === 0x4b;

/** The container of the Office 97–2003 formats, and of any encrypted Office file. */
const COMPOUND_FILE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const isCompoundFile = (bytes: Uint8Array): boolean =>
  COMPOUND_FILE.every((byte, index) => bytes[index] === byte);

/**
 * The content of an encrypted file that Office opens without asking (see
 * `BUILT_IN`), or null when it needs a password of its own.
 */
async function openedForAnyone(file: Buffer, signal: AbortSignal): Promise<Uint8Array | null> {
  for (const password of BUILT_IN) {
    throwIfAborted(signal);
    try {
      return await officeCrypto.decrypt(file, { password });
    } catch {
      // Not this one.
    }
  }
  return null;
}

/**
 * Writes a copy of a Word, Excel or PowerPoint file that needs the password
 * to open, encrypted the way Office itself does it (ECMA-376 agile, AES-256).
 * Only the current formats can be; their content is a ZIP package.
 */
export async function protectOffice(
  input: string,
  output: string,
  password: string,
  ctx: JobContext,
  onProgress: (fraction: number) => void,
): Promise<Outcome> {
  const file = await readFile(input);
  let content: Uint8Array = file;

  // What the file is decides what happens, not what its name says. A ZIP
  // package is a current-format file; anything else has to be a compound
  // file: an old-format document, or one wrapped in encryption.
  if (isCompoundFile(file)) {
    let encrypted: boolean;
    try {
      encrypted = officeCrypto.isEncrypted(file);
    } catch {
      return DAMAGED;
    }
    if (!encrypted) return OLD_FORMAT;
    // Office encrypts some files that are only locked against changes with a
    // password of its own, and opens them for anyone. Those have no password
    // yet.
    const opened = await openedForAnyone(file, ctx.signal);
    if (!opened) return ALREADY_PROTECTED;
    if (!isZip(opened)) return OLD_FORMAT;
    content = opened;
  } else if (!isZip(file)) {
    return DAMAGED;
  }

  throwIfAborted(ctx.signal);
  let locked: Buffer;
  try {
    locked = officeCrypto.encrypt(Buffer.from(content), { password });
  } catch {
    return DAMAGED;
  }
  onProgress(0.5);
  throwIfAborted(ctx.signal);

  // Opened with the password before it is saved: it must give back exactly
  // what was encrypted.
  let back: Uint8Array | null;
  try {
    back = await officeCrypto.decrypt(locked, { password });
  } catch {
    back = null;
  }
  if (!back || !Buffer.from(back).equals(content)) return NOT_VERIFIED;

  await writeFileAtomic(output, locked);
  return { status: 'done', outputBytes: locked.length };
}
