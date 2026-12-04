import { readFile } from 'node:fs/promises';
import officeCrypto from 'officecrypto-tool';
import type { JobContext } from '../../context';
import { writeFileAtomic } from '../../lib/atomic';
import { throwIfAborted } from '../../lib/errors';
import { removeEditProtection } from './office-edit';
import type { UnlockResult } from './types';

/**
 * Passwords Office itself applies without asking. Excel encrypts a workbook
 * that is only "structure protected" or "read-only recommended" with the
 * first; PowerPoint does the same for write-protected presentations with the
 * second. A file they open is one the apps open for anyone, so it counts as
 * needing no password.
 */
export const BUILT_IN = ['VelvetSweatshop', '/01Hannes Ruescher/01'];

const DAMAGED = 'This file is damaged, or is not really an Office document.';
const OTHER_PROTECTION = 'Protected in a way that cannot be removed here.';

const isZip = (bytes: Uint8Array): boolean => bytes[0] === 0x50 && bytes[1] === 0x4b;

/** The container of the Office 97–2003 formats, and of any encrypted Office file. */
const COMPOUND_FILE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const isCompoundFile = (bytes: Uint8Array): boolean =>
  COMPOUND_FILE.every((byte, index) => bytes[index] === byte);

/**
 * Writes an unprotected copy of a Word, Excel or PowerPoint file.
 *
 * Two different things are removed. A password needed to open the file is
 * encryption: it takes the password. A "password to modify", a protected
 * sheet and the like are instructions inside a file that already opens: they
 * are simply taken out (see `office-edit.ts`).
 *
 * `modern` is true for the Office 2007+ formats (.docx and friends), whose
 * content is a ZIP package once decrypted. Only those can have their edit
 * protection removed; the older binary formats keep it.
 */
export async function unlockOffice(
  input: string,
  output: string,
  passwords: readonly string[],
  ctx: JobContext,
  modern: boolean,
  onProgress?: (fraction: number) => void,
): Promise<UnlockResult> {
  const file = await readFile(input);

  // What the file is decides what happens, not what its name says. A ZIP
  // package is a modern Office file with no password to open. (It must not be
  // handed to the library's own "is it encrypted?" check, which misreads some
  // ordinary ZIP layouts and throws.) Anything else has to be a compound
  // file: an old-format document, or a modern one wrapped in encryption.
  if (isZip(file)) {
    // It opens for anyone, but may still refuse to be edited.
    let edit;
    try {
      edit = await removeEditProtection(file, ctx.signal);
    } catch (error) {
      if (ctx.signal.aborted) throw error;
      return { kind: 'unreadable', reason: DAMAGED };
    }
    if (!edit.bytes) return { kind: 'not-protected' };
    await writeFileAtomic(output, edit.bytes);
    return { kind: 'unlocked', withoutPassword: true, editProtection: true };
  }

  if (!isCompoundFile(file)) return { kind: 'unreadable', reason: DAMAGED };
  let encrypted: boolean;
  try {
    encrypted = officeCrypto.isEncrypted(file);
  } catch {
    return { kind: 'unreadable', reason: DAMAGED };
  }
  if (!encrypted) return { kind: 'not-protected' };

  // The user's own passwords go first. Office stretches a password through
  // tens of thousands of hash rounds on purpose, so each attempt costs the
  // better part of a second, and a file brought here is most likely locked
  // with one of theirs.
  const attempts = [
    ...passwords.map((password) => ({ password, builtIn: false })),
    ...BUILT_IN.filter((password) => !passwords.includes(password)).map((password) => ({
      password,
      builtIn: true,
    })),
  ];
  let tried = 0;

  for (const [index, { password, builtIn }] of attempts.entries()) {
    throwIfAborted(ctx.signal);
    // Attempts are the slow part, so they are what the progress bar counts.
    onProgress?.(index / attempts.length);
    if (!builtIn) tried += 1;

    let content: Uint8Array;
    try {
      content = await officeCrypto.decrypt(file, { password });
    } catch (error) {
      // Only the library's own wording is inspected; nothing from it is shown.
      const message = error instanceof Error ? error.message : '';
      if (/password is incorrect/i.test(message)) continue;
      if (/not supported|unsupported|unrecognized|unknown cipher/i.test(message)) {
        return { kind: 'unsupported', reason: OTHER_PROTECTION };
      }
      return { kind: 'unreadable', reason: DAMAGED };
    }

    // A modern Office file is a ZIP package. Anything else means the
    // password only appeared to work.
    if (modern && !isZip(content)) continue;

    // An old-format file that Office opens without asking. What it carries is
    // edit protection, which cannot be taken out of these binary formats, so
    // a copy would be no freer than the original. Say so and write nothing.
    if (builtIn && !isZip(content)) return { kind: 'not-protected', editProtectionKept: true };

    // The password is off. A "password to modify" may be waiting behind it.
    let editProtection = false;
    if (isZip(content)) {
      try {
        const edit = await removeEditProtection(content, ctx.signal);
        if (edit.bytes) {
          content = edit.bytes;
          editProtection = true;
        }
      } catch (error) {
        if (ctx.signal.aborted) throw error;
        // The decrypted file is still what was asked for; it is written as it is.
      }
    }

    await writeFileAtomic(output, content);
    return { kind: 'unlocked', withoutPassword: builtIn, editProtection };
  }

  return { kind: 'wrong-password', tried };
}
