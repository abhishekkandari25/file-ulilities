import { mkdir, rename, rm } from 'node:fs/promises';
import { dirname } from 'node:path';
import { partialPathFor } from '@shared/output-rules';
import type { JobContext } from '../../context';
import type { UnlockResult } from './types';

// qpdf's exit codes: 0 success, 2 error, 3 success with warnings (the output
// is written and usable; qpdf repaired something on the way).
const OK = 0;
const ERROR = 2;
const WARNINGS = 3;

// `qpdf --requires-password` answers with its exit code instead:
const NEEDS_PASSWORD = 0; //  encrypted, and the password given (or none) does not open it
const NOT_ENCRYPTED = 2; //   also what any failure to read the file looks like
const OPENS_AS_IS = 3; //     encrypted, but opens with the password given (or none)

const DAMAGED = 'This file is damaged, or is not really a PDF.';
const OTHER_PROTECTION =
  'This PDF is protected by a certificate or a rights-management system, not a password.';

function explain(stderr: string): UnlockResult {
  // Never pass qpdf's own text on: say what it means instead.
  if (/unsupported encryption|encryption filter|public[- ]key|security handler/i.test(stderr)) {
    return { kind: 'unsupported', reason: OTHER_PROTECTION };
  }
  return { kind: 'unreadable', reason: DAMAGED };
}

/**
 * Writes an unprotected copy of a PDF using the bundled qpdf.
 *
 * The password is given to qpdf on its standard input (`--password-file=-`).
 * It is never placed on the command line, where any other program on the
 * machine could read it.
 */
export async function unlockPdf(
  input: string,
  output: string,
  passwords: readonly string[],
  ctx: JobContext,
): Promise<UnlockResult> {
  const qpdf = ctx.binary('qpdf');
  if (!qpdf) return { kind: 'engine-missing' };

  const probe = await ctx.exec(qpdf, ['--requires-password', input]);
  if (probe.code === NOT_ENCRYPTED) {
    // A readable, unencrypted PDF says nothing at all; anything on stderr
    // means qpdf could not make sense of the file.
    return probe.stderr.trim() === '' ? { kind: 'not-protected' } : explain(probe.stderr);
  }
  if (probe.code !== NEEDS_PASSWORD && probe.code !== OPENS_AS_IS) return explain(probe.stderr);

  const partial = partialPathFor(output);
  await mkdir(dirname(output), { recursive: true });

  const decrypt = async (password: string | null): Promise<'done' | 'wrong' | UnlockResult> => {
    const args = ['--decrypt', ...(password === null ? [] : ['--password-file=-']), input, partial];
    const result = await ctx.exec(qpdf, args, {
      stdin: password === null ? undefined : `${password}\n`,
    });
    if (result.code === OK || result.code === WARNINGS) {
      await rename(partial, output);
      return 'done';
    }
    await rm(partial, { force: true });
    if (result.code === ERROR && /invalid password/i.test(result.stderr)) return 'wrong';
    return explain(result.stderr);
  };

  try {
    if (probe.code === OPENS_AS_IS) {
      // Only restrictions (printing, copying…) are set: it opens for anyone.
      const outcome = await decrypt(null);
      if (outcome === 'done') return { kind: 'unlocked', withoutPassword: true };
      return outcome === 'wrong' ? { kind: 'wrong-password', tried: 0 } : outcome;
    }

    let tried = 0;
    for (const password of passwords) {
      // One line of standard input carries the password, so a line break
      // cannot be part of one (and no PDF program would have accepted it).
      if (/[\r\n]/.test(password)) continue;
      tried += 1;
      const outcome = await decrypt(password);
      if (outcome === 'done') return { kind: 'unlocked', withoutPassword: false };
      if (outcome !== 'wrong') return outcome;
    }
    return { kind: 'wrong-password', tried };
  } catch (error) {
    await rm(partial, { force: true }).catch(() => undefined);
    throw error;
  }
}
