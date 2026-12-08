import { mkdir, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { partialPathFor } from '@shared/output-rules';
import type { JobContext } from '../../context';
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
import type { UnlockResult } from './types';

// 7z and RAR archives, through the 7-Zip add-on.
//
// 7-Zip cannot take the password off an archive in place, so the archive is
// unpacked and packed again without one. A RAR archive comes back as a ZIP:
// 7-Zip opens RAR but, like everything except WinRAR, cannot write it.
//
// Its exit code is 0 when all went well; anything else means the result is
// incomplete and is treated as a failure.

export type ArchiveKind = '7z' | 'rar';

const LABEL: Record<ArchiveKind, string> = { '7z': '7z', rar: 'RAR' };

const damaged = (kind: ArchiveKind): string =>
  `This file is damaged, or is not really a ${LABEL[kind]} archive.`;
const NOT_UNPACKED = 'The archive engine could not unpack all of this file. It may be damaged.';
const OTHER_METHOD = 'Packed with a method the archive engine cannot open.';
const LINKS = 'Contains links to other files, which cannot be carried over into a copy.';
const NOT_WRITTEN = 'The unlocked copy could not be written.';
const WILDCARDS =
  'Its name or folder contains * or ?, which the archive engine would misread. Rename it and try again.';

/** How `7z l -slt` marks an entry whose data is encrypted. */
const ENCRYPTED_ENTRY = '\nEncrypted = +';

/** Why unpacking stopped, in this app's words. 7-Zip's own name the files inside. */
function explain(result: ExecResult): UnlockResult {
  if (DISK_FULL.test(result.stderr)) throw diskFull();
  if (UNSUPPORTED.test(result.stderr)) return { kind: 'unsupported', reason: OTHER_METHOD };
  if (LINK_REFUSED.test(result.stderr)) return { kind: 'unsupported', reason: LINKS };
  return { kind: 'unreadable', reason: NOT_UNPACKED };
}

/**
 * Writes a copy of a 7z or RAR archive with the same contents and no
 * password: a 7z as a 7z, a RAR as a ZIP.
 *
 * The password is given to 7-Zip on its standard input, where it asks for it.
 * It is never placed on the command line, where any other program on the
 * machine could read it.
 *
 * The work happens in a folder named like the half-written output
 * (`<output>.partial`), which holds the unpacked files and then the new
 * archive. It is removed whatever happens; the main process removes it too if
 * this process is stopped first.
 *
 * `convertUnprotected` asks for an archive that was never locked to be
 * written all the same (a RAR, as a ZIP), rather than left alone.
 */
export async function unlockArchive(
  input: string,
  output: string,
  passwords: readonly string[],
  ctx: JobContext,
  kind: ArchiveKind,
  convertUnprotected: boolean,
  onProgress: (fraction: number) => void,
): Promise<UnlockResult> {
  const sevenZip = ctx.addon('7zip')?.['7z'];
  if (!sevenZip) return { kind: 'addon-missing' };

  // 7-Zip reads * and ? in an archive's path as wildcards. Windows allows
  // neither in a file name, so this can only happen elsewhere.
  if (process.platform !== 'win32' && /[*?]/.test(input)) {
    return { kind: 'unsupported', reason: WILDCARDS };
  }

  // Is it locked at all? The listing either names every entry and says which
  // are encrypted, or cannot be read without a password because the list of
  // names is itself encrypted. The empty line answers the password prompt
  // that the second case brings up. The listing can be long, so it is
  // searched as it goes by rather than kept.
  let seen = '';
  let encryptedEntries = false;
  const listing = await ctx.exec(sevenZip, ['l', '-slt', UTF8, '--', input], {
    stdin: '\n',
    onStdout: (chunk) => {
      if (encryptedEntries) return;
      const text = seen + chunk.toString('latin1');
      encryptedEntries = text.includes(ENCRYPTED_ENTRY);
      seen = text.slice(-ENCRYPTED_ENTRY.length);
    },
  });
  const encryptedNames = listing.code !== 0 && WRONG_PASSWORD.test(listing.stderr);
  if (listing.code !== 0 && !encryptedNames) return { kind: 'unreadable', reason: damaged(kind) };

  const locked = encryptedNames || encryptedEntries;
  if (!locked && !convertUnprotected) return { kind: 'not-protected' };

  // One line of standard input carries the password, so a line break cannot
  // be part of one; nor can the zero character, at which 7-Zip stops reading.
  const candidates: (string | null)[] = locked
    ? passwords.filter((password) => !['\r', '\n', '\0'].some((mark) => password.includes(mark)))
    : [null];
  if (candidates.length === 0) return { kind: 'wrong-password', tried: 0 };

  const staging = partialPathFor(output);
  const files = join(staging, 'files');
  const packed = join(staging, kind === 'rar' ? 'packed.zip' : 'packed.7z');

  try {
    let opened = false;
    for (const password of candidates) {
      // Start clean each time: a wrong password can leave empty folders and
      // broken files behind.
      await wipe(staging);
      await mkdir(files, { recursive: true });
      // 7-Zip unpacks into the folder it runs in. Entries that try to leave it
      // (absolute paths, "..", links pointing outside) are refused by 7-Zip.
      const unpacking = await ctx.exec(sevenZip, ['x', '-y', '-bsp1', UTF8, '--', input], {
        cwd: files,
        stdin: `${password ?? ''}\n`,
        onStdout: percentages((fraction) => onProgress(fraction * 0.5)),
      });
      if (unpacking.code === 0) {
        opened = true;
        break;
      }
      if (locked && WRONG_PASSWORD.test(unpacking.stderr)) continue;
      return explain(unpacking);
    }
    if (!opened) return { kind: 'wrong-password', tried: candidates.length };

    // A link would be followed when packing, and whatever it points at on
    // this computer would end up in the copy.
    if (await holdsLinks(files, ctx.signal)) return { kind: 'unsupported', reason: LINKS };

    // Packed from inside the folder, so that names in the new archive start
    // where they did in the old one.
    const format = kind === 'rar' ? ['-tzip', '-mcu=on'] : ['-t7z'];
    const packing = await ctx.exec(
      sevenZip,
      ['a', ...format, '-y', '-bsp1', UTF8, '--', packed, '.'],
      {
        cwd: files,
        onStdout: percentages((fraction) => onProgress(0.5 + fraction * 0.49)),
      },
    );
    if (packing.code !== 0) {
      if (DISK_FULL.test(packing.stderr)) throw diskFull();
      return { kind: 'unreadable', reason: NOT_WRITTEN };
    }

    await rename(packed, output);
    return locked
      ? { kind: 'unlocked', withoutPassword: false }
      : { kind: 'not-protected', converted: true };
  } finally {
    await wipe(staging).catch(() => undefined);
  }
}
