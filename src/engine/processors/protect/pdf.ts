import { mkdir, rename, rm, stat } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { Outcome } from '@shared/engine-protocol';
import { partialPathFor } from '@shared/output-rules';
import type { JobContext } from '../../context';
import { inspectPdf } from '../pdf-compress/inspect';
import { DAMAGED, ENGINE_MISSING, qpdfSucceeded, runQpdf } from '../pdf-pages/qpdf';
import { ALREADY_PROTECTED, NOT_VERIFIED } from './outcomes';

// Exit codes of `qpdf --requires-password`.
const NEEDS_PASSWORD = 0;
const OPENS = 3;

/**
 * Writes a copy of a PDF that needs the password to open, encrypted with
 * AES-256.
 *
 * The password reaches qpdf on its standard input, inside its argument list
 * (`@-`), never on its command line, where other programs could read it.
 */
export async function protectPdf(
  input: string,
  output: string,
  password: string,
  ctx: JobContext,
): Promise<Outcome> {
  const qpdf = ctx.binary('qpdf');
  if (!qpdf) return ENGINE_MISSING;

  const info = await inspectPdf(qpdf, input, ctx);
  if (info.kind === 'unreadable') return DAMAGED;
  if (info.kind === 'locked') return ALREADY_PROTECTED;
  if (info.restricted) {
    return {
      status: 'skipped',
      code: 'restricted',
      detail:
        'Printing or copying is already limited by a password of its own. Remove it with Unlock first, then protect the copy.',
    };
  }

  const partial = partialPathFor(output);
  await mkdir(dirname(output), { recursive: true });
  try {
    // A password to open, and nothing else: it is the owner password too, so
    // whoever opens the file may do everything with it.
    const result = await runQpdf(
      qpdf,
      [
        '--encrypt',
        `--user-password=${password}`,
        `--owner-password=${password}`,
        '--bits=256',
        '--',
        input,
        partial,
      ],
      ctx,
    );
    if (!qpdfSucceeded(result)) {
      await rm(partial, { force: true });
      return { status: 'failed', code: 'error', detail: 'The PDF could not be protected.' };
    }

    // The copy must refuse to open without the password, and open with it.
    const without = await ctx.exec(qpdf, ['--requires-password', partial]);
    const withIt = await ctx.exec(qpdf, ['--requires-password', '--password-file=-', partial], {
      stdin: `${password}\n`,
    });
    if (without.code !== NEEDS_PASSWORD || withIt.code !== OPENS) {
      await rm(partial, { force: true });
      return NOT_VERIFIED;
    }
    await rename(partial, output);
  } catch (error) {
    await rm(partial, { force: true }).catch(() => undefined);
    throw error;
  }

  const outputBytes = (await stat(output)).size;
  return info.signed
    ? {
        status: 'done',
        outputBytes,
        detail: 'The signature is not valid in this copy.',
        warning: true,
      }
    : { status: 'done', outputBytes };
}
