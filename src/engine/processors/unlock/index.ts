import { stat } from 'node:fs/promises';
import { extname } from 'node:path';
import type { Outcome, SingleTask } from '@shared/engine-protocol';
import { candidatePasswords } from '@shared/secrets';
import { unlockKindForExt } from '@shared/tools/unlock';
import type { JobContext } from '../../context';
import { unlockPdf } from './pdf';
import type { UnlockResult } from './types';

/** Turns an engine's answer into what the queue shows. All wording lives here. */
async function toOutcome(
  result: UnlockResult,
  task: SingleTask,
  suppliedPasswords: number,
): Promise<Outcome> {
  switch (result.kind) {
    case 'unlocked': {
      const outputBytes = (await stat(task.outputPath)).size;
      return result.withoutPassword
        ? {
            status: 'done',
            outputBytes,
            code: 'unlocked-without-password',
            detail: 'Opened without a password. Its restrictions were removed.',
          }
        : { status: 'done', outputBytes };
    }
    case 'not-protected':
      return {
        status: 'skipped',
        code: 'not-protected',
        detail: 'Not password-protected, so there was nothing to unlock.',
      };
    case 'wrong-password':
      if (suppliedPasswords === 0) {
        return {
          status: 'failed',
          code: 'password-needed',
          detail: 'Needs a password. Add it above, then retry.',
        };
      }
      return {
        status: 'failed',
        code: 'wrong-password',
        detail:
          suppliedPasswords === 1
            ? 'The password did not open this file.'
            : `None of the ${suppliedPasswords} passwords opened this file.`,
      };
    case 'unsupported':
      return { status: 'failed', code: 'unsupported', detail: result.reason };
    case 'unreadable':
      return { status: 'failed', code: 'read-error', detail: result.reason };
    case 'engine-missing':
      return {
        status: 'failed',
        code: 'engine-missing',
        detail: 'A part of the app needed for this file is missing. Reinstalling should fix it.',
      };
  }
}

/**
 * Removes a password the user knows. Writes an unprotected copy; the
 * protected original is only ever read.
 */
export async function unlockFile(task: SingleTask, ctx: JobContext): Promise<Outcome> {
  const passwords = candidatePasswords(ctx.secrets);
  const kind = unlockKindForExt(extname(task.inputPath));

  let result: UnlockResult;
  switch (kind) {
    case 'pdf':
      result = await unlockPdf(task.inputPath, task.outputPath, passwords, ctx);
      break;
    default:
      result = { kind: 'unsupported', reason: 'This kind of file cannot be unlocked yet.' };
  }
  return toOutcome(result, task, ctx.secrets.length);
}
